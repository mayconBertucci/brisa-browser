use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{Receiver, TryRecvError, sync_channel},
    },
    thread,
};

use serde::Deserialize;
use url::{Host, Url};
use windows_webview::WebResourceResponse;

#[path = "player_convert.rs"]
mod convert;

pub struct Source(Url);

impl Source {
    // Preserve the original HTTP-only IPv4 contract for non-HLS live transport.
    fn parse(raw: &str) -> Option<Self> {
        if raw.len() > 8192 || raw.bytes().any(|byte| byte <= b' ' || byte == 127) {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        if url.scheme() != "http" || url.port() == Some(0)
            || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
        {
            return None;
        }
        match url.host()? {
            Host::Ipv4(ip) if crate::http::is_public_ip(std::net::IpAddr::V4(ip)) => Some(Self(url)),
            _ => None,
        }
    }

    // HLS may legitimately use HTTPS domains and public CDN hosts for each resource.
    fn parse_hls(raw: &str) -> Option<Self> {
        if raw.len() > 8192 || raw.bytes().any(|byte| byte <= b' ' || byte == 127) {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        if !matches!(url.scheme(), "http" | "https") || url.port() == Some(0)
            || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
        {
            return None;
        }
        match url.host()? {
            Host::Ipv4(ip) if !crate::http::is_public_ip(std::net::IpAddr::V4(ip)) => return None,
            Host::Ipv6(ip) if !crate::http::is_public_ip(std::net::IpAddr::V6(ip)) => return None,
            Host::Domain(host) if !host.contains('.') || host.ends_with('.')
                || [".localhost", ".local", ".internal", ".invalid", ".home.arpa", ".test", ".example"]
                    .iter().any(|suffix| host.ends_with(suffix)) => return None,
            _ => {}
        }
        Some(Self(url))
    }

    pub fn url(&self) -> &Url {
        &self.0
    }

    pub fn hls_redirect(&self, current: &Self, location: &str) -> Option<Self> {
        if location.is_empty()
            || location.len() > 8192
            || location
                .bytes()
                .any(|byte| byte <= b' ' || byte == 127 || byte == b'\\')
        {
            return None;
        }
        let destination = current.url().join(location).ok()?;
        let source = Self::parse_hls(destination.as_str())?;
        if (self.url().scheme() == "https" || current.url().scheme() == "https")
            && source.url().scheme() != "https"
        {
            return None;
        }
        Some(source)
    }
}

static ACTIVE: AtomicUsize = AtomicUsize::new(0);

struct Slot;

impl Slot {
    fn acquire() -> Option<Self> {
        ACTIVE
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < 8).then_some(count + 1)
            })
            .ok()
            .map(|_| Self)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Release);
    }
}

enum Packet {
    Chunk(Vec<u8>),
    Finished(u16),
    HlsComplete(Option<Source>),
}

#[derive(Deserialize)]
#[serde(tag = "brisaTransport", rename_all = "lowercase")]
enum Message {
    Convert {
        id: u32,
        token: String,
        size: u64,
        transcode: bool,
    },
    Convertremote {
        id: u32,
        token: String,
        url: String,
        transcode: bool,
    },
    Convertstop {
        id: u32,
    },
    Mp4 {
        id: u32,
        url: String,
        token: String,
    },
    Mp4stop {
        id: u32,
    },
    Open {
        id: u32,
        url: String,
    },
    Close {
        id: u32,
    },
    HlsStart {
        url: String,
    },
    HlsLoad {
        id: u32,
        url: String,
        range: Option<(u64, u64)>,
        headers: Option<HashMap<String, String>>,
    },
    HlsClose {
        id: u32,
    },
    HlsStop,
    Discover {
        id: u32,
    },
    Cast {
        id: u32,
        index: u8,
        url: String,
        seconds: u32,
        hls: bool,
        #[serde(default)]
        live: bool,
        token: String,
        #[serde(rename = "remoteSecret")]
        remote_secret: Option<String>,
    },
    Tvremote {
        id: u32,
        state: serde_json::Value,
    },
    Tvqueue {
        id: u32,
        url: String,
        token: String,
        track: u32,
        #[serde(default)]
        urls: Vec<String>,
        #[serde(default, rename = "allowHttp")]
        allow_http: bool,
        #[serde(default)]
        immediate: bool,
    },
    Tvcontrol {
        id: u32,
        action: String,
    },
    Cancelcast {
        id: u32,
    },
}

#[derive(Default)]
pub struct Playback {
    conversion: Option<convert::Job>,
    mp4: Option<Mp4Session>,
    active: Option<(u32, Receiver<Packet>)>,
    cast: Option<CastSession>,
    hls_origin: Option<url::Origin>,
    hls: HashMap<u32, Receiver<Packet>>,
}

type LocalRoute = (crate::http::tv_relay::Relay, String);
fn tv_candidate(raw: &str, allow_http: bool) -> Option<Url> {
    if raw.len() > 8192 || raw.bytes().any(|byte| byte <= b' ' || byte == 127) {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "https")
        && !(allow_http && url.scheme() == "http" && matches!(url.port(), None | Some(8880)))
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.host(), Some(Host::Domain(host)) if host.contains('.') && !host.ends_with('.') && ![".local",".invalid",".localhost",".internal",".home.arpa"].iter().any(|suffix| host.ends_with(suffix)))
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

#[derive(Deserialize, serde::Serialize)]
struct TvReplacement {
    track: u32,
    token: String,
    candidates: Vec<(usize, String)>,
    immediate: bool,
}

struct PendingTvRoute {
    track: u32,
    immediate: bool,
    route: Receiver<(usize, LocalRoute)>,
    cancelled: Arc<AtomicBool>,
}

impl PendingTvRoute {
    fn start(ip: std::net::Ipv4Addr, item: TvReplacement, mp4_only: bool) -> Option<Self> {
        let slot = Slot::acquire()?;
        let (tx, route) = sync_channel(1);
        let track = item.track;
        let immediate = item.immediate;
        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_cancelled = cancelled.clone();
        thread::Builder::new()
            .name("brisa-next".into())
            .spawn(move || {
                let _slot = slot;
                for (index, candidate) in item.candidates {
                    if worker_cancelled.load(Ordering::Acquire) {
                        break;
                    }
                    if let Ok(url) = Url::parse(&candidate)
                        && let Ok(route) =
                            crate::http::tv_relay::start_queued(ip, &item.token, url, mp4_only)
                    {
                        let _ = tx.send((index, route));
                        break;
                    }
                }
            })
            .ok()?;
        Some(Self {
            track,
            immediate,
            route,
            cancelled,
        })
    }
}

impl Drop for PendingTvRoute {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

struct Mp4Session {
    id: u32,
    ready: Receiver<std::io::Result<(LocalRoute, bool)>>,
    active: std::cell::OnceCell<(LocalRoute, bool)>,
}

fn desktop_error(error: &std::io::Error) -> serde_json::Value {
    use serde_json::json;
    use std::io::ErrorKind;
    if let Some(status) = error
        .to_string()
        .strip_prefix("HTTP ")
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|s| (300..=599).contains(s))
    {
        return json!({"error":"http","status":status});
    }
    let category = match error.kind() {
        ErrorKind::Unsupported => "unsupported",
        ErrorKind::AddrNotAvailable
        | ErrorKind::NetworkUnreachable
        | ErrorKind::PermissionDenied => "blocked",
        ErrorKind::InvalidInput | ErrorKind::InvalidData | ErrorKind::UnexpectedEof => "invalid",
        ErrorKind::TimedOut => "timeout",
        _ if error.raw_os_error()
            == Some(windows_sys::Win32::Networking::WinHttp::ERROR_WINHTTP_TIMEOUT as i32) =>
        {
            "timeout"
        }
        _ => "network",
    };
    json!({"error":category})
}

type TvReply = std::sync::mpsc::SyncSender<(Vec<u8>, u64)>;
struct ReadJob {
    ticket: usize,
    begin: u64,
    end: u64,
    reply: TvReply,
}
struct CastSession {
    reads: Receiver<ReadJob>,
    pending: std::cell::RefCell<HashMap<usize, TvReply>>,
    id: u32,
    commands: std::sync::mpsc::SyncSender<String>,
    events: Receiver<String>,
}

// The cast worker owns the request. Do not edit the user's power plan.
#[derive(Default)]
struct CastPower(bool);

impl CastPower {
    fn set(&mut self, active: bool) {
        use windows_sys::Win32::System::Power::{
            ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
        };
        if active == self.0 {
            return;
        }
        let flags = if active {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        // SAFETY: valid execution flags, always acquired and released on the same thread.
        if unsafe { SetThreadExecutionState(flags) } != 0 {
            self.0 = active;
        }
    }
}

impl Drop for CastPower {
    fn drop(&mut self) {
        self.set(false);
    }
}

#[test]
fn cast_power_request_is_reversible() {
    let mut power = CastPower::default();
    power.set(true);
    assert!(power.0);
    power.set(false);
    assert!(!power.0);
}

impl CastSession {
    fn run_remote(
        ip: std::net::Ipv4Addr,
        secret: &str,
        mut route: LocalRoute,
        offset: u64,
        input: Receiver<String>,
        output: std::sync::mpsc::SyncSender<String>,
    ) {
        use serde_json::{Value, json};
        let Ok(remote) = crate::tv_remote::Remote::start(ip, secret) else {
            let _ = output.send(json!({"stage":6}).to_string());
            return;
        };
        let initial = remote.poll(&json!({"offset":offset}), &route.1);
        if output
            .send(
                json!({"address":initial["address"],"pin":initial["pin"],"paired":false})
                    .to_string(),
            )
            .is_err()
        {
            return;
        }
        let mut power = CastPower::default();
        let mut pending: Option<PendingTvRoute> = None;
        let mut track = 0;
        let mut source_index = None;
        while let Ok(action) = input.recv_timeout(std::time::Duration::from_secs(90)) {
            if action == "stop" {
                let _ = output.send(r#""ok""#.into());
                break;
            }
            if let Some(data) = action.strip_prefix("queue:") {
                let replacement = serde_json::from_str::<TvReplacement>(data)
                    .ok()
                    .filter(|item| item.immediate && !item.token.eq_ignore_ascii_case(secret))
                    .and_then(|item| PendingTvRoute::start(ip, item, true));
                let reply = if replacement.is_some() {
                    pending = replacement;
                    r#""ok""#
                } else {
                    r#""unsupported""#
                };
                if output.send(reply.into()).is_err() {
                    break;
                }
                continue;
            }
            let Some(mut state) = action
                .strip_prefix("remote:")
                .and_then(|data| serde_json::from_str::<Value>(data).ok())
                .filter(Value::is_object)
            else {
                if output.send(r#""unsupported""#.into()).is_err() {
                    break;
                }
                continue;
            };
            let mut failed_track = None;
            if let Some(job) = pending.as_ref() {
                match job.route.try_recv() {
                    Ok((index, next)) => {
                        route = next;
                        track = job.track;
                        source_index = Some(index);
                        pending = None;
                        // This snapshot still describes the previous episode.
                        state["command"] = Value::Null;
                        state["offset"] = 0.into();
                    }
                    Err(TryRecvError::Disconnected) => {
                        failed_track = Some(job.track);
                        pending = None;
                    }
                    Err(TryRecvError::Empty) => {}
                }
            }
            if state["offset"].is_null() && track == 0 {
                state["offset"] = offset.into();
            }
            let mut reply = remote.poll(&state, &route.1);
            if reply.is_null() {
                break;
            }
            power.set(reply["paired"] == true);
            reply["track"] = track.into();
            if let Some(index) = source_index {
                reply["sourceIndex"] = index.into();
            }
            if let Some(failed) = failed_track {
                reply["failedTrack"] = failed.into();
            }
            if output.send(reply.to_string()).is_err() {
                break;
            }
        }
    }

    fn discover(id: u32, prepared: Option<crate::http::tv_relay::Prepared>) -> Option<Self> {
        use std::{
            io::{BufRead, BufReader, Write},
            os::windows::process::CommandExt,
            process::{Command, Stdio},
            time::Duration,
        };
        let slot = Slot::acquire()?;
        let (commands, input) = sync_channel::<String>(3);
        let (jobs, reads) = sync_channel::<ReadJob>(5);
        let counter = AtomicUsize::new(1);
        let browser: crate::http::tv_relay::BrowserRead = std::sync::Arc::new(move |begin, end| {
            let (reply, bytes) = sync_channel(1);
            let ticket = counter.fetch_add(1, Ordering::Relaxed);
            jobs.try_send(ReadJob {
                ticket,
                begin,
                end,
                reply,
            })
            .map_err(|_| std::io::ErrorKind::BrokenPipe)?;
            bytes
                .recv_timeout(Duration::from_secs(14))
                .map_err(|_| std::io::ErrorKind::TimedOut.into())
        });
        let (output, events) = sync_channel(2);
        let system = std::path::PathBuf::from(std::env::var_os("SystemRoot")?);
        thread::Builder::new()
            .name("brisa-tv".into())
            .spawn(move || {
                let _slot = slot;
                // All executable code is fixed. Media URLs travel only over standard input.
                let Ok(mut child) =
                    Command::new(system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
                        .args([
                            "-NoLogo",
                            "-NoProfile",
                            "-NonInteractive",
                            "-Command",
                            include_str!("player_cast.ps1"),
                        ])
                        .creation_flags(0x08000000)
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::null())
                        .spawn()
                else {
                    return;
                };
                let mut writer = child.stdin.take().unwrap();
                let mut reader = BufReader::new(child.stdout.take().unwrap()).lines();
                let mut relay = None;
                let mut failure_stage = 6;
                let mut http_status = None;
                if let Some(Ok(line)) = reader.next()
                    && let Ok(devices) = serde_json::from_str::<Vec<serde_json::Value>>(&line)
                    && output
                        .send(
                            serde_json::json!(
                                devices
                                    .iter()
                                    .map(|d| serde_json::json!({"name":d["name"],"key":d["key"]}))
                                    .collect::<Vec<_>>()
                            )
                            .to_string(),
                        )
                        .is_ok()
                    && !devices.is_empty()
                    && let Ok(data) = input.recv_timeout(Duration::from_secs(90))
                    && let Ok(mut command) = serde_json::from_str::<serde_json::Value>(&data)
                    && let Some(index) = command["index"].as_u64()
                    && let Some(device) = devices.get(index as usize)
                    && if let Some(video) = prepared {
                        relay = device["ip"].as_str().and_then(|ip| {
                            video
                                .to_tv(ip.parse().ok()?, command["token"].as_str()?)
                                .ok()
                        });
                        if let Some((_, address)) = &relay {
                            command["url"] = serde_json::json!(address);
                            command["hls"] = false.into();
                            command["live"] = false.into();
                            true
                        } else {
                            false
                        }
                    } else if command["hls"] == true {
                        failure_stage = 7;
                        if command["live"] == true {
                            relay = device["ip"].as_str().and_then(|ip| {
                                crate::http::tv_relay::live::start(
                                    ip.parse().ok()?,
                                    command["token"].as_str()?,
                                    Url::parse(command["url"].as_str()?).ok()?,
                                )
                                .ok()
                            });
                            if let Some((_, address)) = &relay {
                                command["url"] = serde_json::json!(address);
                                command["mpeg"] = serde_json::json!(true);
                            }
                        }
                        true
                    } else {
                        relay = device["ip"].as_str().and_then(|ip| {
                            let address = ip.parse().ok()?;
                            failure_stage = 8;
                            crate::http::tv_relay::start(
                                address,
                                command["token"].as_str()?,
                                Url::parse(command["url"].as_str()?).ok()?,
                                None,
                                command["remoteSecret"].is_string(),
                            )
                            .map_err(|error| {
                                failure_stage = match error.kind() {
                                    std::io::ErrorKind::PermissionDenied => 9,
                                    std::io::ErrorKind::Unsupported => 10,
                                    std::io::ErrorKind::InvalidData => 11,
                                    std::io::ErrorKind::AddrNotAvailable => 12,
                                    std::io::ErrorKind::NetworkUnreachable => 14,
                                    std::io::ErrorKind::ConnectionAborted => 15,
                                    _ if error.to_string().starts_with("HTTP ") => {
                                        http_status = error
                                            .to_string()
                                            .strip_prefix("HTTP ")
                                            .and_then(|code| code.parse::<u16>().ok());
                                        13
                                    }
                                    _ => 8,
                                };
                            })
                            .or_else(|_| {
                                let token = command["token"].as_str().ok_or(())?;
                                let url = Url::parse(command["url"].as_str().ok_or(())?)
                                    .map_err(|_| ())?;
                                crate::http::tv_relay::start(
                                    address,
                                    token,
                                    url,
                                    Some(browser.clone()),
                                    command["remoteSecret"].is_string(),
                                )
                                .map_err(|_| ())
                            })
                            .ok()
                        });
                        if let Some((_, address)) = &relay {
                            command["url"] = serde_json::json!(address);
                            true
                        } else {
                            false
                        }
                    }
                {
                    if let Some(secret) = command["remoteSecret"].as_str() {
                        // Discovery only. Never send credentials or a playback request to UPnP.
                        let _ = child.kill();
                        let _ = child.wait();
                        if let Some(ip) = device["ip"].as_str().and_then(|s| s.parse().ok())
                            && let Some(route) = relay.take()
                        {
                            Self::run_remote(
                                ip,
                                secret,
                                route,
                                command["seconds"].as_u64().unwrap_or(0),
                                input,
                                output,
                            );
                        }
                        return;
                    }
                    if writeln!(writer, "{command}").is_ok()
                        && let Some(Ok(result)) = reader.next()
                        && result == r#""playing""#
                        && output.send(result).is_ok()
                    {
                        let mut power = CastPower::default();
                        power.set(true);
                        let mut stopped_since = None;
                        let mut routes = HashMap::new();
                        let mut pending: Option<PendingTvRoute> = None;
                        let mut failed_track = None;
                        let mut waiting_track = None;
                        let mut active_track = 0;
                        while let Ok(action) = input.recv_timeout(Duration::from_secs(6 * 3600)) {
                            if let Some(data) = action.strip_prefix("queue:") {
                                let accepted = (|| {
                                    let item = serde_json::from_str::<TvReplacement>(data).ok()?;
                                    if !item.immediate
                                        && (pending.is_some() || waiting_track.is_some())
                                    {
                                        return None;
                                    }
                                    let ip = device["ip"].as_str()?.parse().ok()?;
                                    pending = Some(PendingTvRoute::start(ip, item, false)?);
                                    Some(())
                                })();
                                let _ = output.try_send(
                                    if accepted.is_some() {
                                        r#""ok""#
                                    } else {
                                        r#""unsupported""#
                                    }
                                    .into(),
                                );
                                continue;
                            }
                            if action == "unqueue" && pending.as_ref().is_some_and(|p| !p.immediate)
                            {
                                pending = None;
                            }
                            if action == "position"
                                && let Some(p) = pending.as_ref()
                            {
                                match p.route.try_recv() {
                                    Ok((index, (guard, address))) => {
                                        let track = p.track;
                                        let verb = if p.immediate { "replace" } else { "queue" };
                                        pending = None;
                                        if writeln!(writer, "{verb}:{track}:{address}").is_err() {
                                            break;
                                        }
                                        let Some(Ok(answer)) = reader.next() else {
                                            break;
                                        };
                                        if answer == r#""ok""# {
                                            if let Some(previous) = waiting_track.replace(track)
                                                && previous != active_track
                                            {
                                                routes.remove(&previous);
                                            }
                                            routes.insert(track, (index, guard));
                                        } else {
                                            failed_track = Some(track);
                                        }
                                    }
                                    Err(TryRecvError::Disconnected) => {
                                        failed_track = Some(p.track);
                                        pending = None;
                                    }
                                    Err(TryRecvError::Empty) => {}
                                }
                            }
                            if !matches!(
                                action.as_str(),
                                "pause"
                                    | "resume"
                                    | "back"
                                    | "forward"
                                    | "stop"
                                    | "position"
                                    | "unqueue"
                                    | "next"
                            ) {
                                continue;
                            }
                            if writeln!(writer, "{action}").is_err() {
                                break;
                            }
                            let Some(Ok(mut reply)) = reader.next() else {
                                break;
                            };
                            if action == "position"
                                && let Ok(mut position) =
                                    serde_json::from_str::<serde_json::Value>(&reply)
                                && let Some(object) = position.as_object_mut()
                            {
                                if let Some(track) = object
                                    .get("track")
                                    .and_then(|v| v.as_u64())
                                    .and_then(|v| u32::try_from(v).ok())
                                {
                                    if track != active_track {
                                        if active_track == 0 {
                                            drop(relay.take());
                                        }
                                        routes.remove(&active_track);
                                        active_track = track;
                                    }
                                    if waiting_track == Some(track) {
                                        waiting_track = None;
                                    }
                                    if let Some((index, _)) = routes.get(&track) {
                                        object.insert(
                                            "sourceIndex".into(),
                                            serde_json::json!(*index),
                                        );
                                    }
                                }
                                if let Some(track) = failed_track.take() {
                                    object.insert("failedTrack".into(), serde_json::json!(track));
                                }
                                if let Some(track) = object
                                    .get("failedTrack")
                                    .and_then(|v| v.as_u64())
                                    .and_then(|v| u32::try_from(v).ok())
                                    && waiting_track == Some(track)
                                    && track != active_track
                                {
                                    waiting_track = None;
                                    routes.remove(&track);
                                }
                                if let Some(stopped) =
                                    object.get("stopped").and_then(|v| v.as_bool())
                                {
                                    // Samsung briefly reports STOPPED during seeks and track changes.
                                    if stopped && pending.is_none() && waiting_track.is_none() {
                                        let since = stopped_since
                                            .get_or_insert_with(std::time::Instant::now);
                                        power.set(since.elapsed() < Duration::from_secs(30));
                                    } else {
                                        stopped_since = None;
                                        power.set(true);
                                    }
                                }
                                reply = position.to_string();
                            } else if action == "unqueue"
                                && reply == r#""ok""#
                                && let Some(track) = waiting_track.take()
                            {
                                routes.remove(&track);
                            }
                            let stopping = action == "stop" && reply == r#""ok""#;
                            let _ = output.try_send(reply);
                            if stopping {
                                break;
                            }
                        }
                    } else {
                        let stage = relay
                            .as_ref()
                            .map_or(failure_stage, |(relay, _)| relay.1.load(Ordering::Relaxed));
                        let _ = output.send(serde_json::json!({"stage":stage}).to_string());
                    }
                } else {
                    let _ = output.send(
                        serde_json::json!({"stage":failure_stage, "http":http_status}).to_string(),
                    );
                }
                let _ = child.kill();
                let _ = child.wait();
            })
            .ok()?;
        Some(Self {
            id,
            commands,
            events,
            reads,
            pending: Default::default(),
        })
    }
}

impl Playback {
    pub fn handle(&mut self, data: &str) -> bool {
        if data.starts_with(r#"{"localBytes":"#) && data.len() < 710000 {
            if let Some(job) = &self.conversion {
                job.write(data);
            }
            return true;
        }
        if data.starts_with(r#"{"tvBytes":"#) && data.len() < 710000 {
            use base64::Engine;
            #[derive(Deserialize)]
            struct Reply {
                id: u32,
                ticket: usize,
                total: u64,
                #[serde(rename = "tvBytes")]
                bytes: String,
            }
            if let Ok(msg) = serde_json::from_str::<Reply>(data)
                && let Some(cast) = &self.cast
                && cast.id == msg.id
                && let Some(reply) = cast.pending.borrow_mut().remove(&msg.ticket)
                && let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(msg.bytes)
                && bytes.len() <= 524288
            {
                let _ = reply.try_send((bytes, msg.total));
            }
            return true;
        }
        if data.len() > 52_000 {
            return false;
        }
        let Ok(message) = serde_json::from_str::<Message>(data) else {
            return false;
        };
        if data.len() > 16_384
            && !matches!(&message, Message::Tvqueue { .. } | Message::Tvremote { .. } | Message::HlsLoad { .. })
        {
            return false;
        }
        match message {
            Message::Convert {
                id,
                token,
                size,
                transcode,
            } => {
                self.conversion = Some(convert::Job::start(id, token, size, transcode));
            }
            Message::Convertremote { id, token, url, transcode } => {
                self.conversion = Some(convert::Job::start_remote(id, token, url, transcode));
            }
            Message::Convertstop { id } => {
                if self.conversion.as_ref().is_some_and(|job| job.id == id) {
                    self.conversion = None;
                }
            }
            Message::Tvremote { id, mut state } => {
                if let Some(cast) = &self.cast
                    && cast.id == id
                    && let Some(object) = state.as_object_mut()
                {
                    object.remove("media");
                    let _ = cast.commands.try_send(format!("remote:{state}"));
                }
            }
            Message::Tvqueue {
                id,
                url,
                token,
                track,
                urls,
                allow_http,
                immediate,
            } => {
                if let Some(cast) = &self.cast
                    && cast.id == id
                {
                    let candidates: Vec<_> = std::iter::once(url)
                        .chain(urls.into_iter().take(5))
                        .enumerate()
                        .filter_map(|(index, raw)| {
                            tv_candidate(&raw, allow_http).map(|uri| (index, uri.to_string()))
                        })
                        .collect();
                    if track > 0
                        && !candidates.is_empty()
                        && token.len() == 48
                        && token.bytes().all(|byte| byte.is_ascii_hexdigit())
                        && let Ok(data) = serde_json::to_string(&TvReplacement {
                            track,
                            token,
                            candidates,
                            immediate,
                        })
                    {
                        let _ = cast.commands.try_send(format!("queue:{data}"));
                    }
                }
            }
            Message::Tvcontrol { id, action } => {
                if let Some(cast) = &self.cast
                    && cast.id == id
                    && matches!(
                        action.as_str(),
                        "pause"
                            | "resume"
                            | "back"
                            | "forward"
                            | "stop"
                            | "position"
                            | "unqueue"
                            | "next"
                    )
                {
                    let _ = cast.commands.try_send(action);
                }
            }
            Message::Discover { id } => {
                let ready = self
                    .conversion
                    .as_ref()
                    .and_then(convert::Job::prepared)
                    .or_else(|| self.mp4.as_ref()
                        .and_then(|m| m.active.get())
                        .and_then(|((relay, _), _)| relay.2.clone()));
                self.cast = CastSession::discover(id, ready);
            }
            Message::Mp4stop { id } => {
                if self.mp4.as_ref().is_some_and(|m| m.id == id) {
                    self.mp4 = None;
                }
            }
            Message::Mp4 { id, url, token } => {
                self.mp4 = None;
                if let Ok(url) = Url::parse(&url)
                    && url.scheme() == "http"
                    && let Some(slot) = Slot::acquire()
                {
                    let (tx, ready) = sync_channel(1);
                    self.mp4 = Some(Mp4Session {
                        id,
                        ready,
                        active: Default::default(),
                    });
                    let _ = thread::Builder::new()
                        .name("brisa-mp4".into())
                        .spawn(move || {
                            let _slot = slot;
                            match crate::http::tv_relay::desktop(&token, url) {
                                Ok((route, forward)) => {
                                    if tx.send(Ok((route, forward.is_none()))).is_ok()
                                        && let Some(stream) = forward
                                    {
                                        stream.run();
                                    }
                                }
                                Err(error) => {
                                    let _ = tx.send(Err(error));
                                }
                            }
                        });
                }
            }
            Message::Cancelcast { id } => {
                if self.cast.as_ref().is_some_and(|cast| cast.id == id) {
                    self.cast = None;
                }
            }
            Message::Cast {
                id,
                index,
                url,
                seconds,
                hls,
                live,
                token,
                remote_secret,
            } => {
                if let Some(cast) = &self.cast
                    && cast.id == id
                    && index < 16
                    && remote_secret.as_ref().is_none_or(|secret| {
                        !hls && !live
                            && secret.len() == 48
                            && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
                            && !secret.eq_ignore_ascii_case(&token)
                    })
                    && let Ok(uri) = Url::parse(&url)
                    && uri.scheme() == "https"
                    && uri.username().is_empty()
                    && uri.password().is_none()
                    && matches!(uri.host(), Some(Host::Domain(host)) if host.contains('.') && !host.ends_with(".local") && !host.ends_with(".invalid"))
                {
                    let mut command = serde_json::json!({
                        "index":index, "token":token, "url":uri.as_str(), "seconds":seconds.min(86399), "hls":hls,"live":live
                    });
                    if let Some(secret) = remote_secret {
                        command["remoteSecret"] = secret.into();
                    }
                    let _ = cast.commands.try_send(command.to_string());
                }
            }
            Message::Open { id, url } => self.open(id, Source::parse(&url)),
            Message::Close { id } => {
                if self
                    .active
                    .as_ref()
                    .is_some_and(|(active, _)| *active == id)
                {
                    self.active = None;
                }
            }
            Message::HlsStart { url } => {
                self.hls.clear();
                self.hls_origin = Source::parse_hls(&url).map(|source| source.url().origin());
            }
            Message::HlsLoad { id, url, range, headers } => self.open_hls(id, Source::parse_hls(&url), range, headers),
            Message::HlsClose { id } => {
                self.hls.remove(&id);
            }
            Message::HlsStop => {
                self.hls.clear();
                self.hls_origin = None;
            }
        }
        true
    }

    fn open(&mut self, id: u32, source: Option<Source>) {
        // Dropping the previous receiver stops its worker, including a blocked send.
        self.active = None;
        let (sender, receiver) = sync_channel(3);
        self.active = Some((id, receiver));
        let Some(source) = source else {
            let _ = sender.send(Packet::Finished(422));
            return;
        };
        let Some(slot) = Slot::acquire() else {
            let _ = sender.send(Packet::Finished(503));
            return;
        };
        let _ = thread::Builder::new()
            .name("brisa-media".to_owned())
            .spawn(move || {
                let _slot = slot;
                let result = crate::http::read_live_transport(&source, |chunk| {
                    sender.send(Packet::Chunk(chunk.to_vec())).is_ok()
                });
                let status = result
                    .ok()
                    .filter(|code| (300..=599).contains(code))
                    .unwrap_or(502);
                let _ = sender.send(Packet::Finished(status));
            });
    }

    fn open_hls(&mut self, id: u32, source: Option<Source>, range: Option<(u64, u64)>, headers: Option<HashMap<String, String>>) {
        if self.hls.len() >= 8 || self.hls.contains_key(&id) {
            return;
        }
        let (sender, receiver) = sync_channel(3);
        self.hls.insert(id, receiver);
        let credential_origin = self.hls_origin.clone();
        let source = source.filter(|_| credential_origin.is_some());
        let Some(source) = source else {
            let _ = sender.send(Packet::Finished(422));
            return;
        };
        if range.is_some_and(|(start, end)| start > end || end - start >= 12 * 1024 * 1024) {
            let _ = sender.send(Packet::Finished(416));
            return;
        }
        let Some(slot) = Slot::acquire() else {
            let _ = sender.send(Packet::Finished(503));
            return;
        };
        let _ = thread::Builder::new()
            .name("brisa-hls".to_owned())
            .spawn(move || {
                let _slot = slot;
                let result = crate::http::read_hls_resource(&source, range, headers.as_ref(), credential_origin.as_ref(), |chunk| {
                    sender.send(Packet::Chunk(chunk.to_vec())).is_ok()
                });
                let _ = sender.send(match result {
                    Ok(destination) => Packet::HlsComplete(destination),
                    Err(status) => Packet::Finished(status),
                });
            });
    }

    pub fn is_active_media(&self, uri: &str, method: &str) -> bool {
        matches!(method, "GET" | "HEAD")
            && (self.conversion.as_ref().and_then(convert::Job::address) == Some(uri)
                || self
                    .mp4
                    .as_ref()
                    .and_then(|m| m.active.get())
                    .is_some_and(|((_, address), _)| uri == address))
    }

    pub fn response(&self, uri: &str, method: &str) -> Option<WebResourceResponse> {
        if let Some(raw) = uri.strip_prefix("https://brisa.invalid/player-convert?id=") {
            let data = self
                .conversion
                .as_ref()
                .filter(|job| method == "GET" && Some(job.id) == raw.parse().ok())
                .map_or(serde_json::Value::Bool(false), convert::Job::poll);
            return Some(
                WebResourceResponse::new(data.to_string().into_bytes())
                    .content_type("application/json")
                    .header("Cache-Control", "no-store"),
            );
        }
        if let Some(raw) = uri.strip_prefix("https://brisa.invalid/player-mp4?id=") {
            let mut data = "false".to_owned();
            if let Some(m) = &self.mp4
                && method == "GET"
                && Some(m.id) == raw.parse().ok()
            {
                if m.active.get().is_none() {
                    match m.ready.try_recv() {
                        Ok(Ok(route)) => {
                            let _ = m.active.set(route);
                        }
                        Ok(Err(error)) => data = desktop_error(&error).to_string(),
                        Err(TryRecvError::Empty) => data = "null".to_owned(),
                        _ => (),
                    }
                }
                if let Some(((_, address), seekable)) = m.active.get() {
                    data = if *seekable {
                        serde_json::json!(address)
                    } else {
                        serde_json::json!({"address":address,"seekable":false})
                    }
                    .to_string();
                }
            }
            return Some(
                WebResourceResponse::new(data.into_bytes())
                    .content_type("application/json")
                    .header("Cache-Control", "no-store"),
            );
        }
        if let Some(raw) = uri.strip_prefix("https://brisa.invalid/player-tv-read?id=") {
            let mut data = "null".to_string();
            if let Some(cast) = &self.cast
                && method == "GET"
                && Some(cast.id) == raw.parse().ok()
                && let Ok(job) = cast.reads.try_recv()
            {
                let mut pending = cast.pending.borrow_mut();
                if pending.len() < 6 {
                    pending.insert(job.ticket, job.reply);
                    data = serde_json::json!({"ticket":job.ticket,"begin":job.begin,"end":job.end})
                        .to_string();
                }
            }
            return Some(
                WebResourceResponse::new(data.into_bytes())
                    .content_type("application/json")
                    .header("Cache-Control", "no-store"),
            );
        }
        if let Some(raw) = uri.strip_prefix("https://brisa.invalid/player-tv?id=") {
            let result = self
                .cast
                .as_ref()
                .filter(|cast| method == "GET" && Some(cast.id) == raw.parse().ok())
                .map(|cast| cast.events.try_recv());
            let data = match result {
                Some(Ok(data)) => data,
                Some(Err(TryRecvError::Empty)) => "null".into(),
                _ => "false".into(),
            };
            return Some(
                WebResourceResponse::new(data.into_bytes())
                    .content_type("application/json")
                    .header("Cache-Control", "no-store"),
            );
        }
        let (raw_id, hls) =
            if let Some(id) = uri.strip_prefix("https://brisa.invalid/player-hls?id=") {
                (id, true)
            } else {
                (
                    uri.strip_prefix("https://brisa.invalid/player-transport?id=")?,
                    false,
                )
            };
        let id = (method == "GET")
            .then(|| raw_id.parse::<u32>().ok())
            .flatten();
        let mut destination = None;
        let (body, code, reason) = match id {
            None => (Vec::new(), 403, "Forbidden"),
            Some(id) => match if hls {
                self.hls.get(&id)
            } else {
                self.active
                    .as_ref()
                    .filter(|(active, _)| *active == id)
                    .map(|(_, queue)| queue)
            } {
                None => (Vec::new(), 204, "No Content"),
                Some(receiver) => match receiver.try_recv() {
                    Ok(Packet::Chunk(chunk)) => (chunk, 200, "OK"),
                    Ok(Packet::Finished(code)) => (Vec::new(), code, "Stream ended"),
                    Ok(Packet::HlsComplete(url)) => {
                        destination = url;
                        (Vec::new(), 205, "Reset Content")
                    }
                    Err(TryRecvError::Empty) => (Vec::new(), 204, "No Content"),
                    Err(TryRecvError::Disconnected) => (Vec::new(), 410, "Gone"),
                },
            },
        };
        let mut response = WebResourceResponse::new(body)
            .status(code, reason)
            .content_type("application/octet-stream")
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff");
        if let Some(destination) = destination {
            response = response.header("X-Brisa-Hls-Url", destination.url().as_str());
        }
        Some(response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_failures_never_reflect_private_source_details() {
        use serde_json::json;
        use std::io::Error;
        assert_eq!(
            desktop_error(&Error::other("HTTP 403")),
            json!({"error":"http","status":403})
        );
        assert_eq!(
            desktop_error(&Error::other("HTTP 403 ?token=hidden")),
            json!({"error":"network"})
        );
        assert_eq!(
            desktop_error(&std::io::ErrorKind::NetworkUnreachable.into()),
            json!({"error":"blocked"})
        );
    }

    #[test]
    fn remote_cast_requires_distinct_secret_and_vod_and_ignores_client_media() {
        use serde_json::json;
        let (commands, input) = sync_channel(3);
        let mut playback = Playback {
            cast: Some(CastSession {
                id: 8,
                reads: sync_channel(1).1,
                pending: Default::default(),
                commands,
                events: sync_channel(1).1,
            }),
            ..Default::default()
        };
        let mut cast = json!({
            "brisaTransport":"cast","id":8,"index":0,"url":"https://example.org/v.mp4",
            "seconds":5,"token":"a".repeat(48),"remoteSecret":"a".repeat(48),"hls":false
        });
        assert!(playback.handle(&cast.to_string()));
        assert!(input.try_recv().is_err());
        cast["remoteSecret"] = "b".repeat(48).into();
        for field in ["hls", "live"] {
            cast[field] = true.into();
            assert!(playback.handle(&cast.to_string()));
            assert!(input.try_recv().is_err());
            cast[field] = false.into();
        }
        assert!(playback.handle(&cast.to_string()));
        let start = serde_json::from_str::<serde_json::Value>(&input.try_recv().unwrap()).unwrap();
        assert_eq!(start["remoteSecret"], cast["remoteSecret"]);
        assert!(playback.handle(
            r#"{"brisaTransport":"tvremote","id":8,"state":{"media":"evil","title":"TV"}}"#
        ));
        assert_eq!(input.try_recv().unwrap(), r#"remote:{"title":"TV"}"#);
        assert!(playback.handle(r#"{"brisaTransport":"cancelcast","id":8}"#));
        assert_eq!(input.try_recv(), Err(TryRecvError::Disconnected));
    }

    #[test]
    fn hls_resources_allow_public_cross_origin_hosts_and_bound_ranges() {
        let mut playback = Playback::default();
        assert!(playback.handle(r#"{"brisaTransport":"hlsstart","url":"https://origin.example.com/live.m3u8"}"#));
        assert!(playback.handle(r#"{"brisaTransport":"hlsload","id":1,"url":"https://127.0.0.1/segment.ts"}"#));
        assert!(playback.handle(r#"{"brisaTransport":"hlsload","id":2,"url":"https://cdn.example.net/segment.ts"}"#));
        assert!(playback.hls.contains_key(&2));
        assert!(playback.handle(r#"{"brisaTransport":"hlsload","id":3,"url":"https://origin.example.com/segment.ts","range":[0,99999999]}"#));
        let invalid = playback.hls.get(&1).and_then(|queue| queue.try_recv().ok());
        assert!(matches!(invalid, Some(Packet::Finished(422))));
        let oversized = playback.hls.get(&3).and_then(|queue| queue.try_recv().ok());
        assert!(matches!(oversized, Some(Packet::Finished(416))));
        assert!(playback.handle(r#"{"brisaTransport":"hlsstop"}"#));
        assert!(playback.hls.is_empty() && playback.hls_origin.is_none());
    }

    #[test]
    fn transport_accepts_public_http_and_https_hosts_but_rejects_private_targets() {
        assert!(Source::parse("http://79.127.238.228:8080/live").is_some());
        assert!(Source::parse_hls("https://media.example.org/live.m3u8").is_some());
        assert!(Source::parse_hls("http://media.example.org/live.m3u8").is_some());
        assert!(Source::parse_hls("https://1.1.1.1/live").is_some());
        assert!(Source::parse("https://media.example.org/live.m3u8").is_none());
        assert!(Source::parse("http://media.example.org/live.m3u8").is_none());
        for address in [
            "http://localhost/live",
            "http://127.0.0.1/live",
            "http://2130706433/live",
            "http://10.1.2.3/live",
            "http://169.254.169.254/live",
            "http://100.64.1.2/live",
            "http://224.0.0.1/live",
            "http://[::ffff:7f00:1]/live",
            "http://1.1.1.1:0/live",
            "http://user:pass@1.1.1.1/live",
            "http://1.1.1.1/live#token",
            "http://media.local/live",
            "http://media.internal/live",
        ] {
            assert!(Source::parse_hls(address).is_none(), "{address}");
        }
    }

    #[test]
    fn hls_redirects_allow_public_cdns_but_reject_private_hosts_and_tls_downgrades() {
        let Some(original) = Source::parse_hls("https://origin.example.com/live/list.m3u8") else {
            panic!("the test URL must be a valid HTTPS endpoint");
        };
        let first = original.hls_redirect(&original, "../hls/index.m3u8?token=1");
        assert_eq!(
            first.as_ref().map(|source| source.url().as_str()),
            Some("https://origin.example.com/hls/index.m3u8?token=1")
        );
        let Some(first) = first else { return };
        let cdn = original.hls_redirect(&first, "https://video-cdn.example.net/segments/1.ts");
        assert_eq!(cdn.as_ref().map(|source| source.url().host_str()), Some(Some("video-cdn.example.net")));
        assert!(original.hls_redirect(&first, "https://127.0.0.1/private.ts").is_none());
        for invalid in [
            "",
            "http://origin.example.com/insecure.m3u8",
            "https://user:pass@cdn.example.net/list.m3u8",
            "/list.m3u8#fragment",
            "/bad\nlocation",
            "\\\\cdn.example.net/list.m3u8",
        ] {
            assert!(original.hls_redirect(&first, invalid).is_none(), "{invalid:?}");
        }
    }
}

#[test]
#[ignore = "requires explicit permission to play a public clip on the selected TV"]
fn tv_redirect_smoke() {
    use std::time::Duration;
    let model = std::env::var("BRISA_TEST_RENDERER").unwrap();
    assert!(!model.is_empty());
    let session = crate::player_transport::CastSession::discover(1, None).unwrap();
    let devices: serde_json::Value = serde_json::from_str(
        &session
            .events
            .recv_timeout(Duration::from_secs(30))
            .unwrap(),
    )
    .unwrap();
    let matches: Vec<_> = devices
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .filter(|(_, device)| device["name"].as_str().unwrap_or("").contains(&model))
        .collect();
    assert_eq!(matches.len(), 1, "expected one matching TV");
    let url = crate::http::tv_relay::secure_location(
        &Url::parse("https://media.example/start").unwrap(),
        "http://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4",
    )
    .unwrap();
    let token = std::env::var("BRISA_TEST_NONCE").unwrap();
    session.commands.send(serde_json::json!({"index":matches[0].0,"token":token,"url":url.as_str(),"seconds":0,"hls":false}).to_string()).unwrap();
    let reply = session
        .events
        .recv_timeout(Duration::from_secs(45))
        .unwrap();
    assert_eq!(reply, r#""playing""#);
    std::thread::sleep(Duration::from_secs(6));
}
