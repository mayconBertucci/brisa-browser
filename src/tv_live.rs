//! Serve clear, same-origin HLS transport streams to a DLNA renderer.
use super::*;

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn fetch(url: &Url, limit: usize) -> io::Result<Vec<u8>> {
    let (host, port) = media_destination(url, &url.origin())?;
    let addresses = (host, port).to_socket_addrs()?.collect::<Vec<_>>();
    if port != 443 || addresses.is_empty() || addresses.iter().any(|a| !public_address(a.ip())) {
        return Err(invalid());
    }
    let source = open_with_range(
        host,
        &url[url::Position::BeforePath..url::Position::AfterQuery],
        "*/*",
        port,
        true,
        None,
        None,
    )?;
    if source.status()? != 200 {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    let mut buf = [0; 32768];
    let start = Instant::now();
    loop {
        let n = source.read(&mut buf)?;
        if n == 0 {
            return Ok(bytes);
        }
        if bytes.len() + n > limit || start.elapsed() > Duration::from_secs(8) {
            return Err(invalid());
        }
        bytes.extend_from_slice(&buf[..n]);
    }
}

fn manifest(url: &Url) -> io::Result<String> {
    let s = String::from_utf8(fetch(url, 512 * 1024)?).map_err(|_| invalid())?;
    if !s.trim_start().starts_with("#EXTM3U") {
        return Err(invalid());
    }
    Ok(s)
}

fn child(base: &Url, line: &str) -> io::Result<Url> {
    let u = base.join(line).map_err(|_| invalid())?;
    if u.origin() != base.origin()
        || u.username() != ""
        || u.password().is_some()
        || line.len() > 8192
    {
        return Err(invalid());
    }
    Ok(u)
}

fn variant(base: &Url, text: &str) -> io::Result<Option<Url>> {
    let mut best = None;
    let mut lines = text.lines().map(str::trim);
    while let Some(line) = lines.next() {
        if let Some(attrs) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let name = lines.next().ok_or_else(invalid)?;
            if attrs.contains("AUDIO=") || (attrs.contains("CODECS=") && !attrs.contains("avc1")) {
                continue;
            }
            let rate = attrs
                .split(',')
                .find_map(|s| s.trim().strip_prefix("BANDWIDTH=")?.parse::<u64>().ok())
                .unwrap_or(0);
            if best.as_ref().is_none_or(|(old, _)| rate > *old) {
                best = Some((rate, child(base, name)?));
            }
        }
    }
    Ok(best.map(|(_, url)| url))
}

fn items(base: &Url, text: &str) -> io::Result<Vec<(u64, Url)>> {
    let mut seq = None;
    let mut list = Vec::new();
    for line in text.lines().map(str::trim) {
        if let Some(n) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            seq = n.parse::<u64>().ok();
        }
        if [
            "#EXT-X-KEY:",
            "#EXT-X-MAP:",
            "#EXT-X-BYTERANGE:",
            "#EXT-X-ENDLIST",
            "#EXT-X-STREAM-INF:",
        ]
        .iter()
        .any(|tag| line.starts_with(tag))
        {
            return Err(invalid());
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let n = seq.ok_or_else(invalid)?;
        if list.len() >= 1024 {
            return Err(invalid());
        }
        list.push((n, child(base, line)?));
        seq = n.checked_add(1);
    }
    if list.is_empty() {
        return Err(invalid());
    }
    Ok(list)
}

fn segment(url: &Url) -> io::Result<Vec<u8>> {
    let bytes = fetch(url, 16 * 1024 * 1024)?;
    if bytes.len() < 564 || bytes.len() % 188 != 0 || !bytes.chunks_exact(188).all(|p| p[0] == 0x47)
    {
        return Err(invalid());
    }
    Ok(bytes)
}

pub fn start(ip: Ipv4Addr, token: &str, url: Url) -> io::Result<(Relay, String)> {
    if !ip.is_private() || token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let master = manifest(&url)?;
    let (base, text) = match variant(&url, &master)? {
        Some(u) => {
            let playlist = manifest(&u)?;
            (u, playlist)
        }
        None => (url, master),
    };
    let list = items(&base, &text)?;
    let (first, uri) = &list[list.len().saturating_sub(3)];
    let first = *first;
    let bytes = segment(uri)?;
    let start = Instant::now();
    listen(ip, token, "ts", move |mut socket, path, stop, stage| {
        socket.set_nonblocking(false)?;
        socket.set_read_timeout(Some(Duration::from_secs(5)))?;
        socket.set_write_timeout(Some(Duration::from_secs(12)))?;
        let mut reader = BufReader::new((&socket).take(8192));
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let mut parts = line.split_ascii_whitespace();
        let method = parts.next().unwrap_or("");
        if !matches!(method, "HEAD" | "GET") || parts.next() != Some(path) {
            return Err(invalid());
        }
        loop {
            let mut field = String::new();
            if reader.read_line(&mut field)? == 0 {
                return Err(invalid());
            }
            if field.trim().is_empty() {
                break;
            }
        }
        stage.fetch_max(2, Ordering::Relaxed);
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: video/mpeg\r\nCache-Control: no-store\r\nAccept-Ranges: none\r\ntransferMode.dlna.org: Streaming\r\ncontentFeatures.dlna.org: DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000\r\nConnection: close\r\n\r\n")?;
        stage.fetch_max(4, Ordering::Relaxed);
        if method == "HEAD" {
            return Ok(());
        }
        let mut sent = None;
        if start.elapsed() < Duration::from_secs(12) {
            socket.write_all(&bytes)?;
            stage.fetch_max(5, Ordering::Relaxed);
            sent = Some(first);
        }
        let mut last = Instant::now();
        while !stop.load(Ordering::Acquire) && last.elapsed() < Duration::from_secs(25) {
            if let Ok(window) = manifest(&base).and_then(|s| items(&base, &s)) {
                let skip = if sent.is_none() {
                    window.len().saturating_sub(3)
                } else {
                    0
                };
                for (id, u) in window.into_iter().skip(skip) {
                    if sent.is_some_and(|prev| id <= prev) {
                        continue;
                    }
                    if stop.load(Ordering::Acquire) {
                        return Ok(());
                    }
                    let Ok(chunk) = segment(&u) else { break };
                    if stop.load(Ordering::Acquire) {
                        return Ok(());
                    }
                    socket.write_all(&chunk)?;
                    stage.fetch_max(5, Ordering::Relaxed);
                    sent = Some(id);
                    last = Instant::now();
                }
            }
            thread::sleep(Duration::from_millis(1300));
        }
        Ok(())
    })
}

#[test]
fn selects_highest_muxed_avc_and_validates_live_window() {
    let base = Url::parse("https://media.example/live/main.m3u8").unwrap();
    let selected = variant(
        &base,
        "#EXT-X-STREAM-INF:BANDWIDTH=200\nhigh.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=100\nlow.m3u8",
    )
    .unwrap()
    .unwrap();
    assert_eq!(selected.path(), "/live/high.m3u8");
    let list = items(&base, "#EXT-X-MEDIA-SEQUENCE:20\na.ts\nb.ts").unwrap();
    assert_eq!(list[1].0, 21);
    for bad in [
        "http://127.0.0.1/a",
        "//other.example/a.ts",
        "#EXT-X-KEY:METHOD=AES-128\na.ts",
        "#EXT-X-MAP:URI=a\nb.ts",
        "#EXT-X-ENDLIST\na.ts",
    ] {
        assert!(items(&base, &format!("#EXT-X-MEDIA-SEQUENCE:1\n{bad}")).is_err());
    }
}

#[test]
#[ignore = "Requires a user-selected HTTPS live stream"]
fn live_receiver_smoke() {
    let source = Url::parse(&std::env::var("BRISA_TEST_LIVE").unwrap()).unwrap();
    let local = UdpSocket::bind("0.0.0.0:0").unwrap();
    local.connect((source.host_str().unwrap(), 443)).unwrap();
    let std::net::IpAddr::V4(ip) = local.local_addr().unwrap().ip() else {
        panic!()
    };
    let (_relay, address) = start(ip, &"a".repeat(48), source).unwrap();
    let url = Url::parse(&address).unwrap();
    let mut socket = TcpStream::connect((ip, url.port().unwrap())).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    write!(socket, "GET {} HTTP/1.1\r\nHost: {ip}\r\n\r\n", url.path()).unwrap();
    let mut reader = BufReader::new(socket);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert!(reader.read_line(&mut headers).unwrap() > 0);
    }
    assert!(headers.contains("video/mpeg"));
    let mut chunk = [0; 188 * 100];
    let begin = Instant::now();
    let mut count = 0;
    while begin.elapsed() < Duration::from_secs(15) || count < 100 {
        reader.read_exact(&mut chunk).unwrap();
        assert!(chunk.chunks_exact(188).all(|p| p[0] == 0x47));
        count += 1;
        assert!(begin.elapsed() < Duration::from_secs(45));
    }
    println!("TS packets checked: {}", count * 100);
}
