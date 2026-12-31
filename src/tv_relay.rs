//! One short-lived, read-only media route for the selected renderer.
use super::{
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_CONTENT_RANGE, WINHTTP_QUERY_CONTENT_TYPE,
    open_with_range,
};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use url::Url;

pub struct Relay(
    Arc<AtomicBool>,
    pub Arc<std::sync::atomic::AtomicU8>,
    pub Option<Prepared>,
);

#[derive(Clone)]
pub struct Prepared(Option<Url>, Arc<Cache>);
impl Prepared {
    pub fn from_reader(total: u64, read: BrowserRead) -> io::Result<Self> {
        if total == 0 || total > MAX_VIDEO {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self(None, Arc::new(Cache {
            original: None,
            kind: "video/mp4",
            total,
            bytes: Vec::new(),
            browser: Some(read),
        })))
    }

    pub fn to_tv(&self, ip: Ipv4Addr, token: &str) -> io::Result<(Relay, String)> {
        if !ip.is_private() || token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let Self(url, cache) = self.clone();
        listen(ip, token, "mp4", move |socket, path, stop, stage| {
            serve(socket, path, url.clone(), stop, stage, &cache)
        })
    }
}
impl Drop for Relay {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

// Data requests carry offsets only. The renderer cannot choose a URL.
pub type BrowserRead = Arc<dyn Fn(u64, u64) -> io::Result<(Vec<u8>, u64)> + Send + Sync>;

pub fn start(
    ip: Ipv4Addr,
    token: &str,
    url: Url,
    browser: Option<BrowserRead>,
    mp4_only: bool,
) -> io::Result<(Relay, String)> {
    if url.scheme() != "https" {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    start_for(ip, token, url, browser, mp4_only)
}

// Only original HTTP media URLs use the isolated MP4 path.
pub fn start_queued(
    ip: Ipv4Addr,
    token: &str,
    url: Url,
    mp4_only: bool,
) -> io::Result<(Relay, String)> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    start_for(ip, token, url, None, mp4_only)
}

pub fn desktop(token: &str, mut url: Url) -> io::Result<((Relay, String), Option<Forward>)> {
    if url.scheme() != "http" || token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let original = url.clone();
    let video = open_clear(&mut url, Some(0), true)?;
    let bytes = video.prefix()?;
    let (kind, ext) = container(video.mime, &bytes)?;
    if !video.partial {
        return forward_route(token, original, video, bytes, kind, ext);
    }
    let cache = Arc::new(Cache {
        original: (original != url).then_some(original),
        kind,
        total: video.total.ok_or(io::ErrorKind::InvalidData)?,
        bytes,
        browser: None,
    });
    let prepared = (kind == "video/mp4").then(|| Prepared(Some(url.clone()), cache.clone()));
    let (mut relay, address) = listen(
        Ipv4Addr::LOCALHOST,
        token,
        ext,
        move |socket, path, stop, stage| {
            serve(socket, path, Some(url.clone()), stop, stage, &cache)
        },
    )?;
    relay.2 = prepared;
    Ok(((relay, address), None))
}

// Converted files never have a network fallback or a LAN route.
pub fn desktop_file(token: &str, total: u64, read: BrowserRead) -> io::Result<(Relay, String)> {
    if token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit()) || total == 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let cache = Cache {
        original: None,
        kind: "video/mp4",
        total,
        bytes: Vec::new(),
        browser: Some(read),
    };
    listen(
        Ipv4Addr::LOCALHOST,
        token,
        "mp4",
        move |socket, path, stop, stage| serve(socket, path, None, stop, stage, &cache),
    )
}

#[test]
fn converted_video_supports_byte_ranges_on_loopback() {
    let token = "b".repeat(48);
    let read: BrowserRead =
        Arc::new(|begin, end| Ok((b"abcdefghij"[begin as usize..=end as usize].to_vec(), 10)));
    let (_relay, address) = desktop_file(&token, 10, read).unwrap();
    let url = Url::parse(&address).unwrap();
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, url.port().unwrap())).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    write!(
        socket,
        "GET /{token}.mp4 HTTP/1.0\r\nRange: bytes=3-5\r\n\r\n"
    )
    .unwrap();
    let mut result = String::new();
    socket.read_to_string(&mut result).unwrap();
    assert!(result.starts_with("HTTP/1.0 206"));
    assert!(result.contains("Content-Range: bytes 3-5/10"));
    assert!(result.ends_with("\r\n\r\ndef"));
}

fn start_for(
    ip: Ipv4Addr,
    token: &str,
    mut url: Url,
    browser: Option<BrowserRead>,
    mp4_only: bool,
) -> io::Result<(Relay, String)> {
    if !ip.is_private() || token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // Buffer the beginning before asking a renderer to play. Some TVs issue several
    // probes in quick succession and time out while the origin negotiates TLS.
    let isolated = url.scheme() == "http";
    let original = url.clone();
    let cache = if let Some(read) = browser {
        let (bytes, total) = read(0, 524287)?;
        if total == 0 || total > i64::MAX as u64 || bytes.is_empty() || bytes.len() as u64 > total {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let kind = if bytes.get(4..8) == Some(b"ftyp") {
            "video/mp4"
        } else if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
            "video/x-matroska"
        } else {
            return Err(io::ErrorKind::Unsupported.into());
        };
        Arc::new(Cache {
            kind,
            total,
            bytes,
            browser: Some(read),
            original: None,
        })
    } else {
        let initial = if isolated {
            128 * 1024
        } else {
            2 * 1024 * 1024
        };
        let mut destination = url.clone();
        let (response, mut kind, total) = open_video(&mut destination, Some((0, initial - 1)))?;
        if isolated {
            url = destination;
            if kind == BINARY {
                kind = "video/mp4";
            }
        }
        let mut bytes = vec![0; total.min(initial) as usize];
        let mut filled = 0;
        while filled < bytes.len() {
            let n = response.read(&mut bytes[filled..])?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        if filled == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        bytes.truncate(filled);
        Arc::new(Cache {
            kind,
            total,
            bytes,
            browser: None,
            original: (isolated && original != url).then_some(original),
        })
    };
    // The local TV page only accepts MP4, including browser reads and replacements.
    if (mp4_only || isolated)
        && (cache.kind != "video/mp4" || cache.bytes.get(4..8) != Some(b"ftyp"))
    {
        return Err(io::ErrorKind::Unsupported.into());
    }
    listen(ip, token, "mp4", move |socket, path, stop, stage| {
        serve(socket, path, Some(url.clone()), stop, stage, &cache)
    })
}

#[path = "tv_live.rs"]
pub mod live;

fn listen(
    ip: Ipv4Addr,
    token: &str,
    ext: &str,
    handler: impl Fn(TcpStream, &str, &AtomicBool, &std::sync::atomic::AtomicU8) -> io::Result<()>
    + Send
    + Sync
    + 'static,
) -> io::Result<(Relay, String)> {
    let handler = Arc::new(handler);
    let route = UdpSocket::bind("0.0.0.0:0")?;
    route.connect((ip, 1900))?;
    let local = route.local_addr()?.ip();
    if ip == Ipv4Addr::LOCALHOST && local != ip {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let listener = TcpListener::bind((local, 0))?;
    listener.set_nonblocking(true)?;
    let path = format!("/{token}.{ext}");
    let address = format!("http://{}{path}", listener.local_addr()?);
    let stopped = Arc::new(AtomicBool::new(false));
    let stop = stopped.clone();
    let progress = Arc::new(std::sync::atomic::AtomicU8::new(0));
    let stage = progress.clone();
    thread::Builder::new()
        .name("brisa-tv-relay".into())
        .spawn(move || {
            let start = Instant::now();
            while !stop.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(6 * 3600) {
                match listener.accept() {
                    Ok((socket, peer)) if peer.ip() == ip && Arc::strong_count(&stop) < 6 => {
                        let (path, stop) = (path.clone(), stop.clone());
                        let stage = stage.clone();
                        let handler = handler.clone();
                        stage.fetch_max(1, Ordering::Relaxed);
                        let _ = thread::Builder::new().spawn(move || {
                            let _ = handler(socket, &path, &stop, &stage);
                        });
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(60))
                    }
                    Ok(_) => (),
                    Err(_) => break,
                }
            }
            stop.store(true, Ordering::Release);
        })?;
    Ok((Relay(stopped, progress, None), address))
}

fn range(value: &str) -> Option<(u64, u64)> {
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start = a.parse().ok()?;
    let end = if b.is_empty() {
        i64::MAX as u64
    } else {
        b.parse().ok()?
    };
    (end >= start).then_some((start, end))
}

// A paused renderer can keep the TCP connection open without draining it.
// Never retry a timed-out blocking send: Windows may already have copied bytes.
fn write_media(socket: &mut TcpStream, mut bytes: &[u8], stop: &AtomicBool) -> io::Result<()> {
    let mut last_write = Instant::now();
    while !bytes.is_empty() {
        if stop.load(Ordering::Acquire) {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        match socket.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => {
                bytes = &bytes[n..];
                last_write = Instant::now();
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                if last_write.elapsed() > Duration::from_secs(30 * 60) {
                    return Err(io::ErrorKind::TimedOut.into());
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[test]
#[ignore = "holds a loopback connection paused for 20 seconds"]
fn renderer_resumes_after_long_pause() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let mut receiver = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    receiver
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let (mut sender, _) = listener.accept().unwrap();
    sender.set_nonblocking(true).unwrap();
    let worker = thread::spawn(move || {
        let block = [0x5a; 65536];
        let stop = AtomicBool::new(false);
        for _ in 0..256 {
            write_media(&mut sender, &block, &stop).unwrap();
        }
        write_media(&mut sender, b"end", &stop).unwrap();
        stop.store(true, Ordering::Release);
        assert!(write_media(&mut sender, b"cancelled", &stop).is_err());
    });
    thread::sleep(Duration::from_secs(20));
    assert!(!worker.is_finished());
    let mut received = Vec::new();
    receiver.read_to_end(&mut received).unwrap();
    worker.join().unwrap();
    assert_eq!(received.len(), 16 * 1024 * 1024 + 3);
    assert!(received[..received.len() - 3].iter().all(|b| *b == 0x5a));
    assert!(received.ends_with(b"end"));
}

fn media_request(socket: &TcpStream, path: &str) -> io::Result<(bool, Option<(u64, u64)>)> {
    // On Windows accepted sockets inherit the nonblocking listener mode.
    // Each renderer connection has its own worker with bounded blocking I/O.
    socket.set_nonblocking(false)?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(15)))?;
    let mut lines = BufReader::new(socket.take(8192)).lines();
    let request = lines.next().ok_or(io::ErrorKind::InvalidInput)??;
    let mut parts = request.split_ascii_whitespace();
    let method = parts.next().unwrap_or("");
    if !matches!(method, "HEAD" | "GET") || parts.next() != Some(path) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut requested = None;
    for line in &mut lines {
        let line = line?;
        if line.is_empty() {
            return Ok((method == "HEAD", requested));
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("range")
        {
            if requested.is_some() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            requested = Some(range(value.trim()).ok_or(io::ErrorKind::InvalidInput)?);
        }
    }
    Err(io::ErrorKind::InvalidInput.into())
}

fn serve(
    mut socket: TcpStream,
    path: &str,
    url: Option<Url>,
    stop: &AtomicBool,
    stage: &std::sync::atomic::AtomicU8,
    cache: &Cache,
) -> io::Result<()> {
    let (head, requested) = media_request(&socket, path)?;
    stage.fetch_max(2, Ordering::Relaxed);
    let (begin, end) = requested.unwrap_or((0, cache.total - 1));
    let end = end.min(cache.total - 1);
    if begin > end {
        return Ok(());
    }
    let mut headers = format!(
        "HTTP/1.0 {}\r\nContent-Type: {}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\ntransferMode.dlna.org: Streaming\r\n",
        if requested.is_some() {
            "206 Partial Content"
        } else {
            "200 OK"
        },
        cache.kind,
        end - begin + 1
    );
    if requested.is_some() {
        headers.push_str(&format!(
            "Content-Range: bytes {begin}-{end}/{}\r\n",
            cache.total
        ));
    }
    headers.push_str("contentFeatures.dlna.org: DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000\r\nConnection: close\r\n\r\n");
    socket.write_all(headers.as_bytes())?;
    stage.fetch_max(4, Ordering::Relaxed);
    if head {
        return Ok(());
    }
    socket.set_write_timeout(None)?;
    socket.set_nonblocking(true)?;
    let mut cursor = begin;
    if cursor < (cache.bytes.len() as u64) {
        let until = (end + 1).min(cache.bytes.len() as u64);
        write_media(
            &mut socket,
            &cache.bytes[cursor as usize..until as usize],
            stop,
        )?;
        stage.fetch_max(5, Ordering::Relaxed);
        cursor = until;
    }
    if cursor > end {
        return Ok(());
    }
    if let Some(read) = &cache.browser {
        while cursor <= end && !stop.load(Ordering::Acquire) {
            let last = end.min(cursor + 524287);
            let (bytes, total) = read(cursor, last)?;
            if total != cache.total || bytes.is_empty() || bytes.len() as u64 > last - cursor + 1 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            write_media(&mut socket, &bytes, stop)?;
            stage.fetch_max(5, Ordering::Relaxed);
            cursor += bytes.len() as u64;
        }
        return Ok(());
    }
    // A provider can cap each range. Continue until the TV's full request is served.
    let mut buf = vec![0; 65536];
    let mut destination = url.ok_or(io::ErrorKind::InvalidInput)?;
    let mut retries = 0;
    while cursor <= end && !stop.load(Ordering::Acquire) {
        // A redirected link can expire while the renderer is paused. Reopen
        // through the original provider only, at the exact byte still owed.
        let opened = open_video(&mut destination, Some((cursor, end)));
        let (source, kind, total) = match opened {
            Ok(response) => response,
            Err(_) if retries < 2 && cache.original.is_some() => {
                destination = cache.original.clone().unwrap();
                retries += 1;
                continue;
            }
            Err(error) => return Err(error),
        };
        if total != cache.total || (kind != cache.kind && kind != BINARY) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let before = cursor;
        while cursor <= end && !stop.load(Ordering::Acquire) {
            let size = (end - cursor + 1).min(65536) as usize;
            let n = match source.read(&mut buf[..size]) {
                Ok(n) => n,
                Err(_) if cache.original.is_some() && retries < 2 => break,
                Err(e) => return Err(e),
            };
            if n == 0 {
                break;
            }
            write_media(&mut socket, &buf[..n], stop)?;
            stage.fetch_max(5, Ordering::Relaxed);
            cursor += n as u64;
            if cursor - before >= 1024 * 1024 {
                retries = 0;
            }
        }
        if cursor <= end
            && retries < 2
            && let Some(original) = &cache.original
        {
            retries += 1;
            destination = original.clone();
        } else if before == cursor || (cursor <= end && cursor - before < 4096) {
            break;
        }
    }
    Ok(())
}

struct Cache {
    original: Option<Url>,
    kind: &'static str,
    total: u64,
    bytes: Vec<u8>,
    browser: Option<BrowserRead>,
}
fn clear_destination(url: &Url) -> io::Result<(&str, u16)> {
    let host = url.host_str().ok_or(io::ErrorKind::InvalidInput)?;
    let port = url
        .port_or_known_default()
        .ok_or(io::ErrorKind::InvalidInput)?;
    if url.scheme() != "http"
        || !matches!(port, 80 | 8880)
        || !host.contains('.')
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 8192
        || host.ends_with('.')
        || [
            ".local",
            ".internal",
            ".invalid",
            ".localhost",
            ".home.arpa",
        ]
        .iter()
        .any(|suffix| host.ends_with(suffix))
    {
        return Err(io::ErrorKind::AddrNotAvailable.into());
    }
    Ok((host, port))
}

const MAX_VIDEO: u64 = 128 * 1024 * 1024 * 1024;
const BINARY: &str = "application/octet-stream";

fn clear_mime(value: &str) -> io::Result<&'static str> {
    match value
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "video/mp4" | "video/x-m4v" | "application/mp4" => Ok("video/mp4"),
        "video/webm" => Ok("video/webm"),
        "video/x-matroska" | "video/matroska" => Ok("video/x-matroska"),
        BINARY | "binary/octet-stream" => Ok(BINARY),
        _ => Err(io::ErrorKind::Unsupported.into()),
    }
}

fn container(mime: &str, prefix: &[u8]) -> io::Result<(&'static str, &'static str)> {
    // A filename or generic MIME type alone must never turn HTML into local media.
    let detected = if prefix.get(4..8) == Some(b"ftyp") && prefix.len() >= 12 {
        ("video/mp4", "mp4")
    } else if prefix.starts_with(b"\x1a\x45\xdf\xa3") {
        // EBML DocType identifies the container independently of the link extension.
        if prefix.windows(7).any(|s| s == b"\x42\x82\x84webm") {
            ("video/webm", "webm")
        } else if prefix.windows(11).any(|s| s == b"\x42\x82\x88matroska") {
            ("video/x-matroska", "mkv")
        } else {
            return Err(io::ErrorKind::Unsupported.into());
        }
    } else {
        return Err(io::ErrorKind::Unsupported.into());
    };
    if mime != BINARY && mime != detected.0 {
        return Err(io::ErrorKind::Unsupported.into());
    }
    Ok(detected)
}

struct ClearVideo {
    source: super::Connection,
    mime: &'static str,
    total: Option<u64>,
    partial: bool,
}

impl ClearVideo {
    fn prefix(&self) -> io::Result<Vec<u8>> {
        let limit = if self.partial { 128 * 1024 } else { 4096 };
        let mut bytes = vec![0; self.total.unwrap_or(limit).min(limit) as usize];
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut filled = 0;
        while filled < bytes.len() {
            if Instant::now() >= deadline {
                return Err(io::ErrorKind::TimedOut.into());
            }
            let n = self.source.read(&mut bytes[filled..])?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        bytes.truncate(filled);
        Ok(bytes)
    }
}

fn open_clear(url: &mut Url, mut offset: Option<u64>, allow_full: bool) -> io::Result<ClearVideo> {
    let deadline = Instant::now() + Duration::from_secs(14);
    for _ in 0..5 {
        let (host, port) = clear_destination(url)?;
        let addresses = (host, port).to_socket_addrs()?.collect::<Vec<_>>();
        let ip = addresses
            .iter()
            .find(|a| a.is_ipv4())
            .ok_or(io::ErrorKind::NetworkUnreachable)?
            .ip();
        if addresses.iter().any(|a| !public_address(a.ip())) {
            return Err(io::ErrorKind::NetworkUnreachable.into());
        }
        let budget = deadline
            .checked_duration_since(Instant::now())
            .ok_or(io::ErrorKind::TimedOut)?;
        let source = super::open_target(
            &ip.to_string(),
            &url[url::Position::BeforePath..url::Position::AfterQuery],
            "*/*",
            port,
            false,
            offset.map(|start| (start, u64::MAX)),
            Some(budget),
            Some(&url[url::Position::BeforeHost..url::Position::AfterPort]),
            None,
        )?;
        let code = source.status()?;
        match code {
            301 | 302 | 303 | 307 | 308 => {
                *url = url.join(&source.location()?).map_err(io::Error::other)?;
                url.set_fragment(None);
            }
            // Some origins reject the initial Range probe with 406 instead of 416.
            // Retry once without Range only for sequential desktop playback.
            400 | 406 | 416 if allow_full && offset == Some(0) => offset = None,
            200 | 206 => return clear_response(source, code, offset, allow_full),
            code => return Err(io::Error::other(format!("HTTP {code}"))),
        }
    }
    Err(io::ErrorKind::InvalidData.into())
}

fn clear_response(
    source: super::Connection,
    code: u32,
    offset: Option<u64>,
    allow_full: bool,
) -> io::Result<ClearVideo> {
    let mime = clear_mime(&source.header(WINHTTP_QUERY_CONTENT_TYPE)?)?;
    let total = match code {
        206 => {
            let start = offset.ok_or(io::ErrorKind::InvalidData)?;
            Some(range_total(
                &source.header(WINHTTP_QUERY_CONTENT_RANGE)?,
                start,
            )?)
        }
        // A complete response is never valid once a seekable route was promised.
        200 if allow_full && offset.unwrap_or_default() == 0 => {
            match source.header(WINHTTP_QUERY_CONTENT_LENGTH) {
                Ok(length) => Some(
                    length
                        .trim()
                        .parse::<u64>()
                        .map_err(|_| io::ErrorKind::InvalidData)?,
                ),
                Err(e)
                    if e.raw_os_error() == Some(super::ERROR_WINHTTP_HEADER_NOT_FOUND as i32) =>
                {
                    None
                }
                Err(e) => return Err(e),
            }
        }
        _ => return Err(io::ErrorKind::InvalidData.into()),
    };
    if total.is_some_and(|size| size == 0 || size > MAX_VIDEO) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(ClearVideo {
        source,
        mime,
        total,
        partial: code == 206,
    })
}

// A 200 response belongs to a single sequential GET, never the seek cache or TV.
// Hand the first local socket to the WinHTTP owner so even a single-use link
// works. Data moves directly under socket backpressure with no full-file copy.
pub struct Forward {
    first: std::sync::mpsc::Receiver<TcpStream>,
    video: ClearVideo,
    prefix: Vec<u8>,
    stop: Arc<AtomicBool>,
}

impl Forward {
    pub fn run(self) {
        if let Ok(socket) = self.first.recv_timeout(Duration::from_secs(30)) {
            drop(self.first);
            let _ = self.video.send(socket, &self.prefix, &self.stop);
        }
    }
}

impl ClearVideo {
    fn send(self, mut socket: TcpStream, prefix: &[u8], stop: &AtomicBool) -> io::Result<()> {
        socket.set_write_timeout(None)?;
        socket.set_nonblocking(true)?;
        write_media(&mut socket, prefix, stop)?;
        let mut left = self.total.unwrap_or(MAX_VIDEO) - prefix.len() as u64;
        let mut buffer = vec![0; 65536];
        while left > 0 && !stop.load(Ordering::Acquire) {
            let n = self.source.read(&mut buffer[..left.min(65536) as usize])?;
            if n == 0 {
                if self.total.is_some() {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                break;
            }
            write_media(&mut socket, &buffer[..n], stop)?;
            left -= n as u64;
        }
        Ok(())
    }
}

fn forward_headers(kind: &str, total: Option<u64>) -> String {
    let length = total
        .map(|n| format!("Content-Length: {n}\r\n"))
        .unwrap_or_default();
    format!(
        "HTTP/1.0 200 OK\r\nContent-Type: {kind}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nAccept-Ranges: none\r\n{length}Connection: close\r\n\r\n"
    )
}

fn forward_route(
    token: &str,
    original: Url,
    video: ClearVideo,
    prefix: Vec<u8>,
    kind: &'static str,
    ext: &str,
) -> io::Result<((Relay, String), Option<Forward>)> {
    let (tx, first) = std::sync::mpsc::sync_channel(1);
    let pending = std::sync::Mutex::new(Some(tx));
    let total = video.total;
    let headers = forward_headers(kind, total);
    let route = listen(
        Ipv4Addr::LOCALHOST,
        token,
        ext,
        move |mut socket, path, stop, _| {
            let (head, requested) = media_request(&socket, path)?;
            if requested.is_some_and(|(start, _)| start > 0) {
                return socket.write_all(b"HTTP/1.0 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
            socket.write_all(headers.as_bytes())?;
            if head || stop.load(Ordering::Acquire) {
                return Ok(());
            }
            let sender = pending
                .lock()
                .map_err(|_| io::ErrorKind::BrokenPipe)?
                .take();
            if let Some(sender) = sender {
                match sender.send(socket) {
                    Ok(()) => return Ok(()),
                    Err(e) => socket = e.0,
                }
            }
            // A replay starts at zero with a fresh, independently validated request.
            let next = open_clear(&mut original.clone(), None, true)?;
            let bytes = next.prefix()?;
            if next.total != total || container(next.mime, &bytes)?.0 != kind {
                return Err(io::ErrorKind::InvalidData.into());
            }
            next.send(socket, &bytes, stop)
        },
    )?;
    let stop = route.0.0.clone();
    Ok((
        route,
        Some(Forward {
            first,
            video,
            prefix,
            stop,
        }),
    ))
}

#[test]
fn isolated_container_needs_video_bytes_and_matching_mime() {
    let webm = b"\x1a\x45\xdf\xa3\x87\x42\x82\x84webm";
    let mkv = b"\x1a\x45\xdf\xa3\x8b\x42\x82\x88matroska";
    assert_eq!(container(BINARY, webm).unwrap(), ("video/webm", "webm"));
    assert_eq!(container("video/x-matroska", mkv).unwrap().1, "mkv");
    assert_eq!(
        container(clear_mime("Video/MP4; x=y").unwrap(), b"\0\0\0\x18ftypisom")
            .unwrap()
            .1,
        "mp4"
    );
    assert!(container("video/mp4", webm).is_err());
    assert!(container(BINARY, b"\x1a\x45\xdf\xa3").is_err());
    assert!(container(BINARY, b"<!doctype html>").is_err());
    assert!(clear_mime("text/html").is_err());
}

#[test]
fn progressive_loopback_preserves_prefix_and_never_promises_seeks() {
    // Test WinHTTP directly against a fixture. The public-origin filter stays in
    // place for all real opens, including redirects and replays.
    let origin = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = origin.local_addr().unwrap().port();
    let mut body = b"\0\0\0\x18ftypisom".to_vec();
    body.extend((0..90_000).map(|i| (i % 251) as u8));
    let sent = body.clone();
    let provider = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        let (head, requested) = media_request(&stream, "/clip").unwrap();
        assert!(!head && requested == Some((0, i64::MAX as u64)));
        stream
            .write_all(b"HTTP/1.0 200 OK\r\nContent-Type: video/mp4\r\nConnection: close\r\n\r\n")
            .unwrap();
        stream.write_all(&sent).unwrap();
    });
    let source = super::open_target(
        "127.0.0.1",
        "/clip",
        "*/*",
        port,
        false,
        Some((0, u64::MAX)),
        None,
        None,
        None,
    )
    .unwrap();
    let status = source.status().unwrap();
    let video = clear_response(source, status, Some(0), true).unwrap();
    assert!(!video.partial && video.total.is_none());
    let prefix = video.prefix().unwrap();
    let (kind, ext) = container(video.mime, &prefix).unwrap();
    let ((relay, address), forward) = forward_route(
        &"a".repeat(48),
        Url::parse("http://unused.invalid/").unwrap(),
        video,
        prefix,
        kind,
        ext,
    )
    .unwrap();
    assert!(relay.2.is_none());
    let receiver = thread::spawn(move || {
        let url = Url::parse(&address).unwrap();
        let request = |method: &str, start: u64| {
            let mut socket =
                TcpStream::connect((Ipv4Addr::LOCALHOST, url.port().unwrap())).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            write!(
                socket,
                "{method} {} HTTP/1.0\r\nRange: bytes={start}-\r\n\r\n",
                url.path()
            )
            .unwrap();
            let mut result = Vec::new();
            socket.read_to_end(&mut result).unwrap();
            result
        };
        assert_eq!(request("HEAD", 0), forward_headers(kind, None).as_bytes());
        assert!(request("GET", 20).starts_with(b"HTTP/1.0 416 "));
        let received = request("GET", 0);
        assert_eq!(
            received
                .strip_prefix(forward_headers(kind, None).as_bytes())
                .unwrap(),
            body
        );
    });
    forward.unwrap().run();
    provider.join().unwrap();
    receiver.join().unwrap();
    assert!(forward_headers(kind, Some(1234)).contains("\r\nContent-Length: 1234\r\n"));
}

#[test]
fn isolated_mp4_restricts_each_destination() {
    for s in [
        "https://cdn.example/a",
        "http://user@cdn.example/a",
        "http://cdn.example:8080/a",
        "http://a.local/a",
        "http://localhost/a",
    ] {
        assert!(clear_destination(&Url::parse(s).unwrap()).is_err());
    }
    assert!(clear_destination(&Url::parse("http://cdn.example:8880/a").unwrap()).is_ok());
}

/// Download a progressive HTTPS media resource through the same validated
/// WinHTTP path used by the TV relay. Redirects stay within the original origin,
/// every range is bounded, and no FFmpeg network protocol is enabled.
pub fn download_for_conversion(
    mut url: Url,
    output: &mut impl Write,
    limit: u64,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> io::Result<u64> {
    const BLOCK: u64 = 4 * 1024 * 1024;
    if url.scheme() != "https" || limit == 0 || url.as_str().len() > 8192
        || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let original_origin = url.origin();
    let deadline = Instant::now() + Duration::from_secs(30 * 60);
    let mut offset = 0u64;
    let mut total = None;
    let mut kind = None;
    while total.is_none_or(|size| offset < size) {
        if Instant::now() >= deadline { return Err(io::ErrorKind::TimedOut.into()); }
        if cancel.load(Ordering::Acquire) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let requested_end = offset.saturating_add(BLOCK - 1);
        let (source, detected, size) = open_video_with_origin(&mut url, &original_origin, Some((offset, requested_end)), false)?;
        if size == 0 || size > limit || total.is_some_and(|known| known != size)
            || kind.is_some_and(|known| known != detected) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        total = Some(size);
        kind = Some(detected);
        let status = source.status()?;
        let expected_end = if status == 200 {
            if offset != 0 { return Err(io::ErrorKind::InvalidData.into()); }
            size - 1
        } else if status == 206 {
            let header = source.header(WINHTTP_QUERY_CONTENT_RANGE)?;
            let (span, whole) = header.trim().split_once('/').ok_or(io::ErrorKind::InvalidData)?;
            if whole.trim().parse::<u64>().ok() != Some(size) { return Err(io::ErrorKind::InvalidData.into()); }
            let (unit, bounds) = span.trim().split_once(' ').ok_or(io::ErrorKind::InvalidData)?;
            let (start, end) = bounds.trim().split_once('-').ok_or(io::ErrorKind::InvalidData)?;
            let start = start.parse::<u64>().map_err(|_| io::ErrorKind::InvalidData)?;
            let end = end.parse::<u64>().map_err(|_| io::ErrorKind::InvalidData)?;
            if !unit.eq_ignore_ascii_case("bytes") || start != offset || end < start || end >= size {
                return Err(io::ErrorKind::InvalidData.into());
            }
            end.min(requested_end)
        } else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        let mut left = expected_end - offset + 1;
        let mut buffer = vec![0u8; 64 * 1024];
        while left > 0 {
            if Instant::now() >= deadline { return Err(io::ErrorKind::TimedOut.into()); }
            if cancel.load(Ordering::Acquire) {
                return Err(io::ErrorKind::Interrupted.into());
            }
            let chunk_size = left.min(buffer.len() as u64) as usize;
            let count = source.read(&mut buffer[..chunk_size])?;
            if count == 0 { return Err(io::ErrorKind::UnexpectedEof.into()); }
            output.write_all(&buffer[..count])?;
            offset += count as u64;
            left -= count as u64;
        }
        progress(offset, size);
    }
    Ok(total.unwrap_or_default())
}

fn open_video(
    url: &mut Url,
    requested: Option<(u64, u64)>,
) -> io::Result<(super::Connection, &'static str, u64)> {
    let original = url.origin();
    open_video_with_origin(url, &original, requested, true)
}

fn open_video_with_origin(
    url: &mut Url,
    original: &url::Origin,
    requested: Option<(u64, u64)>,
    allow_cdn_redirect: bool,
) -> io::Result<(super::Connection, &'static str, u64)> {
    if url.scheme() == "http" {
        let video = open_clear(url, Some(requested.unwrap_or_default().0), false)?;
        return Ok((
            video.source,
            video.mime,
            video.total.ok_or(io::ErrorKind::InvalidData)?,
        ));
    }
    let mut open_ended = false;
    for _ in 0..7 {
        if !allow_cdn_redirect && url.origin() != *original {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        let (host, port) = media_destination(url, original)?;
        let addresses = (host, port).to_socket_addrs()?.collect::<Vec<_>>();
        if addresses.is_empty() || addresses.iter().any(|a| !public_address(a.ip())) {
            return Err(io::ErrorKind::NetworkUnreachable.into());
        }
        let source = open_with_range(
            host,
            &url[url::Position::BeforePath..url::Position::AfterQuery],
            "*/*",
            port,
            true,
            requested.map(|(start, end)| (start, if open_ended { u64::MAX } else { end })),
            None,
        )?;
        let code = source.status()?;

        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            let next = secure_location(url, &source.location()?)?;
            if !allow_cdn_redirect && next.origin() != *original {
                return Err(io::ErrorKind::ConnectionAborted.into());
            }
            *url = next;
            continue;
        }
        // Some video origins only support the open-ended range used by HTML video.
        if !open_ended && requested.is_some() && matches!(code, 400 | 416) {
            open_ended = true;
            continue;
        }
        if matches!(code, 401 | 403 | 410) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !matches!(code, 200 | 206) {
            return Err(io::Error::other(format!("HTTP {code}")));
        }
        let mime = source
            .header(WINHTTP_QUERY_CONTENT_TYPE)?
            .to_ascii_lowercase();
        let kind = match mime.split(';').next().unwrap_or("").trim() {
            "video/mp4" | "application/octet-stream" | "binary/octet-stream" => "video/mp4",
            "video/x-matroska" => "video/x-matroska",
            "video/webm" => "video/webm",
            _ => return Err(io::ErrorKind::Unsupported.into()),
        };
        let total = if code == 206 {
            let bounds = source
                .header(WINHTTP_QUERY_CONTENT_RANGE)
                .and_then(|value| range_total(&value, requested.unwrap_or_default().0));
            if bounds.is_err() && !open_ended {
                open_ended = true;
                continue;
            }
            bounds?
        } else {
            if requested.is_some_and(|(begin, _)| begin > 0) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            source
                .header(WINHTTP_QUERY_CONTENT_LENGTH)?
                .parse::<u64>()
                .map_err(io::Error::other)?
        };
        if total == 0 || total > i64::MAX as u64 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        return Ok((source, kind, total));
    }
    Err(io::ErrorKind::InvalidData.into())
}

#[test]
fn remote_conversion_rejects_cleartext_before_network_access() {
    let mut output = Vec::new();
    let result = download_for_conversion(
        Url::parse("http://cdn.example/video.mp4").unwrap(),
        &mut output,
        1024,
        &AtomicBool::new(false),
        |_, _| {},
    );
    assert_eq!(result.unwrap_err().kind(), io::ErrorKind::InvalidInput);
    assert!(output.is_empty());
}

#[test]
fn single_media_ranges_only() {
    assert_eq!(range("bytes=34-"), Some((34, i64::MAX as u64)));
    assert_eq!(range("bytes=20-30"), Some((20, 30)));
    assert_eq!(range("bytes=80-3"), None);
    assert_eq!(range("bytes=0-8,20-30"), None);
}

// A chunked HTTP 206 response may omit Content-Length.
fn range_total(header: &str, expected: u64) -> io::Result<u64> {
    let invalid = io::ErrorKind::InvalidData;
    let (span, total) = header.trim().split_once('/').ok_or(invalid)?;
    let total = total.trim().parse::<u64>().map_err(|_| invalid)?;
    let (unit, bounds) = span.trim().split_once(' ').ok_or(invalid)?;
    let (start, end) = bounds.trim().split_once('-').ok_or(invalid)?;
    if !unit.eq_ignore_ascii_case("bytes")
        || start.parse::<u64>().ok() != Some(expected)
        || !end.parse::<u64>().is_ok_and(|n| n >= expected && n < total)
    {
        return Err(invalid.into());
    }
    Ok(total)
}
#[test]
fn partial_response_needs_consistent_bounds_not_content_length() {
    assert_eq!(range_total("bytes 0-1023/12000000", 0).unwrap(), 12000000);
    assert!(range_total("bytes 0-1023/12000000", 10).is_err());
    assert!(range_total("bytes 0-1023/1023", 0).is_err());
}

fn media_destination<'a>(url: &'a Url, original: &url::Origin) -> io::Result<(&'a str, u16)> {
    let host = url.host_str().ok_or(io::ErrorKind::InvalidInput)?;
    let port = url
        .port_or_known_default()
        .ok_or(io::ErrorKind::InvalidInput)?;
    // Permit the alternate HTTPS listener on media CDNs. Other ports remain origin-bound.
    if url.scheme() != "https" {
        return Err(io::ErrorKind::ConnectionAborted.into());
    }
    if (!matches!(port, 443 | 8443) && (port < 1024 || &url.origin() != original))
        || !url.username().is_empty()
        || url.password().is_some()
        || !host.contains('.')
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".invalid")
    {
        return Err(io::ErrorKind::AddrNotAvailable.into());
    }
    Ok((host, port))
}

fn public_address(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || matches!(
                    (a, b, c),
                    (100, 64..=127, _) | (198, 18..=19, _) | (192, 0, 0) | (192, 88, 99)
                ))
        }
        std::net::IpAddr::V6(v) => {
            (v.segments()[0] & 0xe000) == 0x2000
                && v.segments()[0] != 0x2002
                && !matches!((v.segments()[0], v.segments()[1]), (0x2001, 0 | 0xdb8))
        }
    }
}

#[test]
fn cast_accepts_original_tls_port_but_not_private_networks_or_port_changes() {
    let original = Url::parse("https://media.example:8443/movie").unwrap();
    assert_eq!(
        media_destination(&original, &original.origin()).unwrap().1,
        8443
    );
    let cdn = Url::parse("https://cdn.example:8443/episode.mp4").unwrap();
    assert_eq!(media_destination(&cdn, &original.origin()).unwrap().1, 8443);
    for other in [
        "http://media.example/movie",
        "https://other.example:9443/movie",
        "https://media.example:8888/movie",
    ] {
        assert!(media_destination(&Url::parse(other).unwrap(), &original.origin()).is_err());
    }
    for ip in [
        "127.0.0.1",
        "192.168.10.3",
        "169.254.169.254",
        "100.64.1.1",
        "::1",
        "fc00::1",
        "::ffff:127.0.0.1",
    ] {
        assert!(!public_address(ip.parse().unwrap()));
    }
    assert_eq!(range_total("Bytes  0-499 / 500", 0).unwrap(), 500);
}

// Upgrade the redirect before making any request. The normal host, port, DNS and
// TLS checks still run for each hop. Never retry a failed TLS handshake over HTTP.
pub(crate) fn secure_location(current: &Url, location: &str) -> io::Result<Url> {
    let mut next = current.join(location).map_err(io::Error::other)?;
    next.set_fragment(None);
    if next.scheme() == "http" {
        next.set_scheme("https")
            .map_err(|_| io::ErrorKind::ConnectionAborted)?;
    }
    if next.scheme() != "https"
        || next == *current
        || !next.username().is_empty()
        || next.password().is_some()
    {
        return Err(io::ErrorKind::ConnectionAborted.into());
    }
    Ok(next)
}

#[test]
fn upgrade_media_redirect_before_request() {
    let url = Url::parse("https://media.example/start?private=original").unwrap();
    let next = secure_location(&url, "http://cdn.example:80/v.mp4?sig=a%2Bb#ignore").unwrap();
    assert_eq!(next.as_str(), "https://cdn.example/v.mp4?sig=a%2Bb");
    assert_eq!(
        secure_location(&url, "/movie").unwrap().as_str(),
        "https://media.example/movie"
    );
    for bad in [
        "http://media.example/start?private=original",
        "ftp://cdn.example/movie",
        "http://user:pass@cdn.example/movie",
    ] {
        assert!(secure_location(&url, bad).is_err());
    }
}
