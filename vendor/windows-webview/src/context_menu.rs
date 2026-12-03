use std::{cell::Cell, ffi::c_void, ptr};

use windows_core::{imp::Type, *};

use crate::{EventRegistration, WebView, bindings::*};

impl WebView {
    /// Adds commands to the native menu when the user requests it.
    pub fn on_context_menu(
        &self,
        callback: impl Fn(&ContextMenu) -> Result<()> + 'static,
    ) -> Result<EventRegistration> {
        let view: ICoreWebView2_11 = self.0.cast()?;
        // SAFETY: ICoreWebView2_11 inherits the Environment getter from interface 2.
        let environment = unsafe { view.Environment()? }.cast()?;
        let handler: MenuRequested = Requested {
            environment,
            callback: Box::new(callback),
        }
        .into();
        let mut token = 0;
        // SAFETY: Both interfaces are live and the output token is writable.
        unsafe {
            (view.vtable().add_ContextMenuRequested)(view.as_raw(), handler.as_raw(), &mut token)
        }
        .ok()?;
        Ok(EventRegistration::new(move || {
            // SAFETY: This registration token belongs to this WebView2 interface.
            let _ = unsafe { (view.vtable().remove_ContextMenuRequested)(view.as_raw(), token) };
        }))
    }
}

/// The native WebView2 context menu being populated.
pub struct ContextMenu {
    args: MenuArgs,
    environment: ICoreWebView2Environment9,
}

impl ContextMenu {
    /// Whether the menu was opened on an editable control.
    pub fn is_editable(&self) -> Result<bool> {
        let target = self.target()?;
        let mut editable = 0;
        // SAFETY: The target is live and the output matches the SDK's BOOL type.
        unsafe {
            (target.vtable().is_editable)(target.as_raw(), &mut editable).ok()?;
        }
        Ok(editable != 0)
    }

    /// Whether this right-click was on selected document text.
    pub fn has_selection(&self) -> Result<bool> {
        const SELECTED_TEXT: i32 = 2;
        let target = self.target()?;
        let mut kind = 0;
        // SAFETY: The target is live and the out pointer matches the SDK enum ABI.
        unsafe { (target.vtable().kind)(target.as_raw(), &mut kind).ok()? };
        Ok(kind == SELECTED_TEXT)
    }

    fn target(&self) -> Result<MenuTarget> {
        let mut raw = ptr::null_mut();
        // SAFETY: The event args are live and from_abi owns its returned reference.
        unsafe {
            (self.args.vtable().target)(self.args.as_raw(), &mut raw).ok()?;
            MenuTarget::from_abi(raw)
        }
    }

    /// Inserts a command ahead of the developer tools entries, when present.
    pub fn add_command(&self, label: &str, on_selected: impl FnOnce() + 'static) -> Result<()> {
        const COMMAND: i32 = 0;
        let mut raw = ptr::null_mut();
        let mut count = 0;
        let label = HSTRING::from(label);
        let handler: ItemSelected = Selected(Cell::new(Some(Box::new(on_selected)))).into();
        let mut token = 0;
        // SAFETY: The args are valid during this event. All out pointers are writable,
        // returned interfaces are owned, and the SDK accepts a null icon stream.
        unsafe {
            (self.args.vtable().items)(self.args.as_raw(), &mut raw).ok()?;
            let items = MenuItems::from_abi(raw)?;
            (items.vtable().count)(items.as_raw(), &mut count).ok()?;
            let mut insertion = count;
            for index in 0..count {
                raw = ptr::null_mut();
                (items.vtable().get_at)(items.as_raw(), index, &mut raw).ok()?;
                let entry = MenuItem::from_abi(raw)?;
                let mut name = ptr::null_mut();
                (entry.vtable().name)(entry.as_raw(), &mut name).ok()?;
                if matches!(
                    crate::string::take(name).as_str(),
                    "viewSource" | "inspect" | "inspectElement"
                ) {
                    insertion = index;
                    break;
                }
            }
            raw = ptr::null_mut();
            (self.environment.vtable().CreateContextMenuItem)(
                self.environment.as_raw(),
                PCWSTR(label.as_ptr()),
                ptr::null_mut(),
                COMMAND,
                &mut raw,
            )
            .ok()?;
            let entry = MenuItem::from_abi(raw)?;
            // The item owns the handler for the lifetime of this menu.
            (entry.vtable().add_selected)(entry.as_raw(), handler.as_raw(), &mut token).ok()?;
            (items.vtable().insert_at)(items.as_raw(), insertion, entry.as_raw()).ok()
        }
    }
}

struct Requested {
    environment: ICoreWebView2Environment9,
    callback: Box<dyn Fn(&ContextMenu) -> Result<()>>,
}

implement_decl! { impl Requested as RequestedImpl: [MenuRequested] }

impl MenuRequested_Impl for RequestedImpl {
    fn invoke(&self, _: Ref<ICoreWebView2>, args: Ref<MenuArgs>) -> Result<()> {
        args.ok().and_then(|args| {
            (self.callback)(&ContextMenu {
                args: args.clone(),
                environment: self.environment.clone(),
            })
        })
    }
}

struct Selected(Cell<Option<Box<dyn FnOnce()>>>);

implement_decl! { impl Selected as SelectedImpl: [ItemSelected] }

impl ItemSelected_Impl for SelectedImpl {
    fn invoke(&self, _: Ref<MenuItem>, _: Ref<IUnknown>) -> Result<()> {
        if let Some(callback) = self.0.take() {
            callback();
        }
        Ok(())
    }
}

// Interfaces and vtable order follow the WebView2 SDK IDL.
macro_rules! menu_handler {
    ($interface:ident, $vtable:ident, $implementation:ident, $iid:literal, $sender:ty, $args:ty) => {
        windows_core::imp::define_interface!($interface, $vtable, $iid);
        windows_core::imp::interface_hierarchy!($interface, IUnknown);
        impl RuntimeName for $interface {}

        #[repr(C)]
        pub struct $vtable {
            base: IUnknown_Vtbl,
            invoke: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut c_void) -> HRESULT,
        }

        #[allow(non_camel_case_types, reason = "Required by implement_decl")]
        pub trait $implementation: IUnknownImpl {
            fn invoke(&self, sender: Ref<$sender>, args: Ref<$args>) -> Result<()>;
        }

        impl $vtable {
            pub const fn new<Identity: $implementation, const OFFSET: isize>() -> Self {
                unsafe extern "system" fn invoke<Identity: $implementation, const OFFSET: isize>(
                    this: *mut c_void,
                    sender: *mut c_void,
                    args: *mut c_void,
                ) -> HRESULT {
                    // SAFETY: COM passes the identity and borrowed interfaces from this vtable.
                    unsafe {
                        let identity =
                            &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                        identity
                            .invoke(
                                core::mem::transmute_copy(&sender),
                                core::mem::transmute_copy(&args),
                            )
                            .into()
                    }
                }
                Self {
                    base: IUnknown_Vtbl::new::<Identity, OFFSET>(),
                    invoke: invoke::<Identity, OFFSET>,
                }
            }

            pub fn matches(iid: &GUID) -> bool {
                iid == &<$interface as Interface>::IID
            }
        }
    };
}

menu_handler!(
    MenuRequested,
    MenuRequested_Vtbl,
    MenuRequested_Impl,
    0x04d3fe1d_ab87_42fb_a898_da241d35b63c,
    ICoreWebView2,
    MenuArgs
);
menu_handler!(
    ItemSelected,
    ItemSelected_Vtbl,
    ItemSelected_Impl,
    0x49e1d0bc_fe9e_4481_b7c2_32324aa21998,
    MenuItem,
    IUnknown
);

windows_core::imp::define_interface!(
    MenuArgs,
    MenuArgs_Vtbl,
    0xa1d309ee_c03f_11eb_8529_0242ac130003
);
windows_core::imp::define_interface!(
    MenuTarget,
    MenuTarget_Vtbl,
    0xb8611d99_eed6_4f3f_902c_a198502ad472
);
windows_core::imp::define_interface!(
    MenuItems,
    MenuItems_Vtbl,
    0xf562a2f5_c415_45cf_b909_d4b7c1e276d3
);
windows_core::imp::define_interface!(
    MenuItem,
    MenuItem_Vtbl,
    0x7aed49e3_a93f_497a_811c_749c6b6b6c65
);

#[repr(C)]
pub struct MenuArgs_Vtbl {
    base: IUnknown_Vtbl,
    items: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
    target: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}

#[repr(C)]
pub struct MenuTarget_Vtbl {
    base: IUnknown_Vtbl,
    kind: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
    is_editable: unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT,
}

#[repr(C)]
pub struct MenuItems_Vtbl {
    base: IUnknown_Vtbl,
    count: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
    get_at: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> HRESULT,
    remove_at: usize,
    insert_at: unsafe extern "system" fn(*mut c_void, u32, *mut c_void) -> HRESULT,
}

#[repr(C)]
pub struct MenuItem_Vtbl {
    base: IUnknown_Vtbl,
    name: unsafe extern "system" fn(*mut c_void, *mut *mut u16) -> HRESULT,
    label: usize,
    command_id: usize,
    shortcut: usize,
    icon: usize,
    kind: usize,
    set_enabled: usize,
    enabled: usize,
    set_checked: usize,
    checked: usize,
    children: usize,
    add_selected: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut i64) -> HRESULT,
}
