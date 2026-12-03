use std::{cell::Cell, io, ptr::null_mut, slice, sync::OnceLock};

use windows_sys::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::{
                GetCapture, GetFocus, ReleaseCapture, SetCapture, SetFocus, VK_ESCAPE,
            },
            WindowsAndMessaging::*,
        },
    },
    w,
};

use crate::{
    chrome::{Palette, wide},
    tools::Color,
};

const SIDE: usize = 9;
const CENTER: usize = SIDE * SIDE / 2;
const WINDOW_CLASS: *const u16 = w!("Brisa Color Magnifier");

struct Lens {
    colors: Cell<Option<[u32; SIDE * SIDE]>>,
    palette: Palette,
    cell: i32,
}

struct PickerWindow {
    popup: HWND,
    owner: HWND,
    focus: HWND,
}

impl Drop for PickerWindow {
    fn drop(&mut self) {
        // SAFETY: Capture and the popup belong to this UI thread.
        unsafe {
            if GetCapture() == self.owner {
                ReleaseCapture();
            }
            DestroyWindow(self.popup);
            if GetForegroundWindow() == self.owner && IsWindow(self.focus) != 0 {
                SetFocus(self.focus);
            }
        }
    }
}

pub fn pick(owner: HWND, page: RECT, palette: Palette) -> io::Result<Option<Color>> {
    static REGISTERED: OnceLock<Result<(), i32>> = OnceLock::new();
    // SAFETY: Registered on the UI thread. The class uses a static name and window procedure.
    if let Err(code) = REGISTERED.get_or_init(|| unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(paint),
            hInstance: GetModuleHandleW(null_mut()),
            lpszClassName: WINDOW_CLASS,
            ..Default::default()
        };
        (RegisterClassW(&class) != 0)
            .then_some(())
            .ok_or_else(|| io::Error::last_os_error().raw_os_error().unwrap_or(1))
    }) {
        return Err(io::Error::from_raw_os_error(*code));
    }

    // SAFETY: The caller owns the live browser window. The popup borrows the lens
    // until the guard below is dropped, and the message loop stays on this thread.
    unsafe {
        if GetForegroundWindow() != owner {
            return Ok(None);
        }
        let mut origin = POINT::default();
        if ClientToScreen(owner, &mut origin) == 0 {
            return Err(io::Error::last_os_error());
        }
        let bounds = RECT {
            left: page.left + origin.x,
            top: page.top + origin.y,
            right: page.right + origin.x,
            bottom: page.bottom + origin.y,
        };
        let lens = Lens {
            colors: Cell::new(None),
            palette,
            cell: (11 * GetDpiForWindow(owner).clamp(96, 768) as i32 / 96).max(1),
        };
        let width = lens.cell * (SIDE as i32 + 2);
        let height = width + lens.cell * 4;
        if bounds.right - bounds.left < width || bounds.bottom - bounds.top < height {
            return Ok(None);
        }
        let popup = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            WINDOW_CLASS,
            w!("Lupa de cor"),
            WS_POPUP,
            bounds.right - width,
            bounds.top,
            width,
            height,
            owner,
            null_mut(),
            GetModuleHandleW(null_mut()),
            (&raw const lens).cast(),
        );
        if popup.is_null() {
            return Err(io::Error::last_os_error());
        }
        let _window = PickerWindow {
            popup,
            owner,
            focus: GetFocus(),
        };
        let round = CreateRoundRectRgn(0, 0, width + 1, height + 1, lens.cell, lens.cell);
        if !round.is_null() && SetWindowRgn(popup, round, 0) == 0 {
            DeleteObject(round);
        }
        ShowWindow(popup, SW_SHOWNOACTIVATE);
        SetFocus(owner);
        SetCapture(owner);
        let crosshair = LoadCursorW(null_mut(), IDC_CROSS);
        let mut message = MSG::default();
        loop {
            match GetMessageW(&mut message, null_mut(), 0, 0) {
                -1 => return Err(io::Error::last_os_error()),
                0 => {
                    PostQuitMessage(message.wParam as i32);
                    return Ok(None);
                }
                _ => {}
            }
            if GetForegroundWindow() != owner || GetCapture() != owner {
                // Allow the browser to handle focus changes and window lifecycle messages.
                DispatchMessageW(&message);
                return Ok(None);
            }
            match message.message {
                WM_KEYDOWN | WM_SYSKEYDOWN if message.wParam == VK_ESCAPE as usize => {
                    return Ok(None);
                }
                WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_CLOSE | WM_DISPLAYCHANGE => return Ok(None),
                WM_LBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {}
                WM_MOUSEMOVE => {
                    SetCursor(crosshair);
                    let point = message.pt;
                    let colors = sample(owner, bounds, point);
                    lens.colors.set(colors);
                    if PtInRect(&bounds, point) != 0 {
                        let gap = lens.cell * 2;
                        let left = if point.x + gap + width <= bounds.right {
                            point.x + gap
                        } else {
                            point.x - gap - width
                        };
                        let top = (point.y + gap).min(bounds.bottom - height);
                        SetWindowPos(
                            popup,
                            null_mut(),
                            left.max(bounds.left),
                            top,
                            0,
                            0,
                            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
                        );
                    }
                    InvalidateRect(popup, null_mut(), 0);
                }
                WM_LBUTTONUP => {
                    return Ok(sample(owner, bounds, message.pt)
                        .map(|colors| Color::from_color_ref(colors[CENTER])));
                }
                _ => {
                    TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
        }
    }
}

// Reads at most the pixels under the magnifier, and only from the foreground page.
fn sample(owner: HWND, bounds: RECT, pointer: POINT) -> Option<[u32; SIDE * SIDE]> {
    let radius = SIDE as i32 / 2;
    let point_at = |index: usize| POINT {
        x: (pointer.x + (index % SIDE) as i32 - radius).clamp(bounds.left, bounds.right - 1),
        y: (pointer.y + (index / SIDE) as i32 - radius).clamp(bounds.top, bounds.bottom - 1),
    };
    // SAFETY: Queries are local to the live UI thread. The sampled rectangle is
    // bounded by the active page and all GDI objects are released before returning.
    unsafe {
        if GetForegroundWindow() != owner
            || PtInRect(&bounds, pointer) == 0
            || (0..SIDE * SIDE)
                .any(|index| GetAncestor(WindowFromPoint(point_at(index)), GA_ROOT) != owner)
        {
            return None;
        }
        let start = point_at(0);
        let end = point_at(SIDE * SIDE - 1);
        let width = end.x - start.x + 1;
        let height = end.y - start.y + 1;
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return None;
        }
        let memory = CreateCompatibleDC(screen);
        let layout = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bytes = null_mut();
        let bitmap = CreateDIBSection(screen, &layout, DIB_RGB_COLORS, &mut bytes, null_mut(), 0);
        let result = if memory.is_null() || bitmap.is_null() || bytes.is_null() {
            None
        } else {
            let previous = SelectObject(memory, bitmap);
            let copied = !previous.is_null()
                && BitBlt(
                    memory, 0, 0, width, height, screen, start.x, start.y, SRCCOPY,
                ) != 0
                && GdiFlush() != 0;
            let colors = copied.then(|| {
                let pixels = slice::from_raw_parts(bytes.cast::<u32>(), (width * height) as usize);
                std::array::from_fn(|index| {
                    let point = point_at(index);
                    let offset = (point.y - start.y) * width + point.x - start.x;
                    pixels[offset as usize].swap_bytes() >> 8
                })
            });
            if !previous.is_null() {
                SelectObject(memory, previous);
            }
            colors
        };
        if !memory.is_null() {
            DeleteDC(memory);
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        ReleaseDC(null_mut(), screen);
        result
    }
}

unsafe extern "system" fn paint(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    // SAFETY: Windows supplies the creation structure for WM_NCCREATE. Its lens
    // pointer stays valid for all messages until the popup is destroyed in pick().
    unsafe {
        if msg == WM_NCCREATE {
            let create = &*(lp as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
        }
        if msg == WM_PAINT {
            let lens = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Lens;
            if let Some(lens) = lens.as_ref() {
                let mut paint = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut paint);
                let cell = lens.cell;
                let width = cell * (SIDE as i32 + 2);
                let grid_end = width - cell;
                let height = width + cell * 4;
                let rect = |left, top, right, bottom| RECT {
                    left,
                    top,
                    right,
                    bottom,
                };
                SetDCBrushColor(dc, lens.palette.accent);
                let brush = GetStockObject(DC_BRUSH);
                SelectObject(dc, brush);
                FillRect(dc, &rect(0, 0, width, height), brush);
                SetDCBrushColor(dc, lens.palette.surface);
                FillRect(dc, &rect(1, 1, width - 1, height - 1), brush);
                SetDCBrushColor(dc, lens.palette.address);
                FillRect(dc, &rect(cell, cell, grid_end, grid_end), brush);
                let mut label = "Mova o mouse".to_owned();
                if let Some(colors) = lens.colors.get() {
                    for (index, color) in colors.into_iter().enumerate() {
                        if color != CLR_INVALID {
                            let x = cell + (index % SIDE) as i32 * cell;
                            let y = cell + (index / SIDE) as i32 * cell;
                            SetDCBrushColor(dc, color);
                            FillRect(dc, &rect(x, y, x + cell, y + cell), brush);
                        }
                    }
                    let middle = cell * (SIDE as i32 / 2 + 1);
                    let outline =
                        rect(middle - 2, middle - 2, middle + cell + 2, middle + cell + 2);
                    FrameRect(dc, &outline, GetStockObject(BLACK_BRUSH));
                    FrameRect(
                        dc,
                        &rect(middle - 1, middle - 1, middle + cell + 1, middle + cell + 1),
                        GetStockObject(WHITE_BRUSH),
                    );
                    label = Color::from_color_ref(colors[CENTER]).hex();
                }
                SetBkMode(dc, TRANSPARENT as i32);
                SetTextColor(dc, lens.palette.ink);
                SelectObject(dc, GetStockObject(DEFAULT_GUI_FONT));
                DrawTextW(
                    dc,
                    wide(&label).as_mut_ptr(),
                    -1,
                    &mut rect(0, grid_end + cell / 2, width, width + cell * 2),
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
                );
                SetTextColor(dc, lens.palette.muted);
                DrawTextW(
                    dc,
                    wide("Esc cancela").as_mut_ptr(),
                    -1,
                    &mut rect(0, width + cell, width, height),
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
                );
                EndPaint(hwnd, &paint);
                return 0;
            }
        }
        DefWindowProcW(hwnd, msg, wp, lp)
    }
}
