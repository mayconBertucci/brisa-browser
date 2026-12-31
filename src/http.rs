use std::{
    collections::HashMap,
    ffi::c_void,
    io,
    mem::size_of,
    net::{IpAddr, ToSocketAddrs},
    ptr::{null, null_mut},
    time::{Duration, Instant},
};

use windows_sys::{Win32::Networking::WinHttp::*, w};

#[path = "tv_relay.rs"]
pub mod tv_relay;

struct Handle(*mut c_void);

impl Handle {
    fn open(raw: *mut c_void) -> io::Result<Self> {
        if raw.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(raw))
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: This is the only owner of the non-null WinHTTP handle.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn succeeded(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn get(host: &str, path: &str, accept: &str, max_response: usize) -> io::Result<Vec<u8>> {
    match request(host, path, accept, max_response, false)? {
        Reply::Body(body) => Ok(body),
        Reply::Redirect(_) => Err(io::Error::other("Redireção HTTPS inesperada.")),
    }
}

pub fn get_release_asset(mut url: url::Url, max_response: usize) -> io::Result<Vec<u8>> {
    for _ in 0..5 {
        let host = release_host(&url).ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "Origem do instalador inválida.")
        })?;
        let mut path = url.path().to_owned();
        if let Some(query) = url.query() {
            path.push('?');
            path.push_str(query);
        }
        match request(host, &path, "application/octet-stream", max_response, true)? {
            Reply::Body(body) => return Ok(body),
            Reply::Redirect(location) => {
                url = url.join(&location).map_err(io::Error::other)?;
            }
        }
    }
    Err(io::Error::other(
        "Redireções demais ao baixar o instalador.",
    ))
}

fn release_host(url: &url::Url) -> Option<&str> {
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.host_str().filter(|host| {
        matches!(
            *host,
            "github.com" | "release-assets.githubusercontent.com" | "objects.githubusercontent.com"
        )
    })
}

enum Reply {
    Body(Vec<u8>),
    Redirect(String),
}

struct Connection {
    request: Handle,
    _connection: Handle,
    _session: Handle,
}

fn open(host: &str, path: &str, accept: &str, port: u16, secure: bool) -> io::Result<Connection> {
    open_with_range(host, path, accept, port, secure, None, None)
}

fn open_with_range(
    host: &str,
    path: &str,
    accept: &str,
    port: u16,
    secure: bool,
    range: Option<(u64, u64)>,
    budget: Option<Duration>,
) -> io::Result<Connection> {
    open_target(host, path, accept, port, secure, range, budget, None, None)
}

// HTTP video connects to a validated numeric address. Only the Host header
// carries the authority, so WinHTTP never resolves an untrusted name again.
#[allow(clippy::too_many_arguments)]
fn open_target(
    host: &str,
    path: &str,
    accept: &str,
    port: u16,
    secure: bool,
    range: Option<(u64, u64)>,
    budget: Option<Duration>,
    authority: Option<&str>,
    extra_headers: Option<&[(String, String)]>,
) -> io::Result<Connection> {
    let host = crate::chrome::wide(host);
    let path = crate::chrome::wide(path);
    let mut headers = format!("Accept: {accept}\r\n");
    if let Some((start, end)) = range {
        if end == u64::MAX {
            headers.push_str(&format!("Range: bytes={start}-\r\n"));
        } else {
            headers.push_str(&format!("Range: bytes={start}-{end}\r\n"));
        }
    }
    if let Some(authority) = authority {
        headers.push_str(&format!("Host: {authority}\r\n"));
    }
    if let Some(extra) = extra_headers {
        for (name, value) in extra {
            headers.push_str(name);
            headers.push_str(": ");
            headers.push_str(value);
            headers.push_str("\r\n");
        }
    }
    let headers = crate::chrome::wide(&headers);
    // SAFETY: All request strings are nul-terminated. Each WinHTTP handle is
    // owned for the duration of the calls that use it and closed in reverse order.
    unsafe {
        let agent = crate::chrome::wide(concat!("Brisa/", env!("CARGO_PKG_VERSION")));
        let session = Handle::open(WinHttpOpen(
            agent.as_ptr(),
            if secure {
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
            } else {
                WINHTTP_ACCESS_TYPE_NO_PROXY
            },
            null(),
            null(),
            0,
        ))?;
        let milliseconds = budget.map_or(i32::MAX, |budget| {
            i32::try_from(budget.as_millis()).unwrap_or(i32::MAX).max(1)
        });
        let receive_timeout: i32 = if secure { 4000 } else { 10_000 };
        succeeded(WinHttpSetTimeouts(
            session.0,
            3000.min(milliseconds),
            4000.min(milliseconds),
            4000.min(milliseconds),
            receive_timeout.min(milliseconds),
        ))?;
        let connection = Handle::open(WinHttpConnect(session.0, host.as_ptr(), port, 0))?;
        let request = Handle::open(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            path.as_ptr(),
            null(),
            null(),
            null(),
            if secure { WINHTTP_FLAG_SECURE } else { 0 },
        ))?;
        let disabled =
            WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
        succeeded(WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_DISABLE_FEATURE,
            (&raw const disabled).cast(),
            size_of::<u32>() as u32,
        ))?;
        succeeded(WinHttpSendRequest(
            request.0,
            headers.as_ptr(),
            u32::MAX,
            null(),
            0,
            0,
            0,
        ))?;
        succeeded(WinHttpReceiveResponse(request.0, null_mut()))?;
        Ok(Connection {
            request,
            _connection: connection,
            _session: session,
        })
    }
}

impl Connection {
    fn status(&self) -> io::Result<u32> {
        let mut status = 0u32;
        let mut length = size_of::<u32>() as u32;
        // SAFETY: The request handle is live and the numeric header has a u32 buffer.
        unsafe {
            succeeded(WinHttpQueryHeaders(
                self.request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&raw mut status).cast(),
                &mut length,
                null_mut(),
            ))?;
        }
        Ok(status)
    }

    fn location(&self) -> io::Result<String> {
        self.header(WINHTTP_QUERY_LOCATION)
    }
    fn header(&self, field: u32) -> io::Result<String> {
        let mut location = [0u16; 8193];
        let mut length = size_of::<[u16; 8193]>() as u32;
        // SAFETY: The response owns the request and location has the stated capacity.
        unsafe {
            succeeded(WinHttpQueryHeaders(
                self.request.0,
                field,
                null(),
                location.as_mut_ptr().cast(),
                &mut length,
                null_mut(),
            ))?;
        }
        let end = location
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(location.len());
        String::from_utf16(&location[..end]).map_err(io::Error::other)
    }

    fn read(&self, buffer: &mut [u8]) -> io::Result<usize> {
        let mut read = 0;
        let capacity = u32::try_from(buffer.len()).map_err(io::Error::other)?;
        // SAFETY: WinHTTP can write up to capacity bytes into this borrowed slice.
        unsafe {
            succeeded(WinHttpReadData(
                self.request.0,
                buffer.as_mut_ptr().cast(),
                capacity,
                &mut read,
            ))?;
        }
        let read = read as usize;
        if read > buffer.len() {
            return Err(io::Error::other("Tamanho de resposta inválido."));
        }
        Ok(read)
    }
}

fn request(
    host: &str,
    path: &str,
    accept: &str,
    max_response: usize,
    allow_redirect: bool,
) -> io::Result<Reply> {
    let response = open(host, path, accept, 443, true)?;
    let status = response.status()?;
    if allow_redirect && matches!(status, 301 | 302 | 303 | 307 | 308) {
        return response.location().map(Reply::Redirect);
    }
    if status != 200 {
        return Err(io::Error::other(format!(
            "Servidor respondeu HTTP {status}."
        )));
    }
    let deadline = Instant::now() + Duration::from_secs(if allow_redirect { 120 } else { 10 });
    let mut body = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Resposta HTTPS demorou demais.",
            ));
        }
        let read = response.read(&mut buffer)?;
        if read == 0 {
            return Ok(Reply::Body(body));
        }
        if read > max_response.saturating_sub(body.len()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Resposta HTTPS excede o limite.",
            ));
        }
        body.extend_from_slice(&buffer[..read]);
    }
}

pub fn read_hls_resource(
    source: &crate::player_transport::Source,
    range: Option<(u64, u64)>,
    headers: Option<&HashMap<String, String>>,
    mut send: impl FnMut(&[u8]) -> bool,
) -> Result<Option<crate::player_transport::Source>, u16> {
    const MAX_SIZE: usize = 12 * 1024 * 1024;
    const MAX_REDIRECTS: usize = 5;
    let deadline = Instant::now() + Duration::from_secs(28);
    let remaining = || deadline.checked_duration_since(Instant::now()).ok_or(504u16);
    let safe_headers = validated_hls_headers(headers)?;
    let original_origin = source.url().origin();
    let mut redirect = None;
    let mut redirects = 0;
    let response = loop {
        let current = redirect.as_ref().unwrap_or(source);
        let url = current.url();
        validate_hls_destination(url)?;
        let host = url.host_str().ok_or(520u16)?;
        let port = url.port_or_known_default().ok_or(422u16)?;
        let path = &url[url::Position::BeforePath..url::Position::AfterQuery];
        let request_headers: Vec<_> = safe_headers.iter().filter(|(name, _)|
            url.origin() == original_origin || !matches!(name.to_ascii_lowercase().as_str(), "authorization" | "cookie")
        ).cloned().collect();
        let response = open_target(
            host, path, "*/*", port, url.scheme() == "https", range,
            Some(remaining()?), None, Some(&request_headers),
        ).map_err(hls_io_status)?;
        let status = response.status().map_err(hls_io_status)?;
        match status {
            206 => break response,
            200 if range.is_none() => break response,
            200 => return Err(416),
            301 | 302 | 303 | 307 | 308 if redirects < MAX_REDIRECTS => {
                let location = response.location().map_err(|_| 424u16)?;
                redirect = Some(source.hls_redirect(current, &location).ok_or(424u16)?);
                redirects += 1;
            }
            300..=399 => return Err(424),
            400..=599 => return Err(u16::try_from(status).map_err(|_| 520u16)?),
            _ => return Err(520),
        }
    };
    let mut chunk = vec![0; 128 * 1024];
    let mut received = 0usize;
    loop {
        remaining()?;
        let size = response.read(&mut chunk).map_err(hls_io_status)?;
        remaining()?;
        if size == 0 { return Ok(redirect); }
        if size > MAX_SIZE - received { return Err(413); }
        received += size;
        if !send(&chunk[..size]) { return Err(410); }
    }
}

fn validated_hls_headers(headers: Option<&HashMap<String, String>>) -> Result<Vec<(String, String)>, u16> {
    let Some(headers) = headers else { return Ok(Vec::new()); };
    if headers.len() > 24 { return Err(422); }
    let mut result = Vec::with_capacity(headers.len());
    let mut total = 0usize;
    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        let valid_name = !name.is_empty() && name.len() <= 64 && name.bytes().all(|b|
            b.is_ascii_alphanumeric() || matches!(b,
                b'!' | b'#' | b'

fn hls_io_status(error: io::Error) -> u16 {
    if error.kind() == io::ErrorKind::TimedOut
        || error
            .raw_os_error()
            .and_then(|code| u32::try_from(code).ok())
            == Some(ERROR_WINHTTP_TIMEOUT)
    {
        504
    } else {
        520
    }
}

pub fn read_live_transport(
    source: &crate::player_transport::Source,
    mut send: impl FnMut(&[u8]) -> bool,
) -> io::Result<u16> {
    let url = source.url();
    let host = url
        .host_str()
        .ok_or_else(|| io::Error::other("Endereço do sinal inválido."))?;
    let port = url.port().unwrap_or(80);
    let path = &url[url::Position::BeforePath..url::Position::AfterQuery];
    let response = open(host, path, "video/mp2t", port, false)?;
    let status = u16::try_from(response.status()?).map_err(io::Error::other)?;
    if status != 200 {
        return Ok(status);
    }
    let mut format = [0u16; 128];
    let mut length = size_of::<[u16; 128]>() as u32;
    // SAFETY: The response owns the request and the buffer has length bytes.
    unsafe {
        succeeded(WinHttpQueryHeaders(
            response.request.0,
            WINHTTP_QUERY_CONTENT_TYPE,
            null(),
            format.as_mut_ptr().cast(),
            &mut length,
            null_mut(),
        ))?;
    }
    let end = format
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(format.len());
    let content_type = String::from_utf16_lossy(&format[..end]);
    let mime = content_type.split(';').next().unwrap_or("").trim();
    if !mime.eq_ignore_ascii_case("video/mp2t") {
        return Ok(415);
    }
    let mut chunk = vec![0; 64 * 1024];
    loop {
        let read = response.read(&mut chunk)?;
        if read == 0 || !send(&chunk[..read]) {
            return Ok(410);
        }
    }
}
 | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' |
                b'.' | b'^' | b'_' | b'|' | b'~'));
        let forbidden = matches!(lower.as_str(),
            "host" | "connection" | "content-length" | "transfer-encoding" |
            "proxy-authorization" | "proxy-connection" | "upgrade" | "accept-encoding" |
            "range" | "te" | "trailer" | "keep-alive");
        if !valid_name || forbidden || value.len() > 4096 ||
            value.bytes().any(|b| (b < 0x20 && b != b'\t') || b == 0x7f) {
            return Err(422);
        }
        total = total.saturating_add(name.len()).saturating_add(value.len());
        if total > 8192 { return Err(422); }
        result.push((name.clone(), value.clone()));
    }
    Ok(result)
}

fn validate_hls_destination(url: &url::Url) -> Result<(), u16> {
    let host = url.host_str().ok_or(422u16)?;
    let port = url.port_or_known_default().ok_or(422u16)?;
    let mut resolved = false;
    for address in (host, port).to_socket_addrs().map_err(|_| 520u16)? {
        resolved = true;
        if !is_public_ip(address.ip()) { return Err(422); }
    }
    if resolved { Ok(()) } else { Err(520) }
}

pub(crate) fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(address) => {
            let [a, b, c, _] = address.octets();
            !(address.is_private() || address.is_loopback() || address.is_link_local()
                || address.is_broadcast() || address.is_documentation() || address.is_unspecified()
                || address.is_multicast() || matches!((a,b,c),
                    (0,_,_) | (100,64..=127,_) | (192,0,0) | (192,0,2) |
                    (192,88,99) | (198,18..=19,_) | (198,51,100) | (203,0,113)))
        }
        IpAddr::V6(address) => address.to_ipv4().is_none()
            && !address.is_loopback() && !address.is_unspecified() && !address.is_multicast()
            && !address.is_unique_local() && !address.is_unicast_link_local()
            && !address.is_documentation(),
    }
}

fn hls_io_status(error: io::Error) -> u16 {
    if error.kind() == io::ErrorKind::TimedOut
        || error
            .raw_os_error()
            .and_then(|code| u32::try_from(code).ok())
            == Some(ERROR_WINHTTP_TIMEOUT)
    {
        504
    } else {
        520
    }
}

pub fn read_live_transport(
    source: &crate::player_transport::Source,
    mut send: impl FnMut(&[u8]) -> bool,
) -> io::Result<u16> {
    let url = source.url();
    let host = url
        .host_str()
        .ok_or_else(|| io::Error::other("Endereço do sinal inválido."))?;
    let port = url.port().unwrap_or(80);
    let path = &url[url::Position::BeforePath..url::Position::AfterQuery];
    let response = open(host, path, "video/mp2t", port, false)?;
    let status = u16::try_from(response.status()?).map_err(io::Error::other)?;
    if status != 200 {
        return Ok(status);
    }
    let mut format = [0u16; 128];
    let mut length = size_of::<[u16; 128]>() as u32;
    // SAFETY: The response owns the request and the buffer has length bytes.
    unsafe {
        succeeded(WinHttpQueryHeaders(
            response.request.0,
            WINHTTP_QUERY_CONTENT_TYPE,
            null(),
            format.as_mut_ptr().cast(),
            &mut length,
            null_mut(),
        ))?;
    }
    let end = format
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(format.len());
    let content_type = String::from_utf16_lossy(&format[..end]);
    let mime = content_type.split(';').next().unwrap_or("").trim();
    if !mime.eq_ignore_ascii_case("video/mp2t") {
        return Ok(415);
    }
    let mut chunk = vec![0; 64 * 1024];
    loop {
        let read = response.read(&mut chunk)?;
        if read == 0 || !send(&chunk[..read]) {
            return Ok(410);
        }
    }
}
