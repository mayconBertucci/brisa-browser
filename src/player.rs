use std::{env, io, path::PathBuf, process::Command};

use windows_webview::WebResourceResponse;

use crate::protection;

pub const URL: &str = "https://brisa.invalid/player";
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https: http:; media-src https: http: blob: http://127.0.0.1:*; img-src 'self' https: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

pub fn party_page(uri: &str) -> Option<url::Url> {
    let target = protection::web_url(uri)?;
    if target.scheme() != "https"
        || protection::is_local_network(&target)
        || target.host_str()?.trim_end_matches('.') == "brisa.invalid"
        || target.path() != "/brisa-play/"
        || target.query().is_some()
        || target.fragment().is_some_and(|fragment| {
            !fragment.strip_prefix("pair=").is_some_and(|code| {
                code.len() == 32 && code.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        })
        || !target.username().is_empty()
        || target.password().is_some()
    {
        return None;
    }
    Some(target)
}

pub fn party_login(code: &str) -> Option<url::Url> {
    if code.len() != 32 || !code.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let mut target = url::Url::parse("https://brisa-play.onrender.com/brisa-play/").ok()?;
    target.set_fragment(Some(&format!("pair={code}")));
    Some(target)
}

pub fn open_login_popup(target: &url::Url) -> io::Result<()> {
    let roots = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .collect::<Vec<_>>();
    for (browser, app_mode) in [
        ("Google/Chrome/Application/chrome.exe", true),
        ("Microsoft/Edge/Application/msedge.exe", true),
        ("BraveSoftware/Brave-Browser/Application/brave.exe", true),
        ("Mozilla Firefox/firefox.exe", false),
    ] {
        for root in &roots {
            let path = root.join(browser);
            if !path.is_file() {
                continue;
            }
            let mut command = Command::new(path);
            if app_mode {
                command
                    .arg("--window-size=540,750")
                    .arg(format!("--app={target}"));
            } else {
                command.arg("-new-window").arg(target.as_str());
            }
            if command.spawn().is_ok() {
                return Ok(());
            }
        }
    }
    Err(io::Error::other(
        "O Brisa não conseguiu abrir uma janela separada de login.",
    ))
}

pub fn response(uri: &str, method: &str) -> Option<WebResourceResponse> {
    let denied = || WebResourceResponse::new(Vec::new()).status(403, "Blocked by Brisa");
    let url = match protection::web_url(uri) {
        Some(url) => url,
        _ => return Some(denied()),
    };
    let host = url.host_str()?.trim_end_matches('.');
    if host != "brisa.invalid" {
        let allowed_http_media_request =
            url.scheme() == "http" && matches!(method, "GET" | "HEAD");
        return ((url.scheme() != "https" && !allowed_http_media_request)
            || protection::is_local_network(&url)
            || host.ends_with(".internal")
            || !url.username().is_empty()
            || url.password().is_some()
            || (!matches!(method, "GET" | "HEAD")
                && !(url.scheme() == "https"
                    && matches!(method, "POST" | "OPTIONS")
                    && url.path().starts_with("/api/desktop/")
                    && url.query().is_none())))
        .then(denied);
    }

    if method != "GET" {
        return Some(denied());
    }
    let (body, mime): (&[u8], &str) = match uri {
        URL => (include_bytes!("player.html"), "text/html; charset=utf-8"),
        "https://brisa.invalid/player-bootstrap.js" => (
            include_bytes!("player-bootstrap.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/pwa.js" => (
            include_bytes!("pwa.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/manifest.webmanifest" => (
            include_bytes!("manifest.webmanifest"),
            "application/manifest+json",
        ),
        "https://brisa.invalid/play-icon.svg" => (
            include_bytes!("play-icon.svg"),
            "image/svg+xml",
        ),
        "https://brisa.invalid/play-icon-192.png" => (
            include_bytes!("play-icon-192.png"),
            "image/png",
        ),
        "https://brisa.invalid/play-icon-512.png" => (
            include_bytes!("play-icon-512.png"),
            "image/png",
        ),
        "https://brisa.invalid/player-logos.js" => (
            include_bytes!("player-logos.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/player.js" => (
            include_bytes!("player.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/party.js" => {
            (include_bytes!("party.js"), "text/javascript; charset=utf-8")
        }
        "https://brisa.invalid/play-icon.png" => (include_bytes!("play-icon.png"), "image/png"),
        "https://brisa.invalid/player.css" => {
            (include_bytes!("player.css"), "text/css; charset=utf-8")
        }
        "https://brisa.invalid/center.css" => {
            (include_bytes!("center.css"), "text/css; charset=utf-8")
        }
        "https://brisa.invalid/hls.js" => (
            include_bytes!("../vendor/hls.js/hls.min.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/dash.js" => (
            include_bytes!("../vendor/dash.js/dash.mediaplayer.min.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/mpegts.js" => (
            include_bytes!("../vendor/mpegts.js/mpegts.js"),
            "text/javascript; charset=utf-8",
        ),
        _ => return Some(denied()),
    };
    Some(
        WebResourceResponse::new(body)
            .content_type(mime)
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", CSP)
            .header("Referrer-Policy", "no-referrer")
            .header(
                "Permissions-Policy",
                "microphone=(self), camera=(), geolocation=()",
            )
            .header("X-Content-Type-Options", "nosniff"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_head_diagnostics_only_for_permitted_external_destinations() {
        let media = "https://media.example.org/stream.m3u8";
        assert!(response(media, "GET").is_none());
        assert!(response(media, "HEAD").is_none());
        assert!(response(media, "POST").is_some());
        assert!(response(URL, "HEAD").is_some());
        assert!(response("http://media.example.org/stream.m3u8", "GET").is_none());
        assert!(response("http://media.example.org/stream.m3u8", "HEAD").is_none());
        assert!(response("http://media.example.org/stream.m3u8", "POST").is_some());
        assert!(response("http://127.0.0.1/stream.m3u8", "GET").is_some());
        assert!(response("https://media.local/stream.m3u8", "HEAD").is_some());
    }

    #[test]
    fn party_login_opens_only_the_official_pairing_page() {
        let code = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            party_login(code).as_ref().map(url::Url::as_str),
            Some(
                "https://brisa-play.onrender.com/brisa-play/#pair=0123456789abcdef0123456789abcdef"
            )
        );
        assert!(party_login("https://example.com/brisa-play/").is_none());
        assert!(party_login("0123456789abcdef0123456789abcde/").is_none());
    }
}
