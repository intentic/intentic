//! NO GPU, NO COMPOSITING (2026-12-04, Linux). WebKitGTK composites a page's layers with OpenGL. Where no GPU driver
//! renders (a virtual machine without 3D, a remote desktop, a GPU Mesa has no driver for), Mesa answers that OpenGL on
//! the CPU, and every layer's tiles and buffers are then ordinary memory of the page's web process. Measured on Ubuntu
//! 24.04 in a 4-CPU VM with no 3D (virtio-vga, Mesa's `kms_swrast`), 2026-12-04, each face idle a minute after it was
//! drawn: the main window's web process at 401 MB PSS composited and 250 MB not, the workspace's at 416 MB and 259 MB,
//! the window drawn as soon, and the workspace's page using less CPU idle (370 ms against 580 ms over 30 s). So where
//! Mesa says it renders in software, WebKit is told to draw without compositing (`WEBKIT_DISABLE_COMPOSITING_MODE`),
//! as it does on its own where OpenGL is missing altogether. A GPU keeps compositing: its buffers are the GPU's, and it
//! is what scrolls and animates smoothly.
//!
//! Asked once, before anything else runs (lib.rs `run`): a computer whose render node a known GPU driver holds is not
//! asked at all; anything else is asked of Mesa through EGL (`EGL_MESA_query_driver`), as WebKit would find it. A
//! `WEBKIT_DISABLE_COMPOSITING_MODE` already set (`0` keeps compositing) is the person's, and is left as it is.
//!
//! NO COMPOSITING, NO SEE-THROUGH WINDOW (2026-12-22). A page with a clear background drawn without compositing loses
//! everything but the part that changed last: seen in WebKitGTK 2.54.3 under sway, in a bare GTK window with one web
//! view as in this app's cards, while the same page composited, on the CPU too, stays whole. So the cards that stand in
//! a clear window for their own shadow ([`see_through`], windows/close.rs `own_shadow`) are plain windows there.
//! `WEBKIT_DISABLE_DMABUF_RENDERER`, which Intentic OS's session sets on NVIDIA's own driver, ends compositing too, GPU or
//! not: seen the same way (2026-12-27).
//!
//! NO OPENGL, NO WEBGL (2026-12-22). WebKit draws a page without compositing where no OpenGL starts, but a page that asks for
//! WebGL there takes its whole process with it ("Could not create default EGL display … Aborting", WebKitGTK 2.54.3): a
//! terminal of the editor's, or any site that draws a map. So there no page is given WebGL ([`webgl`],
//! page_process.rs), and each draws the way it does in a browser without it.

use std::ffi::{c_char, c_void, CStr, OsStr};
use std::sync::OnceLock;

const COMPOSITING: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
/// Without the buffers it hands composited frames over in, WebKit composites none.
const BUFFERS: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// The kernel drivers of GPUs that render: a render node held by one of these is a GPU Mesa (or NVIDIA's own EGL)
/// draws with, and nothing is asked. Virtual GPUs (virtio, vmwgfx, qxl, bochs, simpledrm…) render only when the host
/// lends them 3D, so they are asked.
const GPU_DRIVERS: [&str; 17] = [
    "i915",
    "xe",
    "amdgpu",
    "radeon",
    "nouveau",
    "nvidia",
    "nvidia-drm",
    "msm",
    "panfrost",
    "panthor",
    "lima",
    "v3d",
    "vc4",
    "etnaviv",
    "asahi",
    "powervr",
    "tegra",
];

/// Mesa's names for the drivers that render on the CPU.
const SOFTWARE_DRIVERS: [&str; 4] = ["swrast", "kms_swrast", "llvmpipe", "softpipe"];

/// Whether WebKit composites here, as [`choose`] settled it.
static COMPOSITED: OnceLock<bool> = OnceLock::new();

/// Whether a page may ask for WebGL here, as [`choose`] settled it.
static WEBGL: OnceLock<bool> = OnceLock::new();

/// Whether a page may ask for WebGL without ending: where OpenGL starts, on a GPU or in software.
pub fn webgl() -> bool {
    WEBGL.get().copied().unwrap_or(true)
}

/// Whether a window may be clear around what its page draws: only where WebKit composites. Yes before [`choose`] has
/// run, which is only in the tests.
pub fn see_through() -> bool {
    COMPOSITED.get().copied().unwrap_or(true)
}

/// Settle what WebKit may draw with on this computer. Before any thread starts.
pub fn choose() {
    let asked = worth_asking(&render_node_drivers());
    let driver = if asked { mesa_driver() } else { None };
    let _ = COMPOSITED.set(settle(asked, driver.as_deref()));
    // Mesa's name for a driver is said by a display that started.
    let webgl = !asked || driver.is_some() || default_display_starts();
    if !webgl {
        eprintln!("intentic: OpenGL does not start here: pages have no WebGL");
    }
    let _ = WEBGL.set(webgl);
}

/// Tell WebKit to draw without compositing when this computer renders OpenGL in software, answering whether it composites.
/// Where Mesa answers nothing, WebKit is told nothing, and is taken not to: it finds no OpenGL either, and a window that is
/// plain for no reason is better than one that empties itself.
fn settle(asked: bool, driver: Option<&str>) -> bool {
    let said = |name| std::env::var_os(name);
    if let Some(told) = told(said(BUFFERS).as_deref(), said(COMPOSITING).as_deref()) {
        return told;
    }
    if !asked {
        return true;
    }
    let composited = composites(driver);
    if let (Some(driver), false) = (driver, composited) {
        eprintln!("intentic: OpenGL renders in software here (Mesa's {driver}): WebKit draws without compositing");
        std::env::set_var(COMPOSITING, "1");
    }
    composited
}

/// Whether WebKit composites, where whoever started this told it so: by [`BUFFERS`] and [`COMPOSITING`]. Pure.
fn told(buffers: Option<&OsStr>, compositing: Option<&OsStr>) -> Option<bool> {
    if buffers.is_some_and(|said| said != "0") {
        return Some(false);
    }
    compositing.map(|said| said == "0")
}

/// Whether WebKit composites with the OpenGL driver Mesa named: a GPU's, never one that renders on the CPU, nor none. Pure.
fn composites(driver: Option<&str>) -> bool {
    driver.is_some_and(|driver| !SOFTWARE_DRIVERS.contains(&driver))
}

/// Whether Mesa is worth asking, from the kernel drivers holding this computer's render nodes: not when a GPU driver
/// holds one. No render node at all is asked too (Mesa then has nothing but software). Pure.
fn worth_asking(kernel: &[String]) -> bool {
    !kernel
        .iter()
        .any(|driver| GPU_DRIVERS.contains(&driver.as_str()))
}

/// The kernel driver of each render node (`/sys/class/drm/renderD*`): the device's own (`i915`, `amdgpu`,
/// `virtio-pci`…).
fn render_node_drivers() -> Vec<String> {
    let Ok(nodes) = std::fs::read_dir("/sys/class/drm") else {
        return Vec::new();
    };
    nodes
        .flatten()
        .filter(|node| node.file_name().to_string_lossy().starts_with("renderD"))
        .filter_map(|node| std::fs::read_link(node.path().join("device/driver")).ok())
        .filter_map(|driver| {
            driver
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .collect()
}

const EGL_EXTENSIONS: i32 = 0x3055;
const EGL_PLATFORM_SURFACELESS_MESA: u32 = 0x31DD;

type GetDisplay = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type GetPlatformDisplay = unsafe extern "C" fn(u32, *mut c_void, *const isize) -> *mut c_void;
type Initialize = unsafe extern "C" fn(*mut c_void, *mut i32, *mut i32) -> u32;
type QueryString = unsafe extern "C" fn(*mut c_void, i32) -> *const c_char;
type GetProcAddress = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type Terminate = unsafe extern "C" fn(*mut c_void) -> u32;
type GetDisplayDriverName = unsafe extern "C" fn(*mut c_void) -> *const c_char;

/// The driver Mesa renders this computer's OpenGL with (`iris`, `radeonsi`, `kms_swrast`…), on the display that needs no
/// window (EGL's surfaceless platform). None where that cannot be asked: no EGL, an EGL that is not Mesa's (NVIDIA's own
/// answers without `EGL_MESA_query_driver`), or a display that does not start.
fn mesa_driver() -> Option<String> {
    // SAFETY: the EGL entry points are called with the signatures the EGL 1.5 and EGL_MESA_query_driver specifications
    // give them, on a display this function made and terminates before it returns; every string read is one EGL owns
    // and promises to keep for the display's life, copied before the display ends. The library is never unloaded,
    // since WebKit links the same one and an EGL implementation is not built to be unloaded.
    unsafe {
        let egl = libloading::Library::new("libEGL.so.1").ok()?;
        let get_display = *egl
            .get::<GetPlatformDisplay>(b"eglGetPlatformDisplay\0")
            .ok()?;
        let initialize = *egl.get::<Initialize>(b"eglInitialize\0").ok()?;
        let query_string = *egl.get::<QueryString>(b"eglQueryString\0").ok()?;
        let get_proc_address = *egl.get::<GetProcAddress>(b"eglGetProcAddress\0").ok()?;
        let terminate = *egl.get::<Terminate>(b"eglTerminate\0").ok()?;
        std::mem::forget(egl);
        let client = query_string(std::ptr::null_mut(), EGL_EXTENSIONS);
        if !has_extension(client, "EGL_MESA_platform_surfaceless") {
            return None;
        }
        let display = get_display(
            EGL_PLATFORM_SURFACELESS_MESA,
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        if display.is_null() {
            return None;
        }
        let (mut major, mut minor) = (0, 0);
        if initialize(display, &mut major, &mut minor) == 0 {
            return None;
        }
        let driver = if has_extension(
            query_string(display, EGL_EXTENSIONS),
            "EGL_MESA_query_driver",
        ) {
            let name = get_proc_address(c"eglGetDisplayDriverName".as_ptr());
            if name.is_null() {
                None
            } else {
                let name = std::mem::transmute::<*mut c_void, GetDisplayDriverName>(name);
                let driver = name(display);
                (!driver.is_null()).then(|| CStr::from_ptr(driver).to_string_lossy().into_owned())
            }
        } else {
            None
        };
        terminate(display);
        driver
    }
}

/// Whether the display WebKit falls back to, EGL's default one, starts: where it does not, a page asking for WebGL ends.
fn default_display_starts() -> bool {
    // SAFETY: as in `mesa_driver`: EGL 1.5's own signatures, on a display started and ended here.
    unsafe {
        let Ok(egl) = libloading::Library::new("libEGL.so.1") else {
            return false;
        };
        let (Ok(get_display), Ok(initialize), Ok(terminate)) = (
            egl.get::<GetDisplay>(b"eglGetDisplay\0"),
            egl.get::<Initialize>(b"eglInitialize\0"),
            egl.get::<Terminate>(b"eglTerminate\0"),
        ) else {
            return false;
        };
        let (get_display, initialize, terminate) = (*get_display, *initialize, *terminate);
        std::mem::forget(egl);
        let display = get_display(std::ptr::null_mut());
        if display.is_null() {
            return false;
        }
        let (mut major, mut minor) = (0, 0);
        let started = initialize(display, &mut major, &mut minor) != 0;
        if started {
            terminate(display);
        }
        started
    }
}

/// Whether the space-separated extension list at `list` (null: none) names `extension`.
///
/// # Safety
/// `list` is null or a NUL-terminated string that outlives the call.
unsafe fn has_extension(list: *const c_char, extension: &str) -> bool {
    !list.is_null() && names_extension(&CStr::from_ptr(list).to_string_lossy(), extension)
}

/// Whether the space-separated `list` names `extension`, whole. Pure.
fn names_extension(list: &str, extension: &str) -> bool {
    list.split_ascii_whitespace().any(|name| name == extension)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drivers(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn webkit_without_its_buffers_composites_nothing_whatever_else_it_is_told() {
        let of = |buffers: Option<&str>, compositing: Option<&str>| {
            told(buffers.map(OsStr::new), compositing.map(OsStr::new))
        };
        assert_eq!(of(None, None), None);
        assert_eq!(of(Some("1"), None), Some(false), "NVIDIA's own driver");
        assert_eq!(of(Some("1"), Some("0")), Some(false));
        assert_eq!(of(Some("0"), None), None);
        assert_eq!(of(None, Some("0")), Some(true));
        assert_eq!(of(None, Some("1")), Some(false));
    }

    #[test]
    fn a_gpu_is_never_asked_and_a_virtual_or_missing_one_is() {
        assert!(!worth_asking(&drivers(&["i915"])));
        assert!(
            !worth_asking(&drivers(&["virtio-pci", "amdgpu"])),
            "a laptop's dock or a passed-through GPU"
        );
        assert!(
            !worth_asking(&drivers(&["nvidia"])),
            "NVIDIA's own driver, which Mesa does not know"
        );
        assert!(
            worth_asking(&drivers(&["virtio-pci"])),
            "a VM's GPU, 3D or not as its host decides"
        );
        assert!(worth_asking(&drivers(&["vmwgfx"])));
        assert!(worth_asking(&[]), "no render node at all");
    }

    #[test]
    fn webkit_composites_on_a_gpu_alone() {
        assert!(composites(Some("virgl")), "a VM lent its host's 3D");
        assert!(!composites(Some("llvmpipe")));
        assert!(!composites(Some("kms_swrast")));
        assert!(!composites(None), "no OpenGL at all");
    }

    #[test]
    fn an_extension_is_named_whole() {
        assert!(names_extension(
            "EGL_KHR_a EGL_MESA_query_driver EGL_KHR_b",
            "EGL_MESA_query_driver"
        ));
        assert!(!names_extension(
            "EGL_MESA_query_driver_x",
            "EGL_MESA_query_driver"
        ));
        assert!(!names_extension("", "EGL_MESA_query_driver"));
    }
}
