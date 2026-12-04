use std::{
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
}

#[derive(Deserialize)]
#[serde(tag = "brisaTransport", rename_all = "lowercase")]
enum Message {
    Open { id: u32, url: String },
    Close { id: u32 },
}

#[derive(Default)]
pub struct Playback {
    active: Option<(u32, Receiver<Packet>)>,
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
        }
        true
    }

    fn open(&mut self, id: u32, source: Option<Source>) {
        // Dropping the previous receiver stops its worker, including a blocked send.
        self.active = None;
        let (sender, receiver) = sync_channel(3);
        self.active = Some((id, receiver));
        let Some(source) = source else {
            let _ = sender.send(Packet::Finished(403));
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
                let status = match result {
                    Ok(code @ (401 | 403 | 404 | 410 | 415 | 429)) => code,
                    _ => 502,
                };
                let _ = sender.send(Packet::Finished(status));
            });
    }

    pub fn response(&self, uri: &str, method: &str) -> Option<WebResourceResponse> {
        let raw_id = uri.strip_prefix("https://brisa.invalid/player-transport?id=")?;
        let id = (method == "GET")
            .then(|| raw_id.parse::<u32>().ok())
            .flatten();
        let (body, code, reason) = match id {
            None => (Vec::new(), 403, "Forbidden"),
            Some(id) => match self.active.as_ref().filter(|(active, _)| *active == id) {
                None => (Vec::new(), 204, "No Content"),
                Some((_, receiver)) => match receiver.try_recv() {
                    Ok(Packet::Chunk(chunk)) => (chunk, 200, "OK"),
                    Ok(Packet::Finished(code)) => (Vec::new(), code, "Stream ended"),
                    Err(TryRecvError::Empty) => (Vec::new(), 204, "No Content"),
                    Err(TryRecvError::Disconnected) => (Vec::new(), 410, "Gone"),
                },
            },
        };
        Some(
            WebResourceResponse::new(body)
                .status(code, reason)
                .content_type("application/octet-stream")
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
