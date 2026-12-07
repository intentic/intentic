//! `intentic-remoted desktop-helper`: the process the service starts as SYSTEM in the console session. It reads its
//! configuration from stdin (and ends when stdin does), listens on `\\.\pipe\intentic-remoted-desktop-<session>` for
//! the person's remoted, and serves each connection with cast-win's helper; on
//! `\\.\pipe\intentic-remoted-admin-<session>` it serves administrator runs (`admin`), with the same checks.

use super::launch::HelperConfig;
use super::pipe_name;
use cast_win::helper::pipe::{self, Pipe};
use cast_win::helper::serve::{self, Options};
use std::io::{BufRead, Write};
use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::time::Duration;

pub fn main() -> i32 {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line).is_err() {
        return 2;
    }
    let config: HelperConfig = match serde_json::from_str(&line) {
        Ok(c) => c,
        Err(e) => {
            log::error!("the service's configuration does not parse: {e}");
            return 2;
        }
    };
    // The service holds stdin: when it goes, so does the helper.
    std::thread::spawn(|| {
        let mut rest = String::new();
        while std::io::stdin()
            .lock()
            .read_line(&mut rest)
            .is_ok_and(|n| n > 0)
        {
            rest.clear();
        }
        std::process::exit(0);
    });
    cast_win::init_process();
    let session = pipe::process_session(std::process::id()).unwrap_or(0);
    let out = Arc::new(parking_lot::Mutex::new(std::io::stdout()));
    let say = {
        let out = out.clone();
        move |message: serde_json::Value| {
            let mut out = out.lock();
            let _ = writeln!(out, "{message}");
            let _ = out.flush();
        }
    };
    // Which desktop takes input, for the service's state (and so `service status` and remoted's `/info`).
    {
        let say = say.clone();
        std::thread::spawn(move || desktop::follow(Box::new(say)));
    }
    // Administrator runs: their own pipe and thread, the same access list, client check and secret, and each run checked
    // against the sandbox's grant.
    {
        let admin = super::admin::Serving {
            session,
            user_sid: config.user_sid.clone(),
            clients: config.clients.clone(),
            secret: config.secret.clone(),
            version: config.version.clone(),
            grants: crate::service::admin::Grants::new(
                config.admin_keys.clone(),
                config.admin_keys_pq.clone(),
            ),
        };
        if let Err(e) = std::thread::Builder::new()
            .name("admin-runs".into())
            .spawn(move || super::admin::serve(admin))
        {
            log::error!("administrator runs are not served: {e}");
        }
    }
    let watched = Arc::new(AtomicUsize::new(0));
    cast_win::helper::notice::spawn(watched.clone());
    let options = Arc::new(Options {
        secret: config.secret.clone(),
        version: config.version.clone(),
        sas: {
            let say = say.clone();
            Arc::new(move || say(serde_json::json!({ "sas": true })))
        },
        watched,
        uninstall: {
            let say = say.clone();
            Arc::new(move || say(serde_json::json!({ "uninstall": true })))
        },
    });
    let name = pipe_name(session);
    // SYSTEM, and the user the service was installed for; nobody else may even open it.
    let sddl = format!("D:P(A;;GA;;;SY)(A;;GRGW;;;{})", config.user_sid);
    log::info!("helper in session {session} listening on {name}");
    let mut first = true;
    // allow(product-polling): blocks on a client's connect; it pauses only after the pipe could not be made, a retry
    // after a failure.
    loop {
        let server = match Pipe::create(&name, &sddl, first) {
            Ok(p) => p,
            Err(e) => {
                log::error!("{e}");
                if first {
                    // Someone else holds the name: never serve under it.
                    return 1;
                }
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }
        };
        first = false;
        if let Err(e) = server.accept() {
            log::warn!("{name}: {e}");
            continue;
        }
        let Some(peer) = server.peer_pid() else {
            continue;
        };
        if let Err(why) = check(peer, session, &config.clients) {
            log::warn!("refused process {peer}: {why}");
            continue;
        }
        log::info!("process {peer} connected");
        let options = options.clone();
        std::thread::spawn(move || {
            if let Err(e) = serve::serve(Arc::new(server), peer, &options) {
                log::warn!("process {peer}: {e}");
            }
        });
    }
}

/// A client is the person's remoted: in this session, running from a path the service was installed for.
pub(super) fn check(peer: u32, session: u32, clients: &[std::path::PathBuf]) -> Result<(), String> {
    let theirs = pipe::process_session(peer).ok_or("its session is unknown")?;
    if theirs != session {
        return Err(format!("it is in session {theirs}, not {session}"));
    }
    let image = pipe::process_image(peer).ok_or("its image is unknown")?;
    if !clients.iter().any(|c| pipe::same_path(&image, c)) {
        return Err(format!(
            "it runs {}, which the service was not installed for",
            image.display()
        ));
    }
    Ok(())
}

/// Which desktop takes input, told to the service as it changes: Windows says each switch of the input desktop
/// (`EVENT_SYSTEM_DESKTOPSWITCH`, a WinEvent delivered while this thread waits for messages), the name is read then and
/// once more a moment later, in case the event came before the switch was done. Where no hook can be set, the old look
/// every half second.
mod desktop {
    use std::cell::RefCell;
    use std::time::Duration;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
    use windows::Win32::UI::WindowsAndMessaging::{
        EVENT_SYSTEM_DESKTOPSWITCH, GetMessageW, KillTimer, MSG, SetTimer, WINEVENT_OUTOFCONTEXT,
        WM_TIMER,
    };

    type Say = Box<dyn Fn(serde_json::Value) + Send>;

    /// The name said last, and how to say the next.
    struct Following {
        say: Say,
        last: Option<Option<String>>,
        /// The one-shot timer for the second look, while one is set.
        again: usize,
    }

    thread_local! {
        static FOLLOWING: RefCell<Option<Following>> = const { RefCell::new(None) };
    }

    /// How long after a switch the name is read once more.
    const AGAIN_AFTER: Duration = Duration::from_millis(300);

    fn look() {
        FOLLOWING.with_borrow_mut(|following| {
            if let Some(following) = following {
                let now = cast_win::input_desktop_name();
                if following.last.as_ref() != Some(&now) {
                    (following.say)(serde_json::json!({ "desktop": now }));
                    following.last = Some(now);
                }
            }
        });
    }

    unsafe extern "system" fn switched(
        _hook: HWINEVENTHOOK,
        _event: u32,
        _window: HWND,
        _object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        look();
        FOLLOWING.with_borrow_mut(|following| {
            if let Some(following) = following
                && following.again == 0
            {
                // SAFETY: a thread timer (no window), killed when it fires.
                following.again =
                    unsafe { SetTimer(None, 0, AGAIN_AFTER.as_millis() as u32, None) };
            }
        });
    }

    /// Runs on its own thread for the helper's life.
    pub fn follow(say: Say) {
        FOLLOWING.set(Some(Following {
            say,
            last: None,
            again: 0,
        }));
        look();
        // SAFETY: an out-of-context hook for one event, its callback a function that lives for the process.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_DESKTOPSWITCH,
                EVENT_SYSTEM_DESKTOPSWITCH,
                None,
                Some(switched),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        };
        if hook.is_invalid() {
            log::warn!(
                "the input desktop is not told by Windows here ({}); looked at every half second",
                std::io::Error::last_os_error()
            );
            // allow(product-polling): only where Windows refused the desktop switch hook.
            loop {
                std::thread::sleep(Duration::from_millis(500));
                look();
            }
        }
        let mut message = MSG::default();
        // The hook's callback runs inside GetMessageW; the only message this thread gets is the second look's timer.
        // SAFETY: a message struct for this thread's own queue.
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
            if message.message == WM_TIMER {
                FOLLOWING.with_borrow_mut(|following| {
                    if let Some(following) = following
                        && following.again != 0
                    {
                        // SAFETY: the thread timer set in `switched`.
                        let _ = unsafe { KillTimer(None, following.again) };
                        following.again = 0;
                    }
                });
                look();
            }
        }
        // SAFETY: the hook set above.
        let _ = unsafe { UnhookWinEvent(hook) };
    }
}
