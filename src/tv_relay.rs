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
pub struct Prepared(Url, Arc<Cache>);
impl Prepared {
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
    start_for(ip, token, url, browser, false, mp4_only)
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
    start_for(ip, token, url, None, false, mp4_only)
}

pub fn desktop(token: &str, url: Url) -> io::Result<(Relay, String)> {
    if url.scheme() != "http" {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    start_for(Ipv4Addr::LOCALHOST, token, url, None, true, true)
}

fn start_for(
    ip: Ipv4Addr,
    token: &str,
    mut url: Url,
    browser: Option<BrowserRead>,
    desktop: bool,
    mp4_only: bool,
) -> io::Result<(Relay, String)> {
    if !(ip.is_private() || (desktop && ip == Ipv4Addr::LOCALHOST))
        || token.len() != 48
        || !token.bytes().all(|c| c.is_ascii_hexdigit())
    {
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
        let (response, kind, total) = open_video(&mut destination, Some((0, initial - 1)))?;
        if isolated {
            url = destination;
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
    let prepared = desktop.then(|| Prepared(url.clone(), cache.clone()));
    let (mut relay, address) = listen(ip, token, "mp4", move |socket, path, stop, stage| {
        serve(socket, path, url.clone(), stop, stage, &cache)
    })?;
    relay.2 = prepared;
    Ok((relay, address))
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

fn serve(
    mut socket: TcpStream,
    path: &str,
    url: Url,
    stop: &AtomicBool,
    stage: &std::sync::atomic::AtomicU8,
    cache: &Cache,
) -> io::Result<()> {
    // On Windows accepted sockets inherit the nonblocking listener mode.
    // Each renderer connection has its own worker with bounded blocking I/O.
    socket.set_nonblocking(false)?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(15)))?;
    let mut lines = BufReader::new((&socket).take(8192)).lines();
    let request = lines.next().ok_or(io::ErrorKind::InvalidInput)??;
    let mut parts = request.split_ascii_whitespace();
    let method = parts.next().unwrap_or("");
    if !matches!(method, "HEAD" | "GET") || parts.next() != Some(path) {
        return Ok(());
    }
    let mut requested = None;
    for line in &mut lines {
        let line = line?;
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("range")
        {
            requested = Some(range(value.trim()).ok_or(io::ErrorKind::InvalidInput)?);
        }
    }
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
    if method == "HEAD" {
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
    let mut destination = url;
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
        if total != cache.total || kind != cache.kind {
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

fn open_clear_mp4(
    url: &mut Url,
    offset: u64,
) -> io::Result<(super::Connection, &'static str, u64)> {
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
            Some((offset, u64::MAX)),
            Some(budget),
            Some(&url[url::Position::BeforeHost..url::Position::AfterPort]),
        )?;
        match source.status()? {
            301 | 302 | 303 | 307 | 308 => {
                *url = url.join(&source.location()?).map_err(io::Error::other)?;
                url.set_fragment(None);
            }
            206 => {
                let mime = source.header(WINHTTP_QUERY_CONTENT_TYPE)?;
                if !matches!(
                    mime.split(';')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase()
                        .as_str(),
                    "video/mp4" | "application/octet-stream"
                ) {
                    return Err(io::ErrorKind::Unsupported.into());
                }
                let total = range_total(&source.header(WINHTTP_QUERY_CONTENT_RANGE)?, offset)?;
                if total > 128 * 1024 * 1024 * 1024u64 {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                return Ok((source, "video/mp4", total));
            }
            code => return Err(io::Error::other(format!("HTTP {code}"))),
        }
    }
    Err(io::ErrorKind::InvalidData.into())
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

fn open_video(
    url: &mut Url,
    requested: Option<(u64, u64)>,
) -> io::Result<(super::Connection, &'static str, u64)> {
    if url.scheme() == "http" {
        return open_clear_mp4(url, requested.unwrap_or_default().0);
    }
    let original = url.origin();
    let mut open_ended = false;
    for _ in 0..7 {
        let (host, port) = media_destination(url, &original)?;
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
            *url = secure_location(url, &source.location()?)?;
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
