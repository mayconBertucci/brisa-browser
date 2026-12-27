use std::io;

use crate::{chrome, protection};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd, html};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HWND},
    System::{
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
    },
};

pub const MARKDOWN_LIMIT: usize = 256 * 1024;

pub fn markdown(source: &str) -> String {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH;
    let events = Parser::new_ext(source, options).map(|event| match event {
        Event::Html(text) | Event::InlineHtml(text) => Event::Text(text),
        Event::Start(Tag::Image { .. }) => Event::Start(Tag::Emphasis),
        Event::End(TagEnd::Image) => Event::End(TagEnd::Emphasis),
        Event::Start(Tag::Link {
            link_type,
            dest_url,
            title,
            id,
        }) => {
            let dest_url = if markdown_url(&dest_url).is_some() {
                dest_url
            } else {
                "".into()
            };
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                title,
                id,
            })
        }
        event => event,
    });
    let mut rendered = String::new();
    html::push_html(&mut rendered, events);
    rendered
}

pub fn markdown_url(raw: &str) -> Option<url::Url> {
    protection::web_url(raw).filter(|url| {
        url.host_str() != Some("brisa.invalid")
            && url.username().is_empty()
            && url.password().is_none()
    })
}

#[derive(Clone, Copy)]
pub struct Color(u32);

impl Color {
    pub fn from_color_ref(color: u32) -> Self {
        Self(color.swap_bytes() >> 8)
    }

    pub fn hex(self) -> String {
        format!("#{:06X}", self.0)
    }

    pub fn components(self) -> (u8, u8, u8) {
        ((self.0 >> 16) as u8, (self.0 >> 8) as u8, self.0 as u8)
    }

    pub fn rgb(self) -> String {
        let (red, green, blue) = self.components();
        format!("rgb({red}, {green}, {blue})")
    }

    pub fn color_ref(self) -> u32 {
        let (red, green, blue) = self.components();
        u32::from_le_bytes([red, green, blue, 0])
    }
}

pub fn copy(hwnd: HWND, text: &str) -> io::Result<()> {
    const CF_UNICODETEXT: u32 = 13;
    let data = chrome::wide(text);
    // SAFETY: hwnd belongs to this UI thread. The live UTF-16 buffer includes its
    // terminator. Ownership of the movable allocation transfers on success.
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of_val(data.as_slice()));
        if memory.is_null() {
            return Err(io::Error::last_os_error());
        }
        let destination = GlobalLock(memory).cast::<u16>();
        if destination.is_null() {
            let error = io::Error::last_os_error();
            GlobalFree(memory);
            return Err(error);
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), destination, data.len());
        GlobalUnlock(memory);
        if OpenClipboard(hwnd) == 0 {
            let error = io::Error::last_os_error();
            GlobalFree(memory);
            return Err(error);
        }
        let copied = EmptyClipboard() != 0 && !SetClipboardData(CF_UNICODETEXT, memory).is_null();
        let error = (!copied).then(io::Error::last_os_error);
        CloseClipboard();
        if let Some(error) = error {
            GlobalFree(memory);
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_renders_tables_and_escapes_embedded_html_without_loading_images() {
        let output = markdown(
            "# Um título\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<aside>Conteúdo</aside>\n\n![Descrição](https://example.com/image.png)\n\n[Arquivo](file:///local.md)\n\n[Site](https://example.com/)",
        );
        assert!(output.contains("<h1>Um título</h1>"));
        assert!(output.contains("<table>"));
        assert!(output.contains("&lt;aside&gt;"));
        assert!(output.contains("<em>Descrição</em>"));
        assert!(!output.contains("<img"));
        assert!(!output.contains("file:"));
        assert!(output.contains("href=\"https://example.com/\""));
    }

    #[test]
    fn color_formats_srgb_values() {
        let color = Color::from_color_ref(0xAF5511);
        assert_eq!(color.hex(), "#1155AF");
        assert_eq!(color.rgb(), "rgb(17, 85, 175)");
        assert_eq!(color.color_ref(), 0xAF5511);
    }
}
