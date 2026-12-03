use std::sync::OnceLock;

use serde::Deserialize;
use windows_webview::WebResourceResponse;

use crate::protection;

pub const URL: &str = "https://brisa.invalid/player";
const CATALOG: &str = include_str!("player-catalog.json");
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src https:; media-src https: blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

pub fn catalog_page(uri: &str) -> Option<url::Url> {
    #[derive(Deserialize)]
    struct Link {
        kind: String,
        url: String,
    }
    static PAGES: OnceLock<Vec<url::Url>> = OnceLock::new();
    let target = protection::web_url(uri)?;
    let pages = PAGES.get_or_init(|| {
        serde_json::from_str::<Vec<Link>>(CATALOG)
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| entry.kind == "site")
            .filter_map(|entry| protection::web_url(&entry.url))
            .collect()
    });
    pages.contains(&target).then_some(target)
}

pub fn party_page(uri: &str) -> Option<url::Url> {
    let target = protection::web_url(uri)?;
    if target.scheme() != "https" || protection::is_local_network(&target)
        || target.host_str()?.trim_end_matches('.') == "brisa.invalid"
        || target.path() != "/brisa-play/" || target.query().is_some() || target.fragment().is_some()
        || !target.username().is_empty() || target.password().is_some()
    {
        return None;
    }
    Some(target)
}

pub fn response(uri: &str, method: &str) -> Option<WebResourceResponse> {
    let denied = || WebResourceResponse::new(Vec::new()).status(403, "Blocked by Brisa");
    let url = match protection::web_url(uri) {
        Some(url) if method == "GET" => url,
        _ => return Some(denied()),
    };
    let host = url.host_str()?.trim_end_matches('.');
    if host != "brisa.invalid" {
        return (url.scheme() != "https"
            || protection::is_local_network(&url)
            || host.ends_with(".local")
            || host.ends_with(".internal"))
        .then(denied);
    }

    let (body, mime): (&[u8], &str) = match uri {
        URL => (include_bytes!("player.html"), "text/html; charset=utf-8"),
        "https://brisa.invalid/player.js" => (
            include_bytes!("player.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/party.js" => (
            include_bytes!("party.js"),
            "text/javascript; charset=utf-8",
        ),
        "https://brisa.invalid/player.css" => {
            (include_bytes!("player.css"), "text/css; charset=utf-8")
        }
        "https://brisa.invalid/player-catalog.json" => {
            (CATALOG.as_bytes(), "application/json; charset=utf-8")
        }
        "https://brisa.invalid/center.css" => {
            (include_bytes!("center.css"), "text/css; charset=utf-8")
        }
        "https://brisa.invalid/hls.js" => (
            include_bytes!("../vendor/hls.js/hls.min.js"),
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
            .header("X-Content-Type-Options", "nosniff"),
    )
}
