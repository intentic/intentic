//! That its reader is not to be sold (`Sec-GPC`, `globalPrivacyControl`), said to a page by WebKitGTK itself, with every
//! request and in every worker: from 2.54 on, where it is asked to. The app runs with older ones too, which have no such
//! call, so it is looked for by name; there the disguise says it, to scripts alone.

use gtk::glib::translate::ToGlibPtr;
use std::ffi::{c_char, c_int, c_void, CStr};
use webkit2gtk::{ffi, WebView, WebViewExt};

const FEATURE: &CStr = c"GlobalPrivacyControl";

type All = unsafe extern "C" fn() -> *mut c_void;
type Length = unsafe extern "C" fn(*mut c_void) -> usize;
type Get = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type Name = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type Set = unsafe extern "C" fn(*mut ffi::WebKitSettings, *mut c_void, c_int);
type Unref = unsafe extern "C" fn(*mut c_void);

/// WebKitGTK's function `name`, as `T` declares it.
///
/// # Safety
/// `T` is that function's own type.
unsafe fn function<T: Copy>(name: &CStr) -> Option<T> {
    const { assert!(size_of::<T>() == size_of::<*mut c_void>()) };
    let found = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
    (!found.is_null()).then(|| std::mem::transmute_copy(&found))
}

/// `view` says it from its next request on, or no longer.
pub fn say(view: &WebView, on: bool) {
    let Some(settings) = WebViewExt::settings(view) else {
        return;
    };
    let settings: *mut ffi::WebKitSettings = settings.to_glib_none().0;
    // SAFETY: the functions as webkit2/WebKitSettings.h and WebKitFeature.h declare them, on the main thread; the list is
    // this call's own, and what it holds is there until it is given back.
    unsafe {
        let (Some(all), Some(length), Some(get), Some(name), Some(set), Some(unref)) = (
            function::<All>(c"webkit_settings_get_all_features"),
            function::<Length>(c"webkit_feature_list_get_length"),
            function::<Get>(c"webkit_feature_list_get"),
            function::<Name>(c"webkit_feature_get_identifier"),
            function::<Set>(c"webkit_settings_set_feature_enabled"),
            function::<Unref>(c"webkit_feature_list_unref"),
        ) else {
            return;
        };
        let features = all();
        let feature = (0..length(features))
            .map(|at| get(features, at))
            .find(|feature| CStr::from_ptr(name(*feature)) == FEATURE);
        if let Some(feature) = feature {
            set(settings, feature, c_int::from(on));
        }
        unref(features);
    }
}
