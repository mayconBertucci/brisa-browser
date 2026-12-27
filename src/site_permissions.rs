use windows_sys::Win32::Foundation::HWND;
use windows_webview::{PermissionKind, PermissionSetting, PermissionState};

use crate::{
    chrome::Palette,
    chrome_menu::{self, Anchor, Item},
    protection,
};

const MAIN_PERMISSIONS: [PermissionKind; 4] = [
    PermissionKind::Notifications,
    PermissionKind::Geolocation,
    PermissionKind::Camera,
    PermissionKind::Microphone,
];
const OTHER_PERMISSIONS: [PermissionKind; 9] = [
    PermissionKind::ClipboardRead,
    PermissionKind::OtherSensors,
    PermissionKind::FileReadWrite,
    PermissionKind::MultipleAutomaticDownloads,
    PermissionKind::Autoplay,
    PermissionKind::LocalFonts,
    PermissionKind::MidiSystemExclusiveMessages,
    PermissionKind::WindowManagement,
    PermissionKind::PersistentStorage,
];

pub fn label(kind: PermissionKind) -> Option<&'static str> {
    Some(match kind {
        PermissionKind::Notifications => "Notificações",
        PermissionKind::Geolocation => "Localização",
        PermissionKind::Camera => "Câmera",
        PermissionKind::Microphone => "Microfone",
        PermissionKind::ClipboardRead => "Leitura da área de transferência",
        PermissionKind::OtherSensors => "Sensores",
        PermissionKind::FileReadWrite => "Leitura e gravação de arquivos",
        PermissionKind::MultipleAutomaticDownloads => "Downloads automáticos",
        PermissionKind::Autoplay => "Reprodução automática",
        PermissionKind::LocalFonts => "Fontes locais",
        PermissionKind::MidiSystemExclusiveMessages => "Dispositivos MIDI (SysEx)",
        PermissionKind::WindowManagement => "Posicionamento de janelas nas telas",
        PermissionKind::PersistentStorage => "Armazenamento persistente",
        _ => return None,
    })
}

pub fn origin(address: &str) -> Option<String> {
    let url = protection::web_url(address)?;
    if url.host_str() == Some("brisa.invalid")
        || (url.scheme() != "https" && !protection::is_loopback(&url))
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

pub fn ask(
    owner: HWND,
    anchor: Anchor,
    palette: Palette,
    site: &str,
    top_site: &str,
    kind: PermissionKind,
) -> std::io::Result<Option<PermissionState>> {
    let Some(label) = label(kind) else {
        return Ok(None);
    };
    let mut items = vec![
        Item::info(format!("Quer permitir {label}?")),
        Item::info(site),
    ];
    if site != top_site {
        items.push(Item::info(format!("Solicitado em {top_site}")));
    }
    items.extend([
        Item::action(1, "Permitir").section(),
        Item::action(2, "Bloquear"),
    ]);
    Ok(match chrome_menu::pick(owner, anchor, palette, &items)? {
        1 => Some(PermissionState::Allow),
        2 => Some(PermissionState::Deny),
        _ => None,
    })
}

pub fn edit(
    owner: HWND,
    anchor: Anchor,
    palette: Palette,
    site: &str,
    settings: &[PermissionSetting],
) -> std::io::Result<Option<(PermissionKind, PermissionState)>> {
    const OTHER: u16 = 100;
    const BACK: u16 = 101;
    let state_for = |kind| {
        settings
            .iter()
            .find(|setting| {
                setting.kind == kind && origin(&setting.origin).as_deref() == Some(site)
            })
            .map_or(PermissionState::Default, |setting| setting.state)
    };
    let mut permissions = MAIN_PERMISSIONS.as_slice();
    loop {
        let mut items = vec![Item::info(site)];
        items.extend(permissions.iter().enumerate().filter_map(|(index, &kind)| {
            Some(
                Item::action(index as u16 + 1, label(kind)?).shortcut(state_label(state_for(kind))),
            )
        }));
        items.push(if permissions == MAIN_PERMISSIONS.as_slice() {
            Item::action(OTHER, "Outras permissões").section()
        } else {
            Item::action(BACK, "Voltar").section()
        });
        let selected = match chrome_menu::pick(owner, anchor, palette, &items)? {
            OTHER => {
                permissions = &OTHER_PERMISSIONS;
                continue;
            }
            BACK => {
                permissions = &MAIN_PERMISSIONS;
                continue;
            }
            selected => selected,
        };
        let Some(kind) = selected
            .checked_sub(1)
            .and_then(|index| permissions.get(index as usize))
            .copied()
        else {
            return Ok(None);
        };
        let states = [
            (PermissionState::Default, "Perguntar"),
            (PermissionState::Allow, "Permitir"),
            (PermissionState::Deny, "Bloquear"),
        ];
        let current = state_for(kind);
        let mut choices = vec![
            Item::info(label(kind).unwrap_or_default()),
            Item::info(site),
        ];
        choices.extend(states.iter().enumerate().map(|(index, &(state, name))| {
            let item = Item::action(index as u16 + 1, name);
            if state == current {
                item.shortcut("Atual")
            } else {
                item
            }
        }));
        choices.push(Item::action(BACK, "Voltar").section());
        let selected = chrome_menu::pick(owner, anchor, palette, &choices)?;
        if selected != BACK {
            return Ok(selected
                .checked_sub(1)
                .and_then(|index| states.get(index as usize))
                .map(|&(state, _)| (kind, state)));
        }
    }
}

fn state_label(state: PermissionState) -> &'static str {
    match state {
        PermissionState::Default => "Perguntar",
        PermissionState::Allow => "Permitido",
        PermissionState::Deny => "Bloqueado",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_origins_preserve_the_site_and_require_a_secure_context() {
        assert_eq!(
            origin("https://example.test:8443/path?q=1").as_deref(),
            Some("https://example.test:8443"),
        );
        assert_eq!(
            origin("http://127.0.0.1:8080/fixture").as_deref(),
            Some("http://127.0.0.1:8080"),
        );
        assert_eq!(origin("http://example.test/"), None);
        assert_eq!(origin("http://localhost.example.test/"), None);
        assert_eq!(origin("https://brisa.invalid/center"), None);
    }
}
