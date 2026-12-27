use std::time::{Duration, Instant};
use url::Url;

fn destination(url: &Url) -> Option<String> {
    (url.scheme() == "https"
        && url.host_str() != Some("brisa.invalid")
        && !crate::protection::is_local_network(url)
        && url.path().len() <= 1024)
        .then(|| format!("{}{}", url.origin().ascii_serialization(), url.path()))
}

struct Grant {
    origin: String,
    destination: String,
    popup: bool,
    until: Instant,
}

const LIMIT: usize = 16;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Network,
    AdvertisingPopup,
    AutomaticPopup,
    RestrictedPopup,
    Redirect,
    Connection,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Network => "Anúncio ou rastreador",
            Self::AdvertisingPopup => "Pop-up publicitário",
            Self::AutomaticPopup => "Pop-up automático",
            Self::RestrictedPopup => "Pop-up restrito",
            Self::Redirect => "Redirecionamento filtrado",
            Self::Connection => "Conexão ou destino restrito",
        }
    }
}

pub struct Entry {
    pub kind: Kind,
    pub target: String,
    pub count: u64,
    pub permitted_target: Option<String>,
}

#[derive(Default)]
pub struct Log {
    pub entries: Vec<Entry>,
    pub unlisted: u64,
    grant: Option<Grant>,
}

impl Log {
    pub fn clear(&mut self) {
        self.entries.clear();
        self.unlisted = 0;
    }

    pub fn allow_once(&mut self, index: usize, origin: String) -> bool {
        let Some(entry) = self.entries.get(index) else {
            return false;
        };
        let Some(target) = entry.permitted_target.clone() else {
            return false;
        };
        self.grant = Some(Grant {
            origin,
            destination: target,
            popup: entry.kind != Kind::Network,
            until: Instant::now() + Duration::from_secs(60),
        });
        true
    }

    pub fn consume(&mut self, origin: &str, target: &Url, popup: bool) -> bool {
        let Some(grant) = &self.grant else {
            return false;
        };
        if Instant::now() >= grant.until {
            self.grant = None;
            return false;
        }
        if grant.origin != origin
            || grant.popup != popup
            || destination(target).as_ref() != Some(&grant.destination)
        {
            return false;
        }
        self.grant = None;
        true
    }

    pub fn leave_origin(&mut self, origin: Option<&str>) {
        if self
            .grant
            .as_ref()
            .is_some_and(|grant| Some(grant.origin.as_str()) != origin)
        {
            self.grant = None;
        }
    }

    pub fn record(&mut self, kind: Kind, target: Option<&Url>) {
        let permitted_target = match kind {
            Kind::Network
            | Kind::RestrictedPopup
            | Kind::AutomaticPopup
            | Kind::AdvertisingPopup => target.and_then(destination),
            _ => None,
        };
        let target = target.map_or_else(
            || "Sem endereço web".to_owned(),
            |url| {
                crate::profile::display_title(
                    &format!("{}{}", url.host_str().unwrap_or_default(), url.path()),
                    90,
                )
            },
        );
        if let Some(entry) = self.entries.iter_mut().find(|entry| {
            entry.kind == kind
                && entry.target == target
                && entry.permitted_target == permitted_target
        }) {
            entry.count = entry.count.saturating_add(1);
        } else if self.entries.len() < LIMIT {
            self.entries.push(Entry {
                kind,
                target,
                count: 1,
                permitted_target,
            });
        } else {
            self.unlisted = self.unlisted.saturating_add(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grant_is_one_use_and_scoped_to_owner_path_and_type() {
        let mut log = Log::default();
        let owner = "https://app.example";
        let target = Url::parse("https://login.example/auth?state=secret").unwrap();
        log.record(Kind::AutomaticPopup, Some(&target));
        assert!(log.allow_once(0, owner.into()));
        assert!(!log.consume(owner, &target, false));
        assert!(!log.consume("https://other.example", &target, true));
        assert!(!log.consume(owner, &target.join("/other").unwrap(), true));
        assert!(log.consume(owner, &target, true));
        assert!(!log.consume(owner, &target, true));
        assert!(log.allow_once(0, owner.into()));
        log.leave_origin(None);
        assert!(!log.consume(owner, &target, true));
        log.record(Kind::Connection, Some(&target));
        assert!(!log.allow_once(1, owner.into()));
    }

    #[test]
    fn counts_distinct_block_types_and_keeps_queries_off_the_display() {
        let mut log = Log::default();
        let url = Url::parse("https://ads.example/collect?secret=1#more").unwrap();
        log.record(Kind::Network, Some(&url));
        log.record(Kind::Network, Some(&url));
        log.record(Kind::AdvertisingPopup, Some(&url));
        assert_eq!(log.entries.len(), 2);
        assert_eq!(log.entries[0].count, 2);
        assert_eq!(log.entries[0].target, "ads.example/collect");
        for n in 0..LIMIT {
            let url = Url::parse(&format!("https://ads.example/{n}")).unwrap();
            log.record(Kind::Network, Some(&url));
        }
        assert_eq!(log.entries.len(), LIMIT);
        assert_eq!(log.unlisted, 2);
        log.clear();
        assert!(log.entries.is_empty());
    }
}
