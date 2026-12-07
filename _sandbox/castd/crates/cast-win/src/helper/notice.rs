//! The notice that someone is connected, on the secure desktop. remoted's own notice lives on the person's desktop;
//! while a sign-in screen, a UAC prompt or Ctrl+Alt+Del takes input instead, the person at the computer would not see
//! it, so the helper (which may draw there, as SYSTEM) puts a strip at the top of the primary monitor while any monitor
//! is duplicated for a viewer and the input desktop is not the person's own.
//!
//! A window belongs to the desktop its thread is on, and a thread with a window cannot move to another desktop, so
//! each showing is a thread of its own: it moves to the input desktop, draws, and ends (its window with it) when the
//! notice should go or the desktop changes.

use cast_core::wake::{Bell, Wake};
use std::os::windows::io::AsRawHandle;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use windows::Win32::Foundation::{COLORREF, HANDLE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateSolidBrush, DT_CENTER, DT_SINGLELINE, DT_VCENTER, DeleteObject, DrawTextW,
    EndPaint, FillRect, PAINTSTRUCT, SetBkMode, SetTextColor, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS, OpenInputDesktop, SetThreadDesktop,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetSystemMetrics, MSG,
    MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, PM_REMOVE, PeekMessageW, QS_ALLINPUT,
    RegisterClassW, SM_CXSCREEN, SW_SHOWNOACTIVATE, ShowWindow, TranslateMessage, WINDOW_EX_STYLE,
    WM_PAINT, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};
use windows::core::w;

const TEXT: &str = "Someone is connected to this computer through Intentic and can see this screen";

/// Rung by [`changed`]: the count of duplicated monitors moved.
static WATCHED: LazyLock<Bell> = LazyLock::new(Bell::default);

/// The count `spawn` watches went up or down: its thread looks again at once.
pub fn changed() {
    WATCHED.ring();
}

/// A showing's end: the flag, and the event that wakes its window's thread from waiting on messages.
struct Stop {
    flag: AtomicBool,
    wake: Wake,
}

impl Stop {
    fn set(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.wake.signal();
    }
}

/// Watches `watched` (how many monitors are duplicated, its changes said by [`changed`]) and the input desktop for the
/// process's life, showing the notice on a secure desktop while it is above zero.
pub fn spawn(watched: Arc<AtomicUsize>) {
    let started = std::thread::Builder::new()
        .name("notice".into())
        .spawn(move || {
            let mut showing: Option<(String, Arc<Stop>)> = None;
            let count = || watched.load(Ordering::Relaxed);
            // allow(product-polling): Windows tells this thread nothing when the input desktop switches (a sign-in
            // screen, a UAC prompt), so it is asked every 500 ms, and only while a monitor is duplicated for a viewer;
            // with none the thread sleeps until one is (`changed`).
            loop {
                let desktop = crate::input_desktop_name();
                let want = watched.load(Ordering::Relaxed) > 0
                    && desktop
                        .as_deref()
                        .is_some_and(|d| !d.eq_ignore_ascii_case("Default"));
                let same = matches!((&showing, &desktop), (Some((on, _)), Some(d)) if on == d);
                if (!want || !same)
                    && let Some((_, stop)) = showing.take()
                {
                    stop.set();
                }
                if want && showing.is_none() {
                    match Wake::new() {
                        Ok(wake) => {
                            let stop = Arc::new(Stop {
                                flag: AtomicBool::new(false),
                                wake,
                            });
                            let flag = stop.clone();
                            if std::thread::Builder::new()
                                .name("notice-window".into())
                                .spawn(move || show(&flag))
                                .is_ok()
                            {
                                showing = Some((desktop.unwrap_or_default(), stop));
                            }
                        }
                        Err(e) => log::warn!("no notice on the secure desktop now: {e}"),
                    }
                }
                let now = count();
                if now == 0 {
                    // Nothing duplicated: nothing to show until a monitor is.
                    WATCHED.wait_until(None, || count() > 0);
                } else {
                    // The input desktop again in half a second, or at once when the count moves.
                    WATCHED.wait_until(Some(Duration::from_millis(500)), || count() != now);
                }
            }
        });
    if let Err(e) = started {
        log::warn!("no notice on the secure desktop: {e}");
    }
}

/// Moves this thread to the input desktop and keeps the strip there until `stop`.
fn show(stop: &Stop) {
    extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if msg == WM_PAINT {
            let mut ps = PAINTSTRUCT::default();
            // SAFETY: painting this window between BeginPaint and EndPaint; the brush is freed after use.
            unsafe {
                let dc = BeginPaint(hwnd, &mut ps);
                let mut r: RECT = ps.rcPaint;
                let brush = CreateSolidBrush(COLORREF(0x0020_2020));
                FillRect(dc, &r, brush);
                let _ = DeleteObject(brush.into());
                SetBkMode(dc, TRANSPARENT);
                SetTextColor(dc, COLORREF(0x00ff_ffff));
                let mut text = crate::displays::wide(TEXT);
                text.pop();
                DrawTextW(
                    dc,
                    &mut text,
                    &mut r,
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                );
                let _ = EndPaint(hwnd, &ps);
            }
            return LRESULT(0);
        }
        // SAFETY: the default handling of a window this thread made.
        unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
    }
    // GENERIC_ALL: this thread draws there.
    // SAFETY: the input desktop, set as this thread's before it makes any window; closed when the thread is done.
    let Ok(desk) = (unsafe {
        OpenInputDesktop(
            DESKTOP_CONTROL_FLAGS(0),
            false,
            DESKTOP_ACCESS_FLAGS(0x1000_0000),
        )
    }) else {
        return;
    };
    // SAFETY: as above.
    if unsafe { SetThreadDesktop(desk) }.is_err() {
        // SAFETY: the handle opened above.
        let _ = unsafe { CloseDesktop(desk) };
        return;
    }
    // SAFETY: a window class (registered once per desktop; a second registration fails harmlessly) and a popup window
    // of this thread, destroyed before it returns.
    unsafe {
        let inst = GetModuleHandleW(None).unwrap_or_default();
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: inst.into(),
            lpszClassName: w!("intentic-remote-notice"),
            ..Default::default()
        };
        RegisterClassW(&class);
        let width = 900.min(GetSystemMetrics(SM_CXSCREEN));
        let left = (GetSystemMetrics(SM_CXSCREEN) - width) / 2;
        let ex: WINDOW_EX_STYLE = WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        let Ok(hwnd) = CreateWindowExW(
            ex,
            w!("intentic-remote-notice"),
            w!("Intentic"),
            WS_POPUP,
            left,
            0,
            width,
            40,
            None,
            None,
            Some(inst.into()),
            None,
        ) else {
            let _ = CloseDesktop(desk);
            return;
        };
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let mut msg = MSG::default();
        let ended = [HANDLE(stop.wake.waitable().as_raw_handle())];
        while !stop.flag.load(Ordering::SeqCst) {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            // Until a message (a repaint) comes or the notice should go.
            let _ = MsgWaitForMultipleObjectsEx(
                Some(&ended),
                u32::MAX,
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            );
        }
        let _ = DestroyWindow(hwnd);
        let _ = CloseDesktop(desk);
    }
}
