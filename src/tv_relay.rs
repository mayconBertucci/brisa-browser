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

pub struct Relay(Arc<AtomicBool>, pub Arc<std::sync::atomic::AtomicU8>);
impl Drop for Relay {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub fn start(ip: Ipv4Addr, token: &str, url: Url) -> io::Result<(Relay, String)> {
    if !ip.is_private() || token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // Buffer the beginning before asking a renderer to play. Some TVs issue several
    // probes in quick succession and time out while the origin negotiates TLS.
    let (response, kind, total) = open_video(url.clone(), Some((0, 2 * 1024 * 1024 - 1)))?;
    let mut bytes = vec![0; total.min(2 * 1024 * 1024) as usize];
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
    let cache = Arc::new(Cache { kind, total, bytes });
    let route = UdpSocket::bind("0.0.0.0:0")?;
    route.connect((ip, 1900))?;
    let local = route.local_addr()?.ip();
    let listener = TcpListener::bind((local, 0))?;
    listener.set_nonblocking(true)?;
    let path = format!("/{token}.mp4");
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
                        let (path, url, stop) = (path.clone(), url.clone(), stop.clone());
                        let stage = stage.clone();
                        let cache = cache.clone();
                        stage.fetch_max(1, Ordering::Relaxed);
                        let _ = thread::Builder::new().spawn(move || {
                            let _ = serve(socket, &path, url, &stop, &stage, &cache);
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
    Ok((Relay(stopped, progress), address))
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

fn serve(
    mut socket: TcpStream,
    path: &str,
    url: Url,
    stop: &AtomicBool,
    stage: &std::sync::atomic::AtomicU8,
    cache: &Cache,
) -> io::Result<()> {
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
        "HTTP/1.0 {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\ntransferMode.dlna.org: Streaming\r\n",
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
    headers.push_str("\r\n");
    socket.write_all(headers.as_bytes())?;
    stage.fetch_max(4, Ordering::Relaxed);
    if method == "HEAD" {
        return Ok(());
    }
    let mut cursor = begin;
    if cursor < (cache.bytes.len() as u64) {
        let until = (end + 1).min(cache.bytes.len() as u64);
        socket.write_all(&cache.bytes[cursor as usize..until as usize])?;
        stage.fetch_max(5, Ordering::Relaxed);
        cursor = until;
    }
    if cursor > end {
        return Ok(());
    }
    let (source, _, _) = open_video(url, Some((cursor, end)))?;
    let mut buf = vec![0; 65536];
    while cursor <= end && !stop.load(Ordering::Acquire) {
        let size = (end - cursor + 1).min(65536) as usize;
        let n = source.read(&mut buf[..size])?;
        if n == 0 {
            break;
        }
        socket.write_all(&buf[..n])?;
        stage.fetch_max(5, Ordering::Relaxed);
        cursor += n as u64;
    }
    Ok(())
}

struct Cache {
    kind: &'static str,
    total: u64,
    bytes: Vec<u8>,
}
fn open_video(
    mut url: Url,
    requested: Option<(u64, u64)>,
) -> io::Result<(super::Connection, &'static str, u64)> {
    for _ in 0..5 {
        let host = url.domain().ok_or(io::ErrorKind::InvalidInput)?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !host.contains('.')
            || (host, 443).to_socket_addrs()?.any(|a| match a.ip() {
                std::net::IpAddr::V4(ip) => {
                    ip.is_loopback()
                        || ip.is_private()
                        || ip.is_link_local()
                        || ip.is_unspecified()
                        || ip.is_multicast()
                        || ip.octets()[0] == 0
                }
                std::net::IpAddr::V6(ip) => {
                    ip.is_loopback()
                        || ip.is_unique_local()
                        || ip.is_unicast_link_local()
                        || ip.to_ipv4().is_some()
                        || ip.is_unspecified()
                        || ip.is_multicast()
                }
            })
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let source = open_with_range(
            host,
            &url[url::Position::BeforePath..url::Position::AfterQuery],
            "*/*",
            443,
            true,
            requested,
            None,
        )?;
        let code = source.status()?;

        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            url = url.join(&source.location()?).map_err(io::Error::other)?;
            continue;
        }
        if !matches!(code, 200 | 206) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mime = source
            .header(WINHTTP_QUERY_CONTENT_TYPE)?
            .to_ascii_lowercase();
        let kind = match mime.split(';').next().unwrap_or("").trim() {
            "video/mp4" | "application/octet-stream" | "binary/octet-stream" => "video/mp4",
            "video/x-matroska" => "video/x-matroska",
            "video/webm" => "video/webm",
            _ => return Err(io::ErrorKind::InvalidData.into()),
        };
        let size = source
            .header(WINHTTP_QUERY_CONTENT_LENGTH)?
            .parse::<u64>()
            .map_err(io::Error::other)?;
        if let Some((begin, _)) = requested
            && begin > 0
            && code != 206
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let total = if code == 206 {
            let content = source.header(WINHTTP_QUERY_CONTENT_RANGE)?;
            let (span, total) = content.split_once('/').ok_or(io::ErrorKind::InvalidData)?;
            if !span.starts_with(&format!("bytes {}-", requested.unwrap_or_default().0)) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            total.parse::<u64>().map_err(io::Error::other)?
        } else {
            size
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
