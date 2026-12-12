use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc::{Receiver, TryRecvError, sync_channel},
    },
    thread,
};

use serde::Deserialize;
use url::{Host, Url};
use windows_webview::WebResourceResponse;

pub struct Source(Url);

impl Source {
    fn parse(raw: &str) -> Option<Self> {
        if raw.len() > 8192 || raw.bytes().any(|byte| byte <= b' ' || byte == 127) {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        if url.scheme() != "http"
            || url.port() == Some(0)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        // Literal IPv4 addresses let us enforce the destination before connecting.
        let Some(Host::Ipv4(ip)) = url.host() else {
            return None;
        };
        let [a, b, c, _] = ip.octets();
        let special = matches!(a, 0 | 10 | 127 | 224..=255)
            || matches!(
                (a, b, c),
                (100, 64..=127, _)
                    | (169, 254, _)
                    | (172, 16..=31, _)
                    | (192, 0, 0 | 2)
                    | (192, 88, 99)
                    | (192, 168, _)
                    | (198, 18 | 19, _)
                    | (198, 51, 100)
                    | (203, 0, 113)
            );
        (!special).then_some(Self(url))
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
        let source = Self::parse(destination.as_str())?;
        (source.url().origin() == self.url().origin()).then_some(source)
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
        token: String,
    },
    Cancelcast {
        id: u32,
    },
}

#[derive(Default)]
pub struct Playback {
    active: Option<(u32, Receiver<Packet>)>,
    cast: Option<CastSession>,
    hls_origin: Option<url::Origin>,
    hls: HashMap<u32, Receiver<Packet>>,
}

struct CastSession {
    id: u32,
    commands: std::sync::mpsc::SyncSender<String>,
    events: Receiver<String>,
}

impl CastSession {
    fn discover(id: u32) -> Option<Self> {
        use std::{
            io::{BufRead, BufReader, Write},
            os::windows::process::CommandExt,
            process::{Command, Stdio},
            time::Duration,
        };
        let slot = Slot::acquire()?;
        let (commands, input) = sync_channel::<String>(1);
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
                let mut reader = BufReader::new(child.stdout.take().unwrap()).lines();
                let mut relay = None;
                if let Some(Ok(line)) = reader.next()
                    && let Ok(devices) = serde_json::from_str::<Vec<serde_json::Value>>(&line)
                    && output
                        .send(
                            serde_json::json!(
                                devices.iter().map(|d| &d["name"]).collect::<Vec<_>>()
                            )
                            .to_string(),
                        )
                        .is_ok()
                    && !devices.is_empty()
                    && let Ok(data) = input.recv_timeout(Duration::from_secs(90))
                    && let Ok(mut command) = serde_json::from_str::<serde_json::Value>(&data)
                    && let Some(index) = command["index"].as_u64()
                    && let Some(device) = devices.get(index as usize)
                    && (command["hls"] == true || {
                        relay = device["ip"].as_str().and_then(|ip| {
                            crate::http::tv_relay::start(
                                ip.parse().ok()?,
                                command["token"].as_str()?,
                                Url::parse(command["url"].as_str()?).ok()?,
                            )
                            .ok()
                        });
                        if let Some((_, address)) = &relay {
                            command["url"] = serde_json::json!(address);
                            true
                        } else {
                            false
                        }
                    })
                    && writeln!(child.stdin.take().unwrap(), "{command}").is_ok()
                    && let Some(Ok(result)) = reader.next()
                    && result == r#""playing""#
                {
                    if output.send(result).is_ok() && relay.is_some() {
                        let _ = input.recv_timeout(Duration::from_secs(6 * 3600));
                    }
                } else if let Some((relay, _)) = &relay {
                    let _ = output.send(
                        serde_json::json!({"stage":relay.1.load(Ordering::Relaxed)}).to_string(),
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
        })
    }
}

impl Playback {
    pub fn handle(&mut self, data: &str) -> bool {
        if data.len() > 16_384 {
            return false;
        }
        let Ok(message) = serde_json::from_str::<Message>(data) else {
            return false;
        };
        match message {
            Message::Discover { id } => self.cast = CastSession::discover(id),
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
                token,
            } => {
                if let Some(cast) = &self.cast
                    && cast.id == id
                    && index < 16
                    && let Ok(uri) = Url::parse(&url)
                    && uri.scheme() == "https"
                    && uri.username().is_empty()
                    && uri.password().is_none()
                    && matches!(uri.host(), Some(Host::Domain(host)) if host.contains('.') && !host.ends_with(".local") && !host.ends_with(".invalid"))
                {
                    let _ = cast.commands.try_send(serde_json::json!({
                        "index":index, "token":token, "url":uri.as_str(), "seconds":seconds.min(86399), "hls":hls
                    }).to_string());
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
                self.hls_origin = Source::parse(&url).map(|source| source.url().origin());
            }
            Message::HlsLoad { id, url, range } => self.open_hls(id, Source::parse(&url), range),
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

    fn open_hls(&mut self, id: u32, source: Option<Source>, range: Option<(u64, u64)>) {
        if self.hls.len() >= 8 || self.hls.contains_key(&id) {
            return;
        }
        let (sender, receiver) = sync_channel(3);
        self.hls.insert(id, receiver);
        let source =
            source.filter(|source| self.hls_origin.as_ref() == Some(&source.url().origin()));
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
                let result = crate::http::read_hls_resource(&source, range, |chunk| {
                    sender.send(Packet::Chunk(chunk.to_vec())).is_ok()
                });
                let _ = sender.send(match result {
                    Ok(destination) => Packet::HlsComplete(destination),
                    Err(status) => Packet::Finished(status),
                });
            });
    }

    pub fn response(&self, uri: &str, method: &str) -> Option<WebResourceResponse> {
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
    fn hls_resources_require_the_open_playlist_origin_and_a_bounded_range() {
        let mut playback = Playback::default();
        assert!(
            playback
                .handle(r#"{"brisaTransport":"hlsstart","url":"http://1.1.1.1:8080/live.m3u8"}"#)
        );
        assert!(
            playback.handle(
                r#"{"brisaTransport":"hlsload","id":1,"url":"http://127.0.0.1/segment.ts"}"#
            )
        );
        assert!(
            playback
                .handle(r#"{"brisaTransport":"hlsload","id":2,"url":"http://1.1.1.1/segment.ts"}"#)
        );
        assert!(playback.handle(r#"{"brisaTransport":"hlsload","id":3,"url":"http://1.1.1.1:8080/segment.ts","range":[0,99999999]}"#));
        for (id, status) in [(1, 422), (2, 422), (3, 416)] {
            let packet = playback
                .hls
                .get(&id)
                .and_then(|queue| queue.try_recv().ok());
            assert!(matches!(packet, Some(Packet::Finished(code)) if code == status));
        }
        assert!(playback.handle(r#"{"brisaTransport":"hlsstop"}"#));
        assert!(playback.hls.is_empty() && playback.hls_origin.is_none());
    }

    #[test]
    fn transport_requires_public_http_ipv4() {
        assert!(Source::parse("http://79.127.238.228:8080/live").is_some());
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
            "https://1.1.1.1/live",
            "http://example.org/live",
        ] {
            assert!(Source::parse(address).is_none());
        }
    }

    #[test]
    fn hls_redirects_stay_on_the_original_public_ip_and_port() {
        let Some(original) = Source::parse("http://1.1.1.1:8080/live/list.m3u8") else {
            panic!("the test URL must be a public HTTP endpoint");
        };
        let first = original.hls_redirect(&original, "../hls/index.m3u8?token=1");
        assert_eq!(
            first.as_ref().map(|source| source.url().as_str()),
            Some("http://1.1.1.1:8080/hls/index.m3u8?token=1")
        );
        let Some(first) = first else { return };
        let second = original.hls_redirect(&first, "next.m3u8");
        assert_eq!(
            second.as_ref().map(|source| source.url().as_str()),
            Some("http://1.1.1.1:8080/hls/next.m3u8")
        );
        assert!(
            original
                .hls_redirect(&first, "//1.1.1.1:8080/list.m3u8")
                .is_some()
        );
        for invalid in [
            "",
            "http://1.1.1.1/list.m3u8",
            "http://8.8.8.8:8080/list.m3u8",
            "http://127.0.0.1:8080/list.m3u8",
            "http://example.org:8080/list.m3u8",
            "http://user:pass@1.1.1.1:8080/list.m3u8",
            "https://1.1.1.1:8080/list.m3u8",
            "/list.m3u8#fragment",
            "/bad\nlocation",
            "\\\\1.1.1.1:8080/list.m3u8",
        ] {
            assert!(
                original.hls_redirect(&first, invalid).is_none(),
                "{invalid:?}"
            );
        }
    }
}
