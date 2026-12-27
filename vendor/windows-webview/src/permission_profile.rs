use super::*;
use std::cell::Cell;

const E_POINTER: HRESULT = HRESULT(0x8000_4003_u32 as i32);
type Completion<T> = Cell<Option<Box<dyn FnOnce(Result<T>)>>>;

windows_core::imp::define_interface!(
    ICoreWebView2PermissionRequestedEventArgs3,
    ICoreWebView2PermissionRequestedEventArgs3_Vtbl,
    0xe61670bc_3dce_4177_86d2_c629ae3cb6ac
);
#[repr(C)]
pub struct ICoreWebView2PermissionRequestedEventArgs3_Vtbl {
    base: ICoreWebView2PermissionRequestedEventArgs_Vtbl,
    get_handled: usize,
    put_handled: usize,
    get_saves_in_profile: usize,
    put_saves_in_profile: unsafe extern "system" fn(*mut core::ffi::c_void, BOOL) -> HRESULT,
}

pub(crate) fn set_saves_in_profile(
    args: &ICoreWebView2PermissionRequestedEventArgs,
    saves: bool,
) -> Result<()> {
    let args: ICoreWebView2PermissionRequestedEventArgs3 = args.cast()?;
    // SAFETY: The cast provides the event args interface that accepts a BOOL by value.
    unsafe { (args.vtable().put_saves_in_profile)(args.as_raw(), saves.into()) }.ok()
}

windows_core::imp::define_interface!(
    ICoreWebView2Profile4,
    ICoreWebView2Profile4_Vtbl,
    0x8f4ae680_192e_4ec8_833a_21cfadaef628
);
#[repr(C)]
pub struct ICoreWebView2Profile4_Vtbl {
    base: ICoreWebView2Profile2_Vtbl,
    get_preferred_tracking_prevention_level: usize,
    put_preferred_tracking_prevention_level: usize,
    set_permission_state: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        COREWEBVIEW2_PERMISSION_KIND,
        PCWSTR,
        COREWEBVIEW2_PERMISSION_STATE,
        *mut core::ffi::c_void,
    ) -> HRESULT,
    get_non_default_permission_settings:
        unsafe extern "system" fn(*mut core::ffi::c_void, *mut core::ffi::c_void) -> HRESULT,
}

windows_core::imp::define_interface!(
    ICoreWebView2PermissionSetting,
    ICoreWebView2PermissionSetting_Vtbl,
    0x792b6eca_5576_421c_9119_74ebb3a4ffb3
);
#[repr(C)]
pub struct ICoreWebView2PermissionSetting_Vtbl {
    base: IUnknown_Vtbl,
    get_kind: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut COREWEBVIEW2_PERMISSION_KIND,
    ) -> HRESULT,
    get_origin: unsafe extern "system" fn(*mut core::ffi::c_void, *mut LPWSTR) -> HRESULT,
    get_state: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut COREWEBVIEW2_PERMISSION_STATE,
    ) -> HRESULT,
}

windows_core::imp::define_interface!(
    ICoreWebView2PermissionSettingCollectionView,
    ICoreWebView2PermissionSettingCollectionView_Vtbl,
    0xf5596f62_3de5_47b1_91e8_a4104b596b96
);
#[repr(C)]
pub struct ICoreWebView2PermissionSettingCollectionView_Vtbl {
    base: IUnknown_Vtbl,
    get_value_at_index: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        u32,
        *mut *mut core::ffi::c_void,
    ) -> HRESULT,
    get_count: unsafe extern "system" fn(*mut core::ffi::c_void, *mut u32) -> HRESULT,
}

/// A site permission stored in a WebView2 profile.
pub struct PermissionSetting {
    pub origin: String,
    pub kind: PermissionKind,
    pub state: PermissionState,
}

impl Profile {
    /// Reads the non-default site permissions stored in this profile.
    pub fn permission_settings<F: FnOnce(Result<Vec<PermissionSetting>>) + 'static>(
        &self,
        handler: F,
    ) -> Result<()> {
        let profile: ICoreWebView2Profile4 = self.0.cast()?;
        let handler: ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler =
            ReadPermissions(Cell::new(Some(Box::new(handler)))).into();
        // SAFETY: Both interfaces are live on this apartment and COM retains the typed callback.
        unsafe {
            (profile.vtable().get_non_default_permission_settings)(
                profile.as_raw(),
                handler.as_raw(),
            )
        }
        .ok()
    }

    /// Changes a site's permission. The default state erases the stored decision.
    pub fn set_permission<F: FnOnce(Result<()>) + 'static>(
        &self,
        origin: &str,
        kind: PermissionKind,
        state: PermissionState,
        handler: F,
    ) -> Result<()> {
        let profile: ICoreWebView2Profile4 = self.0.cast()?;
        let origin = HSTRING::from(origin);
        let handler: ICoreWebView2SetPermissionStateCompletedHandler =
            WritePermission(Cell::new(Some(Box::new(handler)))).into();
        // SAFETY: The origin is a live UTF-16 string and the callback has the matching COM IID.
        unsafe {
            (profile.vtable().set_permission_state)(
                profile.as_raw(),
                kind.to_raw(),
                PCWSTR::from_raw(origin.as_ptr()),
                state.to_raw(),
                handler.as_raw(),
            )
        }
        .ok()
    }
}

fn read_settings(
    collection: &ICoreWebView2PermissionSettingCollectionView,
) -> Result<Vec<PermissionSetting>> {
    let mut count = 0;
    // SAFETY: The collection is borrowed from the callback and count is writable.
    unsafe { (collection.vtable().get_count)(collection.as_raw(), &mut count) }.ok()?;
    let mut settings = Vec::new();
    for index in 0..count {
        let mut raw = core::ptr::null_mut();
        // SAFETY: The index is within the live collection and raw receives an owned COM pointer.
        unsafe { (collection.vtable().get_value_at_index)(collection.as_raw(), index, &mut raw) }
            .ok()?;
        let raw = core::ptr::NonNull::new(raw).ok_or_else(|| Error::from_hresult(E_POINTER))?;
        // SAFETY: GetValueAtIndex transferred a non-null owned reference.
        let setting = unsafe { ICoreWebView2PermissionSetting::from_raw(raw.as_ptr()) };
        settings.push(read_setting(setting)?);
    }
    Ok(settings)
}

fn read_setting(setting: ICoreWebView2PermissionSetting) -> Result<PermissionSetting> {
    let mut kind = 0;
    let mut state = 0;
    let mut origin = core::ptr::null_mut();
    let vtable = setting.vtable();
    // SAFETY: All three out parameters are writable and the interface remains live throughout.
    unsafe {
        (vtable.get_kind)(setting.as_raw(), &mut kind).ok()?;
        (vtable.get_state)(setting.as_raw(), &mut state).ok()?;
        (vtable.get_origin)(setting.as_raw(), &mut origin).ok()?;
    }
    Ok(PermissionSetting {
        // SAFETY: The origin getter transferred a nul-terminated COM allocation.
        origin: unsafe { string::take(origin) },
        kind: PermissionKind::from_raw(kind),
        state: PermissionState::from_raw(state),
    })
}

windows_core::imp::define_interface!(
    ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler,
    ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Vtbl,
    0x38274481_a15c_4563_94cf_990edc9aeb95
);
windows_core::imp::interface_hierarchy!(
    ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler,
    IUnknown
);
#[repr(C)]
pub struct ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Vtbl {
    base: IUnknown_Vtbl,
    invoke: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        HRESULT,
        *mut core::ffi::c_void,
    ) -> HRESULT,
}

pub trait ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Impl: IUnknownImpl {
    fn invoke(
        &self,
        status: HRESULT,
        collection: Ref<ICoreWebView2PermissionSettingCollectionView>,
    );
}

impl ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Vtbl {
    pub const fn new<
        Identity: ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Impl,
        const OFFSET: isize,
    >() -> Self {
        unsafe extern "system" fn invoke<
            Identity: ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            status: HRESULT,
            collection: *mut core::ffi::c_void,
        ) -> HRESULT {
            // SAFETY: COM passes the live interface pointer and OFFSET locates its implementation.
            // The collection pointer is borrowed for this call and wrapped as a nullable Ref.
            unsafe {
                let identity = &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                identity.invoke(status, core::mem::transmute_copy::<_, Ref<ICoreWebView2PermissionSettingCollectionView>>(&collection));
            }
            HRESULT(0)
        }

        Self {
            base: IUnknown_Vtbl::new::<Identity, OFFSET>(),
            invoke: invoke::<Identity, OFFSET>,
        }
    }

    pub fn matches(iid: &GUID) -> bool {
        iid == &<ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler as Interface>::IID
    }
}
impl RuntimeName for ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler {}

struct ReadPermissions(Completion<Vec<PermissionSetting>>);

windows_core::implement_decl! {
    impl ReadPermissions as ReadPermissions_Impl: [ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler]
}

impl ICoreWebView2GetNonDefaultPermissionSettingsCompletedHandler_Impl for ReadPermissions_Impl {
    fn invoke(
        &self,
        status: HRESULT,
        collection: Ref<ICoreWebView2PermissionSettingCollectionView>,
    ) {
        if let Some(handler) = self.0.take() {
            handler(status.ok().and_then(|()| read_settings(collection.ok()?)));
        }
    }
}

windows_core::imp::define_interface!(
    ICoreWebView2SetPermissionStateCompletedHandler,
    ICoreWebView2SetPermissionStateCompletedHandler_Vtbl,
    0xfc77fb30_9c9e_4076_b8c7_7644a703ca1b
);
windows_core::imp::interface_hierarchy!(ICoreWebView2SetPermissionStateCompletedHandler, IUnknown);
#[repr(C)]
pub struct ICoreWebView2SetPermissionStateCompletedHandler_Vtbl {
    base: IUnknown_Vtbl,
    invoke: unsafe extern "system" fn(*mut core::ffi::c_void, HRESULT) -> HRESULT,
}

pub trait ICoreWebView2SetPermissionStateCompletedHandler_Impl: IUnknownImpl {
    fn invoke(&self, status: HRESULT);
}

impl ICoreWebView2SetPermissionStateCompletedHandler_Vtbl {
    pub const fn new<
        Identity: ICoreWebView2SetPermissionStateCompletedHandler_Impl,
        const OFFSET: isize,
    >() -> Self {
        unsafe extern "system" fn invoke<
            Identity: ICoreWebView2SetPermissionStateCompletedHandler_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            status: HRESULT,
        ) -> HRESULT {
            // SAFETY: COM passes the live interface pointer and OFFSET locates its implementation.
            unsafe {
                let identity = &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                identity.invoke(status);
            }
            HRESULT(0)
        }

        Self {
            base: IUnknown_Vtbl::new::<Identity, OFFSET>(),
            invoke: invoke::<Identity, OFFSET>,
        }
    }

    pub fn matches(iid: &GUID) -> bool {
        iid == &<ICoreWebView2SetPermissionStateCompletedHandler as Interface>::IID
    }
}
impl RuntimeName for ICoreWebView2SetPermissionStateCompletedHandler {}

struct WritePermission(Completion<()>);

windows_core::implement_decl! {
    impl WritePermission as WritePermission_Impl: [ICoreWebView2SetPermissionStateCompletedHandler]
}

impl ICoreWebView2SetPermissionStateCompletedHandler_Impl for WritePermission_Impl {
    fn invoke(&self, status: HRESULT) {
        if let Some(handler) = self.0.take() {
            handler(status.ok());
        }
    }
}
