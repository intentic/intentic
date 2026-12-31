//! INTENTIC BROWSER'S WINDOWS, ON OUR OWN ENGINE (2026-12-25). The app (`_editor/desktop-app`) starts this program,
//! tells it what to show over a socket (wire.rs) and hears what happens; the tabs, the history, what is allowed and what is
//! blocked are all the app's. It is a program of its own because the engine draws whole windows, and on Wayland no
//! other program's window can hold a page of its.
//!
//! The same file is run again by the engine for each of its own processes, a page's among them.

mod asks;
mod assets;
mod client;
mod decoder;
mod fetches;
mod menu;
mod picks;
mod popup;
mod prints;
mod processes;
mod profiles;
mod shades;
mod strays;
mod ui;
mod windows;
mod wire;

use cef::args::Args;
use cef::*;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;
use ui::on_ui;
use wire::{Order, Word, say};

/// The name the system knows the windows by (`--name`): the app's own, or one apart on Intentic OS.
static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Says which program of the system's a window belongs to, for its icon and its place in the bar.
fn name_window(properties: Option<&mut LinuxWindowProperties>) -> i32 {
    let (Some(properties), Some(name)) = (properties, NAME.get()) else {
        return 0;
    };
    let name = || ui::given(name);
    properties.wayland_app_id = name();
    properties.wm_class_class = name();
    properties.wm_class_name = name();
    1
}

wrap_app! {
    struct Engine;

    impl App {
        fn on_before_command_line_processing(&self, process_type: Option<&CefString>, command_line: Option<&mut CommandLine>) {
            let (true, Some(line)) = (ui::lent(process_type).is_empty(), command_line) else {
                return;
            };
            for (switch, value) in switches() {
                let is_list = switch.ends_with("-features");
                let switch = CefString::from(switch);
                let is_said = line.has_switch(Some(&switch)) == 1;
                let said = is_said.then(|| ui::text(&line.switch_value(Some(&switch))));
                let value = match (said, value) {
                    // Added to, for the engine comes with a list of its own, and of two it reads only the last.
                    (Some(said), Some(ours)) if is_list => Some(format!("{said},{ours}")),
                    (Some(_), _) => continue,
                    (None, ours) => ours,
                };
                match value {
                    Some(value) => line.append_switch_with_value(Some(&switch), Some(&CefString::from(value.as_str()))),
                    None => line.append_switch(Some(&switch)),
                }
            }
        }

        fn on_register_custom_schemes(&self, registrar: Option<&mut SchemeRegistrar>) {
            assets::register(registrar);
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(Starts::new())
        }
    }
}

/// The engine's own switches, but for what the person's launch says otherwise.
fn switches() -> Vec<(&'static str, Option<String>)> {
    let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|display| !display.is_empty());
    let screen = if is_wayland { "wayland" } else { "x11" };
    let mut switches = vec![
        ("ozone-platform", Some(screen.to_string())),
        // The one the app draws with, and whose sheet it says its colours in (shades.rs); a desktop may prefer GTK 4.
        ("gtk-version", Some("3".to_string())),
        // A page that waits behind the one before it has to draw, or it would never be seen.
        ("disable-backgrounding-occluded-windows", None),
        // A site that wants a name and a password is asked about by the app, and by no window of Chrome's.
        ("disable-chrome-login-prompt", None),
        // H.264 is Cisco's decoder's, whose licence Cisco pays, or nobody's: the graphics chip's comes with none.
        ("disable_accelerated_h264_decode", None),
        // Its folder is the person's alone to read, as WebKit's is; the system's keyring would ask for a password first.
        ("password-store", Some("basic".to_string())),
        ("enable-features", Some(format!("{BOUND_SESSIONS},{RESTS}"))),
        (
            "disable-features",
            Some(format!(
                "{OWN_TILL},{OWN_SIGN_IN},{NO_WAY_BACK},{ASKS_GOOGLE},{HANGS_UP}"
            )),
        ),
    ];
    let mut unoffered = format!("{OWN_MODELS},{AD_AUCTIONS},{OWN_EARS},{ANY_WINDOW}");
    if picks::are_by_the_app() {
        unoffered = format!("{unoffered},{WRITES}");
    }
    switches.push(("disable-blink-features", Some(unoffered)));
    switches
}

/// A site that keeps a file of the person's open and writes to it (`showSaveFilePicker` and its like) would write to what no
/// one else sees, where the files are picked in the app. Without it a site does as in Firefox: it takes a copy, and
/// downloads one.
const WRITES: &str = "FileSystemAccessLocal";

/// What a page asks Google's own language models with, on this computer (`LanguageModel`, `Summarizer`, `Translator`,
/// `LanguageDetector`): one press anywhere in a page let it fetch 2.4 GB of them, with nobody asked (2026-12-28). Without it
/// a page does as in Firefox.
const OWN_MODELS: &str = "AIPromptAPI,AISummarizationAPI,LanguageDetectionAPI,TranslationAPI";

/// What an advertiser remembers a person by in the browser itself, whatever cookies are kept out, and bids for them with
/// (Protected Audience, Topics, Attribution Reporting), and the frames such an ad is shown in. Google gave it up in 2025.
const AD_AUCTIONS: &str = "Fledge,AdInterestGroupAPI,TopicsAPI,AttributionReporting,FencedFrames";

/// Speech is written down by Google's servers, which take it from Chrome alone: a page was told it could listen, and then
/// refused, so its microphone did nothing. A page could have a model of Google's fetched for it instead, with nobody asked.
/// Without either a page does as in Firefox, and shows none. It goes by two names.
const OWN_EARS: &str = "ScriptedSpeechRecognition,UnprefixedSpeechRecognition";

/// A page may have a window of its own over every other, with anything in it (`documentPictureInPicture`). Chromium makes that
/// one out of a window of Chrome's, and there is none here: a page was told it could, and then refused each time
/// (2026-12-29). Without it a call or a player does as in Firefox: it has the engine's window for a video, which works.
const ANY_WINDOW: &str = "DocumentPictureInPictureAPI";

/// What asks Google something at every start, for parts of Chrome no window here has: whether its address bar may offer AI
/// Mode, what time it is, and what its translation bar orders languages by.
const ASKS_GOOGLE: &str = "AimEnabled,AimServerEligibilityEnabled,NetworkTimeServiceQuerying,TranslateRankerQuery,TranslateRankerEnforcement";

/// The window Chromium pays in by itself (the Payment Request API) comes up only over a tab of Chrome's own, which no page
/// here is: a page was told it could pay that way, and then refused, so Google Pay's button did nothing (2026-12-27).
/// Without it a shop does as in Firefox: Google Pay opens a window of its own, which the app allows as it does a sign-in's.
const OWN_TILL: &str = "WebPayments";

/// Nor does what Chromium asks "Continue as Ada?" in (FedCM), which Google, Microsoft and others sign in with: the page was
/// told it could, and then heard nothing for up to a minute. Without it a site does as in Firefox and Safari, and its button
/// opens a sign-in window. The switch Chromium has for drawing that question oneself says yes to it wherever nobody listens
/// (a frame of another site's), which would tell any page who is signed in.
const OWN_SIGN_IN: &str = "FedCm";

/// An `http://` address is tried as `https://` first, and gone to as it is where that does not answer within three seconds.
/// Not one typed without either, which Chromium takes every address it is sent to for: that one ends on an error, and is
/// tried again and again. The app says `http://` only where the person did.
const NO_WAY_BACK: &str = "HttpsUpgradesTypedSchemelessNavigationNoTimeoutFallback";

/// A site may tie its sign-in to a key of this browser's (Device Bound Session Credentials), so that a cookie copied from
/// here is worth nothing once it runs out. On Linux Chromium leaves that off, having no hardware there to keep the key in.
/// Here the key is in the profile's folder, beside the cookies: whoever copies the whole folder has it too.
const BOUND_SESSIONS: &str =
    "DeviceBoundSessions,EnableBoundSessionCredentialsSoftwareKeysForManualTesting";

/// A page behind others stops altogether, but for five seconds of every minute, where eight were in front since (the strip
/// of each window is one of them): it woke once a second for as long as it was there. Never one that is heard, holds a call,
/// a camera or a lock, or may notify, which Chromium knows by itself. Whoever asks such a page something wakes it first
/// (`engine/protocol.rs` in the app), and a page of the app's own holds a lock.
const RESTS: &str = "InfiniteTabsFreezing:num_protected_tabs/8";

/// Chromium hangs up a page's line to its site (WebSocket) as the page stops, for all that it goes on a minute later: of
/// seven chats behind others five were cut off within 42 seconds (2026-12-29). Without it the line stays, and what came
/// over it is read when the page is on again. An engine of ours does not stop a page with such a line at all
/// (patches/0005), and hears of the line only with this off.
const HANGS_UP: &str = "DisconnectWebSocketOnBFCache";

wrap_browser_process_handler! {
    struct Starts;

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            say(Word::Up { chromium: chromium(), speaks: wire::SPEAKS });
            // The profile of nearly every page, so the first is not waited for.
            profiles::with(wire::Profile::Web, |_| ());
            decoder::fetch(&profiles::home());
        }

        fn default_client(&self) -> Option<Client> {
            Some(strays::Strays::new())
        }
    }
}

unsafe extern "C" {
    // The bindings leave it out.
    fn cef_version_info(entry: i32) -> i32;
}

fn chromium() -> String {
    // SAFETY: a plain question with a number for an argument (4 to 7 are Chromium's version).
    let part = |entry| unsafe { cef_version_info(entry) };
    format!("{}.{}.{}.{}", part(4), part(5), part(6), part(7))
}

fn value(name: &str) -> Option<String> {
    let start = format!("--{name}=");
    std::env::args().find_map(|arg| arg.strip_prefix(&start).map(str::to_string))
}

/// The languages the person reads, as the system has them: `pl_PL.UTF-8` and the like. Pure.
fn languages(said: &[Option<String>]) -> Vec<String> {
    let mut languages: Vec<String> = Vec::new();
    let said = said.iter().flatten().flat_map(|said| said.split(':'));
    for one in said {
        let one = one.split(['.', '@']).next().unwrap_or_default();
        if matches!(one, "" | "C" | "POSIX") {
            continue;
        }
        let whole = one.replace('_', "-");
        let alone = whole.split('-').next().unwrap_or_default().to_string();
        for one in [whole, alone] {
            if !languages.contains(&one) {
                languages.push(one);
            }
        }
    }
    for one in ["en-US", "en"] {
        if !languages.iter().any(|there| there == one) {
            languages.push(one.to_string());
        }
    }
    languages
}

/// The first of `languages` the engine is written in. Pure but for `is_there`.
fn written_in(languages: &[String], is_there: impl Fn(&str) -> bool) -> String {
    let found = languages.iter().find(|one| is_there(one));
    found.map_or_else(|| "en-US".to_string(), Clone::clone)
}

/// The folder of the engine this runs on: where its library was loaded from, and all it reads lies beside that.
fn engine() -> PathBuf {
    // SAFETY: four addresses, for which nothing is what none is.
    let mut from: libc::Dl_info = unsafe { std::mem::zeroed() };
    let asked: *const () = cef_version_info as *const ();
    // SAFETY: asks what `asked` is in, and is given room for the answer.
    let is_known = unsafe { libc::dladdr(asked.cast(), &raw mut from) } != 0;
    if !is_known || from.dli_fname.is_null() {
        return PathBuf::new();
    }
    // SAFETY: the loader's own copy of the library's path, which stays for as long as the library is loaded.
    let library = unsafe { std::ffi::CStr::from_ptr(from.dli_fname) };
    let library = Path::new(std::ffi::OsStr::from_bytes(library.to_bytes()));
    library.parent().map(Path::to_path_buf).unwrap_or_default()
}

fn settings(home: &Path) -> Settings {
    let path = |path: &Path| CefString::from(path.to_string_lossy().as_ref());
    let said = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"].map(|name| std::env::var(name).ok());
    let languages = languages(&said);
    let locale = written_in(&languages, |one| {
        engine().join("locales").join(format!("{one}.pak")).exists()
    });
    Settings {
        root_cache_path: path(home),
        cache_path: path(&home.join("app")),
        locale: CefString::from(locale.as_str()),
        accept_language_list: CefString::from(languages.join(",").as_str()),
        log_file: path(&home.join("engine.log")),
        log_severity: LogSeverity::WARNING,
        // White, as every browser's page is until it says otherwise.
        background_color: 0xFFFF_FFFF,
        ..Default::default()
    }
}

/// How long the one before may take to write down what its pages keep, on a disk that is busy: less than the app gives
/// this one to come up.
const LEAVES_WITHIN: Duration = Duration::from_secs(12);

/// Takes `home` for this process, waiting for one that still has it. In a container no other's number says anything, for
/// each has numbers of its own, and one that ends there is still writing: what they share is the folder. One that stays
/// for longer is not waited for, and this one has the folder from when it ends.
fn take(home: &Path, within: Duration) -> std::io::Result<std::fs::File> {
    std::fs::create_dir_all(home)?;
    let mark = std::fs::File::create(home.join("taken"))?;
    if mark.try_lock().is_err() {
        // The system says when it is free, and to a wait without an end only.
        let waiting = mark.try_clone()?;
        let (say, said) = std::sync::mpsc::channel();
        std::thread::spawn(move || say.send(waiting.lock()));
        let _ = said.recv_timeout(within);
    }
    Ok(mark)
}

/// The one of the same home that still runs, which the engine marks with a link to its host and process. One made before
/// [`take`] is told by nothing else.
fn holder(home: &Path) -> Option<OwnedFd> {
    let mark = std::fs::read_link(home.join("SingletonLock")).ok()?;
    let process: libc::pid_t = mark.to_str()?.rsplit_once('-')?.1.parse().ok()?;
    // Of a container's processes, this one most often has the number the one before had in its own.
    if u32::try_from(process) == Ok(std::process::id()) {
        return None;
    }
    // SAFETY: a question with two numbers, answered with a descriptor of this process's own or with none.
    let held = unsafe { libc::syscall(libc::SYS_pidfd_open, process, 0) };
    let held = RawFd::try_from(held).ok().filter(|held| *held >= 0)?;
    // SAFETY: it was opened just now, for this alone.
    let held = unsafe { OwnedFd::from_raw_fd(held) };
    // Read once it is held: the mark of one that crashed stays, and its number may be another program's by now.
    let said = std::fs::read(format!("/proc/{process}/cmdline")).ok()?;
    let ours = format!("--home={}", home.display());
    let is_ours = said
        .split(|byte| *byte == 0)
        .any(|arg| arg == ours.as_bytes());
    is_ours.then_some(held)
}

/// Whether `process` ended, waited for no longer than `within`.
fn ends(process: &OwnedFd, within: Duration) -> bool {
    let mut asked = libc::pollfd {
        fd: process.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    let within = i32::try_from(within.as_millis()).unwrap_or(i32::MAX);
    // SAFETY: one descriptor, open for as long as this is asked.
    unsafe { libc::poll(&raw mut asked, 1, within) == 1 }
}

/// Has no process of the engine's write its memory down when it crashes. One that does is there until that is done, and only
/// then does the window hear of a page's crash: a page has a terabyte and a half of addresses, which took 35 to 64 seconds
/// to go through on Linux 7.0 with systemd's collector, and 2 on 6.8 (Ubuntu 24.04, 2026-12-26).
fn leave_no_dumps() {
    let mut dumps = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: it is given room for the answer.
    if unsafe { libc::getrlimit(libc::RLIMIT_CORE, &raw mut dumps) } != 0 {
        return;
    }
    // To Linux one byte says none at all, where a limit of nothing still starts what collects them (fs/coredump.c).
    dumps.rlim_cur = 1.min(dumps.rlim_max);
    // SAFETY: a limit of this process's own, which those it starts take over.
    unsafe { libc::setrlimit(libc::RLIMIT_CORE, &raw const dumps) };
}

fn main() -> std::process::ExitCode {
    leave_no_dumps();
    // The engine is asked for the version of its interface this was made on, before anything else of it.
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    let mut app = Engine::new();
    let code = execute_process(
        Some(&processes::arguments()),
        Some(&mut app),
        std::ptr::null_mut(),
    );
    if code >= 0 {
        return exit(code);
    }
    let (Some(wire), Some(home)) = (
        value("wire").and_then(|fd| fd.parse::<RawFd>().ok()),
        value("home"),
    ) else {
        eprintln!("intentic-browser: started by Intentic, never by itself");
        return exit(2);
    };
    processes::make_room();
    if let Some(name) = value("name") {
        let _ = NAME.set(name);
    }
    if std::env::args().any(|arg| arg == "--picks") {
        picks::by_the_app();
    }
    let Ok(socket) = taken(wire) else {
        return exit(2);
    };
    let Ok(words) = socket.try_clone() else {
        return exit(2);
    };
    wire::say_to(words);
    let home = PathBuf::from(home);
    // The app is started again sooner than its engine has ended.
    let _taken = take(&home, LEAVES_WITHIN);
    if let Some(before) = holder(&home) {
        ends(&before, LEAVES_WITHIN);
    }
    profiles::at(home.clone());
    // A copy: this one goes on being called what it was started as.
    let args = Args::new();
    if initialize(
        Some(args.as_main_args()),
        Some(&settings(&home)),
        Some(&mut app),
        std::ptr::null_mut(),
    ) != 1
    {
        // Another of the same home runs, or the engine cannot start here, which its own log says.
        return exit(get_exit_code().max(1));
    }
    std::thread::spawn(move || {
        hear(socket);
        on_ui(windows::end);
    });
    run_message_loop();
    profiles::ends();
    shutdown();
    profiles::ended();
    exit(0)
}

/// The app's end of the wire, handed over as the descriptor `wire`: as one of this process's alone, since a page's has no
/// business with the app. The number it came as is left on nothing, for it may be that of the standard input.
fn taken(wire: RawFd) -> std::io::Result<UnixStream> {
    // SAFETY: the app hands over this one descriptor, for this program to own.
    let given = unsafe { UnixStream::from_raw_fd(wire) };
    let socket = given.try_clone()?;
    if wire <= 2 {
        let nothing = std::fs::File::open("/dev/null")?;
        // SAFETY: both are open, and the second is let go of by this as it is by being dropped.
        unsafe { libc::dup2(nothing.as_raw_fd(), wire) };
        // It stands for nothing now, and has to go on doing so.
        std::mem::forget(given);
    }
    Ok(socket)
}

fn exit(code: i32) -> std::process::ExitCode {
    std::process::ExitCode::from(u8::try_from(code).unwrap_or(1))
}

/// Does what the app says, until it says no more or is gone.
fn hear(mut socket: UnixStream) {
    while let Ok(Some((line, bytes))) = wire::read(&mut socket) {
        match serde_json::from_slice::<Order>(&line) {
            Ok(Order::Quit) => return,
            // What it answers may be waited for by the engine's own thread.
            Ok(Order::Answer { ask, reply }) => asks::answered(ask, reply, bytes),
            Ok(order) => on_ui(move || carry_out(order, &bytes)),
            Err(error) => eprintln!("intentic-browser: an order that is none: {error}"),
        }
    }
}

fn carry_out(order: Order, bytes: &[u8]) {
    match order {
        Order::Open {
            window: label,
            url,
            title,
            area,
            maximized,
            ground,
        } => {
            windows::open(windows::Made {
                label,
                url,
                title,
                area,
                maximized,
                ground,
            });
        }
        Order::Show { window, quiet } => windows::show(&window, quiet),
        Order::Focus { window } => windows::focus(&window),
        Order::Close { window } => {
            if let Some(window) = windows::window(&window) {
                window.close();
            }
        }
        Order::Minimize { window } => {
            if let Some(window) = windows::window(&window) {
                window.minimize();
            }
        }
        Order::Maximize { window, on } => windows::maximize(&window, on),
        Order::Fullscreen { window, on } => windows::fullscreen(&window, on),
        Order::Title { window, title } => {
            if let Some(window) = windows::window(&window) {
                window.set_title(Some(&CefString::from(title.as_str())));
            }
        }
        Order::Tell { window, script } => windows::with_own(&window, move |browser| {
            if let Some(frame) = browser.main_frame() {
                frame.execute_java_script(Some(&CefString::from(script.as_str())), None, 0);
            }
        }),
        Order::Keyboard { window } => windows::keyboard(&window),
        Order::Lay {
            window,
            panes,
            keep,
            cuts,
        } => windows::laid(&window, panes, keep, cuts),
        Order::Page {
            window,
            page,
            profile,
            ground,
            keeps,
        } => windows::page(window, page, profile, ground, keeps),
        Order::Rehost { page, window } => windows::rehost(page, window),
        Order::Go { page, url } => windows::go(page, url),
        Order::Step { page, step } => windows::step(page, step),
        Order::KeysTo { page } => windows::keys_to(page),
        Order::ClosePage { page } => windows::close_page(page),
        Order::Protocol { page } => {
            let bytes = bytes.to_vec();
            windows::with_page(page, move |browser| {
                if let Some(host) = browser.host() {
                    host.send_dev_tools_message(Some(&bytes));
                }
            });
        }
        Order::Save { page, url } => windows::with_page(page, move |browser| {
            if let Some(host) = browser.host() {
                host.start_download(Some(&CefString::from(url.as_str())));
            }
        }),
        Order::StopFetch { path } => fetches::stop(&path),
        Order::Print { page } => windows::with_page(page, prints::print),
        Order::LayOut { print, path, sheet } => prints::lay(print, path, sheet),
        Order::PrintEnds { print } => prints::ends(print),
        Order::Inspect { page, x, y } => {
            windows::with_page(page, move |browser| {
                client::inspect(browser, Some(Point { x, y }))
            });
        }
        Order::Wear { shades } => shades::wear(shades),
        Order::Judge { on } => client::judge(on),
        Order::Others { profile, open } => profiles::others(profile, open),
        Order::Forget { profile } => profiles::forget(profile),
        Order::Keys {
            web,
            workspace,
            after,
        } => client::take_keys(web, workspace, after),
        Order::Find { page, text, back } => windows::with_page(page, move |browser| {
            if let Some(host) = browser.host() {
                let text = CefString::from(text.as_str());
                // Told that there is no next one, it marks them and goes to none.
                host.find(Some(&text), i32::from(!back), 0, 1);
            }
        }),
        Order::FindEnd { page } => windows::with_page(page, |browser| {
            if let Some(host) = browser.host() {
                host.stop_finding(0);
            }
        }),
        Order::ResetZoom { page } => windows::with_page(page, |browser| {
            if let Some(host) = browser.host() {
                host.zoom(ZoomCommand::RESET);
            }
        }),
        Order::Hold { page, site } => windows::hold(page, site),
        Order::Processes => say(Word::Processes {
            pages: processes::of_pages(),
        }),
        // Both are taken before they come here.
        Order::Answer { .. } | Order::Quit => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_is_held_by_one_of_its_own_until_that_ends() {
        let home = std::env::temp_dir().join(format!("engine-home-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        assert!(holder(&home).is_none(), "nobody was here");
        let mark = |process: u32| {
            let link = home.join("SingletonLock");
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(format!("a-host-{process}"), link).unwrap();
        };
        mark(std::process::id());
        assert!(holder(&home).is_none(), "this one has the number now");
        mark(1);
        assert!(
            holder(&home).is_none(),
            "another program has the number now"
        );
        let mut other = std::process::Command::new("sh")
            .args(["-c", "echo; read -r _", "sh"])
            .arg(format!("--home={}", home.display()))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // Until it speaks it may have no arguments yet to be known by.
        let said = other.stdout.as_mut().unwrap();
        std::io::Read::read_exact(said, &mut [0]).unwrap();
        mark(other.id());
        let held = holder(&home).expect("it runs");
        assert!(!ends(&held, Duration::ZERO));
        other.kill().unwrap();
        assert!(ends(&held, Duration::from_secs(60)));
        other.wait().unwrap();
        assert!(holder(&home).is_none(), "it ended");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_home_is_taken_by_one_at_a_time_and_waited_for() {
        let home = std::env::temp_dir().join(format!("engine-taken-{}", std::process::id()));
        let first = take(&home, Duration::ZERO).unwrap();
        let other = std::fs::File::open(home.join("taken")).unwrap();
        assert!(other.try_lock().is_err(), "the first has it");
        let waits = std::thread::spawn({
            let home = home.clone();
            move || take(&home, Duration::from_secs(60)).unwrap()
        });
        let gave_up = take(&home, Duration::ZERO).unwrap();
        assert!(other.try_lock().is_err(), "the first has it still");
        drop(first);
        drop(gave_up);
        let waited = waits.join().unwrap();
        assert!(
            other.try_lock().is_err(),
            "the one that waited has it, and keeps it"
        );
        drop(waited);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn the_languages_of_the_system_come_before_english() {
        let said = [None, Some("pl_PL.UTF-8".to_string())];
        assert_eq!(languages(&said), ["pl-PL", "pl", "en-US", "en"]);
        assert_eq!(languages(&[Some("C.UTF-8".into())]), ["en-US", "en"]);
        let there = |one: &str| ["pl", "en-US"].contains(&one);
        assert_eq!(written_in(&languages(&said), there), "pl");
        assert_eq!(written_in(&["xx".to_string()], there), "en-US");
    }
}
