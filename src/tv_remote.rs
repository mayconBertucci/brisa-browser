//! Session-scoped control and playback page for the selected television.
use serde_json::{Value, json};
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream, UdpSocket},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const PAGE: &str = include_str!("tv_remote.html");
const HEADER_LIMIT: usize = 8192;
const BODY_LIMIT: usize = 1024;
const MAX_ATTEMPTS: u8 = 8;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);
const SESSION_TIMEOUT: Duration = Duration::from_secs(6 * 3600);
const MAX_POSITION: f64 = 24.0 * 3600.0;

pub struct Remote {
    address: String,
    pin: String,
    local_ip: Ipv4Addr,
    shared: Arc<Shared>,
}

struct Shared {
    stopped: AtomicBool,
    session: Mutex<Session>,
}

#[derive(Default)]
struct Session {
    state: Value,
    progress: Option<Value>,
    action: Option<String>,
    last_action: u64,
    attempts: u8,
    paired: bool,
}

impl Remote {
    pub fn start(ip: Ipv4Addr, secret: &str) -> io::Result<Self> {
        if !ip.is_private()
            || secret.len() != 48
            || !secret.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }

        // Separate random bits for the PIN and the session credential.
        let number = u64::from_str_radix(&secret[..12], 16).map_err(io::Error::other)?;
        let pin = format!("{:06}", number % 1_000_000);
        let token = secret[12..].to_string();
        let route = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        route.connect((ip, 1900))?;
        let local_ip = match route.local_addr()? {
            std::net::SocketAddr::V4(address) if address.ip().is_private() => *address.ip(),
            _ => return Err(io::ErrorKind::AddrNotAvailable.into()),
        };
        let listener = TcpListener::bind(SocketAddrV4::new(local_ip, 0))?;
        let host = listener.local_addr()?.to_string();
        let address = format!("http://{host}/");
        listener.set_nonblocking(true)?;
        let shared = Arc::new(Shared {
            stopped: AtomicBool::new(false),
            session: Mutex::new(Session::default()),
        });
        let (worker, worker_pin) = (shared.clone(), pin.clone());
        thread::Builder::new()
            .name("brisa-tv-remote".into())
            .spawn(move || {
                let start = Instant::now();
                let origin = format!("http://{host}");
                while !worker.stopped.load(Ordering::Acquire) && start.elapsed() < SESSION_TIMEOUT {
                    match listener.accept() {
                        Ok((socket, peer)) if peer.ip() == ip => {
                            let _ = serve(
                                socket,
                                &host,
                                &origin,
                                &worker_pin,
                                &token,
                                local_ip,
                                &worker,
                            );
                        }
                        Ok(_) => {}
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(25));
                        }
                        Err(_) => break,
                    }
                }
                worker.stopped.store(true, Ordering::Release);
            })?;
        Ok(Self {
            address,
            pin,
            local_ip,
            shared,
        })
    }

    pub fn poll(&self, state: &Value, media: &str) -> Value {
        if self.shared.stopped.load(Ordering::Acquire) {
            return Value::Null;
        }
        let mut state = public_state(state, media, self.local_ip);
        let Ok(mut session) = self.shared.session.lock() else {
            return Value::Null;
        };
        if session.state["media"] != state["media"] {
            session.progress = None;
            session.action = None;
        } else if state["command"].is_null() {
            // The desktop may publish several snapshots between TV requests.
            state["command"] = session.state["command"].take();
        }
        session.state = state;
        json!({
            "address": self.address,
            "pin": self.pin,
            "paired": session.paired,
            "action": session.action.take(),
            "progress": session.progress.take(),
        })
    }
}

impl Drop for Remote {
    fn drop(&mut self) {
        self.shared.stopped.store(true, Ordering::Release);
    }
}

fn display_text(value: &Value, max: usize) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_control())
        .take(max)
        .collect()
}

fn seconds(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|value| (0.0..=MAX_POSITION).contains(value))
}

fn local_media(url: &str, ip: Ipv4Addr) -> bool {
    let Some((authority, path)) = url
        .strip_prefix("http://")
        .and_then(|value| value.split_once('/'))
    else {
        return false;
    };
    let Some((host, port)) = authority.split_once(':') else {
        return false;
    };
    let Some((name, extension)) = path.rsplit_once('.') else {
        return false;
    };
    host == ip.to_string()
        && port.parse::<u16>().is_ok_and(|value| value != 0)
        && name.len() == 48
        && name.bytes().all(|byte| byte.is_ascii_hexdigit())
        && extension == "mp4"
}

fn public_state(state: &Value, media: &str, ip: Ipv4Addr) -> Value {
    let episodes: Vec<_> = state["episodes"]
        .as_array()
        .into_iter()
        .flatten()
        .take(5000)
        .filter_map(|episode| {
            Some(json!({
                "season": episode["season"].as_u64(),
                "number": episode["number"].as_u64(),
                "name": display_text(&episode["name"], 160),
                "index": episode["index"].as_u64()?,
                "watched": episode["watched"] == true,
            }))
        })
        .collect();

    let command = state["command"]["action"].as_str().and_then(|action| {
        let id = state["command"]["id"].as_u64()?;
        match action {
            "pause" | "resume" | "back" | "forward" | "stop" => {
                Some(json!({ "id": id, "action": action }))
            }
            "seek" => {
                let target = seconds(&state["command"]["seconds"])?;
                Some(json!({ "id": id, "action": action, "seconds": target }))
            }
            _ => None,
        }
    });

    json!({
        "title": display_text(&state["title"], 240),
        "artwork": state["artwork"].as_str().filter(|url| {
            url.len() < 512 && !url.contains(['?', '#', '\\'])
                && ["https://images.metahub.space/", "https://image.tmdb.org/", "https://m.media-amazon.com/"]
                    .iter().any(|base| url.starts_with(base))
        }),
        "duplex": true,
        "episodes": episodes,
        "current": state["current"].as_u64(),
        "paused": state["paused"].as_bool().unwrap_or(false),
        "seconds": seconds(&state["seconds"]).unwrap_or(0.0),
        "duration": seconds(&state["duration"]),
        "countdown": state["countdown"].as_u64().filter(|value| *value <= 120),
        "autoplay": state["autoplay"].as_bool().unwrap_or(false),
        "busy": state["busy"].as_bool().unwrap_or(false),
        "canNext": state["canNext"].as_bool().unwrap_or(false),
        "media": local_media(media, ip).then_some(media),
        "offset": seconds(&state["offset"]).unwrap_or(0.0),
        "command": command,
    })
}

fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0, |diff, (left, right)| diff | (left ^ right))
            == 0
}

struct Request {
    route: Route,
    token: String,
    sequence: Option<u64>,
    body: String,
}

#[derive(Clone, Copy)]
enum Route {
    Page,
    Pair,
    State,
    Action,
    Progress,
}

impl Route {
    fn is_post(self) -> bool {
        matches!(self, Self::Pair | Self::Action | Self::Progress)
    }
}

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn read_more(socket: &mut TcpStream, target: &mut [u8], deadline: Instant) -> io::Result<usize> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    socket.set_read_timeout(Some(remaining))?;
    socket.read(target)
}

fn parse(socket: &mut TcpStream, host: &str, origin: &str) -> io::Result<Request> {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let mut buffer = vec![0; HEADER_LIMIT + BODY_LIMIT];
    let mut size = 0;
    let headers_end = loop {
        if size >= HEADER_LIMIT {
            return Err(invalid());
        }
        let read = read_more(socket, &mut buffer[size..HEADER_LIMIT], deadline)?;
        if read == 0 {
            return Err(invalid());
        }
        let previous = size;
        size += read;
        if let Some(position) = buffer[previous.saturating_sub(3)..size]
            .windows(4)
            .position(|bytes| bytes == b"\r\n\r\n")
        {
            break previous.saturating_sub(3) + position;
        }
    };
    let headers = std::str::from_utf8(&buffer[..headers_end]).map_err(io::Error::other)?;
    let mut lines = headers.split("\r\n");
    let mut headline = lines.next().ok_or_else(invalid)?.split(' ');
    let route = match (headline.next(), headline.next()) {
        (Some("GET"), Some("/")) => Route::Page,
        (Some("GET"), Some("/state")) => Route::State,
        (Some("POST"), Some("/pair")) => Route::Pair,
        (Some("POST"), Some("/action")) => Route::Action,
        (Some("POST"), Some("/progress")) => Route::Progress,
        _ => return Err(invalid()),
    };
    if !matches!(headline.next(), Some("HTTP/1.1") | Some("HTTP/1.0")) || headline.next().is_some()
    {
        return Err(invalid());
    }

    let (mut client_host, mut client_origin, mut content_type, mut length, mut token, mut sequence) =
        (None, None, None, None, None, None);
    for line in lines {
        let (key, value) = line.split_once(':').ok_or_else(invalid)?;
        let value = value.trim();
        let field = match key.to_ascii_lowercase().as_str() {
            "host" => &mut client_host,
            "origin" => &mut client_origin,
            "content-length" => &mut length,
            "content-type" => &mut content_type,
            "x-brisa" => &mut token,
            "x-brisa-seq" => &mut sequence,
            "transfer-encoding" | "expect" => return Err(invalid()),
            _ => continue,
        };
        if field.replace(value).is_some() {
            return Err(invalid());
        }
    }
    if client_host != Some(host) || client_origin.is_some_and(|value| value != origin) {
        return Err(invalid());
    }
    let body_size = match length {
        Some(value) => value.parse::<usize>().map_err(io::Error::other)?,
        None => 0,
    };
    let start = headers_end + 4;
    if body_size > BODY_LIMIT || size > start + body_size {
        return Err(invalid());
    }
    if route.is_post() {
        if body_size == 0
            || !content_type.is_some_and(|value| {
                value
                    .split(';')
                    .next()
                    .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("text/plain"))
            })
        {
            return Err(invalid());
        }
    } else if body_size != 0 {
        return Err(invalid());
    }
    let token = token.unwrap_or_default().to_string();
    let sequence = sequence.and_then(|number| number.parse().ok());
    while size < start + body_size {
        let read = read_more(socket, &mut buffer[size..start + body_size], deadline)?;
        if read == 0 {
            return Err(invalid());
        }
        size += read;
    }
    let body = std::str::from_utf8(&buffer[start..size])
        .map_err(io::Error::other)?
        .to_string();
    Ok(Request {
        route,
        token,
        sequence,
        body,
    })
}

fn send(
    socket: &mut TcpStream,
    status: &str,
    mime: &str,
    body: &str,
    ip: Ipv4Addr,
) -> io::Result<()> {
    let length = if status == "204 No Content" {
        String::new()
    } else {
        format!("Content-Length: {}\r\n", body.len())
    };
    write!(
        socket,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}; charset=utf-8\r\n{length}\
        Connection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
        X-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n\
        Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
        connect-src 'self'; img-src https://images.metahub.space https://image.tmdb.org https://m.media-amazon.com; media-src http://{ip}:*; base-uri 'none'; frame-ancestors 'none'; form-action 'self'\r\n\r\n"
    )?;
    socket.write_all(body.as_bytes())
}

fn serve(
    mut socket: TcpStream,
    host: &str,
    origin: &str,
    pin: &str,
    token: &str,
    local_ip: Ipv4Addr,
    shared: &Shared,
) -> io::Result<()> {
    socket.set_nonblocking(false)?;
    socket.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let request = match parse(&mut socket, host, origin) {
        Ok(request) => request,
        Err(_) => return send(&mut socket, "400 Bad Request", "text/plain", "", local_ip),
    };
    if shared.stopped.load(Ordering::Acquire) {
        return Ok(());
    }
    if matches!(request.route, Route::Page) {
        return send(&mut socket, "200 OK", "text/html", PAGE, local_ip);
    }
    let (status, mime, body) = {
        let mut session = shared
            .session
            .lock()
            .map_err(|_| io::Error::other("TV remote unavailable"))?;
        handle(request, pin, token, &mut session)
    };
    send(&mut socket, status, mime, &body, local_ip)
}

fn handle(
    request: Request,
    pin: &str,
    token: &str,
    session: &mut Session,
) -> (&'static str, &'static str, String) {
    let text = |status| (status, "text/plain", String::new());
    if matches!(request.route, Route::Pair) {
        if session.paired {
            return text("409 Conflict");
        }
        if session.attempts >= MAX_ATTEMPTS {
            return text("429 Too Many Requests");
        }
        session.attempts += 1;
        if !same_secret(&request.body, pin) {
            return text("401 Unauthorized");
        }
        session.paired = true;
        return ("200 OK", "text/plain", token.to_string());
    }

    if !session.paired || !same_secret(&request.token, token) {
        return text("401 Unauthorized");
    }
    match request.route {
        Route::State => {
            let reply = session.state.to_string();
            if let Some(command) = session.state.get_mut("command") {
                command.take();
            }
            ("200 OK", "application/json", reply)
        }
        Route::Action => {
            let Some(sequence) = request
                .sequence
                .filter(|value| *value > session.last_action)
            else {
                return text("409 Conflict");
            };
            session.last_action = sequence;
            if session.action.is_some() {
                return text("409 Conflict");
            }
            if !valid_action(&request.body, &session.state) {
                return text("400 Bad Request");
            }
            session.action = Some(request.body);
            text("204 No Content")
        }
        Route::Progress => {
            let Some(progress) = parse_progress(&request.body, &session.state) else {
                return text("400 Bad Request");
            };
            let ack = progress["ack"].as_u64();
            if ack.is_some() && ack == session.state["command"]["id"].as_u64() {
                session.state["command"].take();
            }
            session.progress = Some(progress);
            // Reuse the progress response for controls on the same connection.
            // Legacy receivers continue fetching /state separately.
            if session.progress.as_ref().is_some_and(|p| p["ack"].is_number()) {
                ("200 OK", "application/json", session.state.to_string())
            } else {
                text("204 No Content")
            }
        }
        _ => text("400 Bad Request"),
    }
}

fn valid_action(action: &str, state: &Value) -> bool {
    match action {
        "pause" | "resume" | "back" | "forward" | "stop" | "cancel" => true,
        "next" => state["canNext"] == true,
        _ => {
            let Some(index) = action
                .strip_prefix("episode:")
                .and_then(|tail| tail.parse::<u64>().ok())
            else {
                return false;
            };
            state["episodes"].as_array().is_some_and(|episodes| {
                episodes
                    .iter()
                    .any(|episode| episode["index"].as_u64() == Some(index))
            })
        }
    }
}

fn parse_progress(body: &str, state: &Value) -> Option<Value> {
    let value: Value = serde_json::from_str(body).ok()?;
    let media = value["media"].as_str()?;
    if state["media"].as_str() != Some(media) {
        return None;
    }
    let position = seconds(&value["seconds"])?;
    let duration = seconds(&value["duration"]);
    if (!value["duration"].is_null() && duration.is_none())
        || duration.is_some_and(|total| position > total + 2.0)
        || !(value["error"].is_null() || value["error"].is_boolean())
    {
        return None;
    }
    Some(json!({
        "media": media,
        "seconds": position,
        "duration": duration,
        "paused": value["paused"].as_bool()?,
        "ended": value["ended"].as_bool()?,
        "error": value["error"],
        "ack": value["ack"].as_i64(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(route: Route, token: &str, sequence: Option<u64>, body: &str) -> Request {
        Request {
            route,
            token: token.into(),
            sequence,
            body: body.into(),
        }
    }

    #[test]
    fn pairs_once_and_rejects_replayed_commands() {
        let mut session = Session {
            state: json!({"episodes":[{"index":3}]}),
            ..Session::default()
        };
        assert_eq!(
            handle(
                request(Route::State, "token", None, ""),
                "123456",
                "token",
                &mut session
            )
            .0,
            "401 Unauthorized"
        );
        assert_eq!(
            handle(
                request(Route::Pair, "", None, "123456"),
                "123456",
                "token",
                &mut session
            )
            .2,
            "token"
        );
        assert_eq!(
            handle(
                request(Route::Pair, "", None, "123456"),
                "123456",
                "token",
                &mut session
            )
            .0,
            "409 Conflict"
        );
        assert_eq!(
            handle(
                request(Route::Action, "token", Some(1), "episode:3"),
                "123456",
                "token",
                &mut session
            )
            .0,
            "204 No Content"
        );
        assert_eq!(session.action.take().as_deref(), Some("episode:3"));
        assert_eq!(
            handle(
                request(Route::Action, "token", Some(1), "episode:3"),
                "123456",
                "token",
                &mut session
            )
            .0,
            "409 Conflict"
        );
        assert_eq!(
            handle(
                request(Route::Action, "token", Some(2), "episode:4"),
                "123456",
                "token",
                &mut session
            )
            .0,
            "400 Bad Request"
        );
    }

    #[test]
    fn expires_pairing_after_eight_wrong_codes() {
        let mut session = Session::default();
        for _ in 0..MAX_ATTEMPTS {
            assert_eq!(
                handle(
                    request(Route::Pair, "", None, "000000"),
                    "123456",
                    "token",
                    &mut session
                )
                .0,
                "401 Unauthorized"
            );
        }
        assert_eq!(
            handle(
                request(Route::Pair, "", None, "123456"),
                "123456",
                "token",
                &mut session
            )
            .0,
            "429 Too Many Requests"
        );
    }

    #[test]
    fn keeps_only_the_local_relay_and_matching_progress() {
        let ip = Ipv4Addr::new(192, 168, 1, 2);
        let media = format!("http://{ip}:12500/{}.mp4", "a".repeat(48));
        let state = public_state(
            &json!({"media": "http://192.168.1.2:12500/forged.mp4", "url":"https://external.test/video","episodes":[{"index":1,"url":"secret"}]}),
            &media,
            ip,
        );
        assert_eq!(state["media"], media);
        assert!(state.get("url").is_none());
        assert!(state["episodes"][0].get("url").is_none());
        let progress = json!({"media":media,"seconds":12,"duration":13,"paused":false,"ended":false,"error":false});
        assert!(parse_progress(&progress.to_string(), &state).is_some());
        assert!(parse_progress(&progress.to_string(), &json!({ "media": null })).is_none());
        assert!(
            public_state(&json!({"media":media}), "https://external.test/video", ip)["media"]
                .is_null()
        );
    }

    #[test]
    fn public_seek_has_a_bounded_position() {
        let state = |seconds: f64| {
            public_state(
                &json!({"command":{"id":7,"action":"seek","seconds":seconds}}),
                "",
                Ipv4Addr::LOCALHOST,
            )
        };
        assert_eq!(state(4.5)["command"]["seconds"], 4.5);
        assert!(state(-1.0)["command"].is_null());
        assert!(state(MAX_POSITION + 1.0)["command"].is_null());
    }

    #[test]
    fn local_http_pairing_and_command_delivery() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let shared = Shared {
            stopped: AtomicBool::new(false),
            session: Mutex::new(Session::default()),
        };
        let call = |request: &str, headers: &str, body: &str| {
            let mut client = TcpStream::connect(addr).unwrap();
            let (socket, _) = listener.accept().unwrap();
            socket.set_nonblocking(true).unwrap();
            write!(client,"{request} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nContent-Length: {}\r\nContent-Type: text/plain;charset=UTF-8\r\n{headers}\r\n{body}",body.len()).unwrap();
            serve(
                socket,
                &addr.to_string(),
                &format!("http://{addr}"),
                "012345",
                "abc",
                Ipv4Addr::LOCALHOST,
                &shared,
            )
            .unwrap();
            let mut reply = String::new();
            client.read_to_string(&mut reply).unwrap();
            reply
        };
        assert!(call("GET /state", "", "").starts_with("HTTP/1.1 401"));
        assert!(call("POST /pair", "", "012345").ends_with("\r\n\r\nabc"));
        assert!(
            call(
                "POST /action",
                "X-Brisa: abc\r\nX-Brisa-Seq: 1\r\n",
                "forward"
            )
            .starts_with("HTTP/1.1 204")
        );
        assert_eq!(
            shared.session.lock().unwrap().action.as_deref(),
            Some("forward")
        );
    }
}
