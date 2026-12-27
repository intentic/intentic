//! THE APP AROUND A HANDED-OVER SETUP: its script, this PC, the platform and the pages, behind [`World`]; the thread the
//! pages are told from; and what This device's page may ask.

use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use super::rules::{renewed, FreshCode, Pc};
use super::told::Words;
use super::{unix_now, HandedSetups, Ran, Snapshot, Started, Told, World};
use crate::commands::{self, SetupContext, SETUP_RUN};
use crate::folder_setup::any_window;
use crate::install_funnel::{as_sent, Facts};
use crate::scripts::{self, Heard, OnSpawn};
use crate::setup_link::SetupArgs;
use crate::state::{AppState, SessionEnd};

/// What every local window hears the card as.
pub const EVENT: &str = "desktop://handed-setup";

/// How long an ask for a fresh code waits for a window whose webview holds the workspace's session: at a launch the restart
/// made, the first one is still coming up.
const WINDOW_WAIT: Duration = Duration::from_secs(60);

struct AppWorld {
    app: AppHandle,
    told: Mutex<Sender<Told>>,
}

/// The setups handed over, with what the last run of the app parked, and the thread that tells the pages of them.
pub fn load(app: &AppHandle) -> tauri::Result<HandedSetups> {
    let (told, telling) = channel();
    let world = AppWorld {
        app: app.clone(),
        told: Mutex::new(told),
    };
    let setups = HandedSetups::load(&app.path().app_config_dir()?, Box::new(world));
    let (app, desk) = (app.clone(), setups.clone());
    std::thread::Builder::new()
        .name("handed-setup-told".into())
        // allow(product-polling): the bar's clock and the keepalive the workspace page's setup watch requires (it reads a minute without a report as the app gone); an app with nothing handed over wakes once an hour
        .spawn(move || loop {
            match telling.recv_timeout(desk.beat(Instant::now())) {
                Ok(told) => send(&app, told),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        })?;
    Ok(setups)
}

/// Hand a setup over to run on this computer (handed_setup.rs), out of sight: the run is a process both faces draw, on
/// their rails and pages (processes.rs), so the reader stays on whatever they were looking at, Home's new sandbox
/// included. A link does not say when its code was minted, so its arrival stands in for that (`SetupArgs::minted_at`).
///
/// _(2026-10-26) A setup brought This device in over the workspace that asked for it, unless Home said it drew the run
/// itself (`stay`); and a run that stopped, or asked something, brought it in later anyway._
pub(crate) fn hand_over(app: &AppHandle, mut args: SetupArgs) {
    args.minted_at = args.minted_at.or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|since| since.as_secs())
    });
    app.state::<HandedSetups>().arrive(args);
    // Its card is the main window's page to draw, up already when the reader comes to look.
    if crate::frame::face(app, crate::windows::HOME).is_none() {
        crate::local::open_home_hidden_later(app);
    }
}

fn send(app: &AppHandle, told: Told) {
    match told {
        Told::View(view) => {
            if let Err(error) = app.emit(EVENT, view) {
                eprintln!("intentic: the windows could not be told about a setup: {error}");
            }
        }
        Told::Report(mut report) => {
            report.at = Some(crate::processes::now_ms());
            crate::windows::setup::tell_workspace(app, &report);
        }
        Told::Process(process) => crate::processes::report(app, process),
        Told::ProcessGone(id) => crate::processes::clear(app, &id),
    }
}

impl World for AppWorld {
    fn pc(&self, wait: Duration) -> Pc {
        let now = || Pc {
            windows: cfg!(windows),
            check: crate::onboarding::check_snapshot().map(|check| check.state),
            setup: crate::onboarding::setup_snapshot(),
        };
        if cfg!(windows) && !wait.is_zero() {
            crate::changes::wait_while(|| now().unanswered(), wait);
        }
        now()
    }

    fn docker(&self) -> bool {
        scripts::docker_ready()
    }

    fn recheck_pc(&self) {
        let app = self.app.clone();
        std::thread::spawn(move || crate::onboarding::run_check(&app));
    }

    fn set_up_pc(&self) {
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            // How it stopped is its own state, which the card for this PC draws.
            if let Err(error) = crate::onboarding::onboarding_set_up(app, None).await {
                eprintln!("intentic: this PC's setup, started for a setup handed over: {error}");
            }
        });
    }

    fn fresh_code(&self, args: &SetupArgs) -> FreshCode {
        let app = &self.app;
        // The main window's page asks for the card as it comes up ([`handed_setup`]), which ends this wait.
        crate::changes::wait_while(|| !crate::account::can_ask(app), WINDOW_WAIT);
        let window = any_window(app);
        let named = args.sandbox_id.as_deref();
        let Some(sandbox) = named.filter(|id| crate::setup_link::is_sandbox_id(id)) else {
            return FreshCode::Refused;
        };
        // A link pointed at another platform (local development only) is that platform's to give a code for.
        let platform = app.state::<AppState>().platform_url();
        let elsewhere = |url: &str| url.trim_end_matches('/') != platform.trim_end_matches('/');
        if args.platform_url.as_deref().is_some_and(elsewhere) {
            return FreshCode::Refused;
        }
        let profile = args.profile.as_deref();
        let minted = crate::project::mint_code(app, window.as_ref(), sandbox, profile);
        match tauri::async_runtime::block_on(minted) {
            Ok(answered) => renewed(args, crate::project::minted_code(answered), unix_now()),
            Err(error) => {
                eprintln!("intentic: the platform could not be asked for a fresh code: {error}");
                FreshCode::Unreached
            }
        }
    }

    fn pause(&self, rest: Duration) {
        std::thread::sleep(rest);
    }

    fn run(&self, args: &SetupArgs, consented: bool, heard: Heard, log: Started) -> Ran {
        let app = &self.app;
        // The sandbox image, fetched ahead while the setup installs Docker (prefetch.rs); left running however it ends.
        crate::prefetch::begin_for_setup(app, consented);
        // The machine agent being put in place ahead (agent_install.rs) would be downloaded a second time beside it.
        crate::agent_install::wait();
        // A setup an earlier launch left going (a crash, or a quit from before a quit stopped it) is stopped first: two
        // `ic connect`s at once race for one sandbox's row and one docker (scripts.rs `stop_left_running`, 2026-10-12).
        if let Some(left) = scripts::stop_left_running(app, SETUP_RUN) {
            let same = left.sandbox_id.is_some() && left.sandbox_id == args.sandbox_id;
            eprintln!(
                "intentic: stopped the setup an earlier launch left running (pid {}, {} sandbox)",
                left.pid,
                if same { "the same" } else { "another" }
            );
        }
        let script = commands::setup_script(args, &SetupContext::of(app, consented));
        let file = script.file;
        let mark = scripts::mark_on_spawn(app, SETUP_RUN, args.sandbox_id.clone());
        let spawned: OnSpawn = Box::new(move |child| {
            mark(child);
            log(child.log.as_ref().map(|path| path.display().to_string()));
        });
        let ended = scripts::run_heard(app, SETUP_RUN, script, Some(heard), Some(spawned));
        // Followed to its end here, however it ended: nothing of it is left going for the next setup to stop.
        scripts::unmark(app, SETUP_RUN);
        match ended {
            Ok(ended) => Ran {
                failure: ended.failure(file),
                ended: Some(ended),
            },
            Err(error) => Ran {
                failure: Some(error),
                ended: None,
            },
        }
    }

    fn running(&self) -> bool {
        scripts::is_running(SETUP_RUN)
    }

    fn stop(&self) -> Result<(), String> {
        scripts::stop(SETUP_RUN)
    }

    fn made(&self, args: &SetupArgs) {
        let state = self.app.state::<AppState>();
        // A setup that finished is a sandbox running here, whatever it ended up being called: from now on this machine's
        // stopped Docker is this app's to start (scripts.rs).
        state.remember_hosts_sandboxes();
        // The script names the container after the slug it derived, so the row it just created is the one slug we did not
        // have a moment ago. Remembering the display name here is why the manager can show "work" instead of a twelve-hex
        // id: docker knows only the container name.
        let slug = args
            .slug
            .clone()
            .filter(|slug| crate::setup_link::is_slug(slug))
            .or_else(commands::newest_slug);
        let name = args.name.as_deref().filter(|name| !name.is_empty());
        if let (Some(name), Some(slug)) = (name, slug.as_ref()) {
            state.remember_name(slug, Some(name));
        }
        // A folder that asked for this sandbox has it now: opening the folder again reaches this one (project.rs).
        crate::project::remember(&self.app, args);
        crate::own_sandbox::made(&self.app, args.sandbox_id.as_deref());
    }

    fn end_session(&self, how: SessionEnd) -> Result<(), String> {
        commands::end_session(how)
    }

    fn at_rest(&self) {
        let app = self.app.clone();
        std::thread::spawn(move || crate::resume::settle(&app));
    }

    fn hosted(&self, sandbox_id: String, name: String) {
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            crate::new_sandbox::take_over(&app, &sandbox_id, &name).await;
        });
    }

    fn note(&self, event: &str, facts: Facts) {
        crate::launch::note_install(&self.app, event, as_sent(facts));
    }

    fn tell(&self, told: Told) {
        if let Ok(pages) = self.told.lock() {
            let _ = pages.send(told);
        }
    }
}

/// The setups handed over, once the app is up.
fn of(app: &AppHandle) -> Option<HandedSetups> {
    app.try_state::<HandedSetups>()
        .map(|held| held.inner().clone())
}

/// This PC's own setup or its check moved (onboarding.rs): a setup parked for it says what it waits on now.
pub fn pc_moved(app: &AppHandle) {
    if let Some(setups) = of(app) {
        setups.pc_moved(false);
    }
}

/// The reader is back in a window, from installing Docker by hand perhaps: a setup parked for this PC looks again now.
pub fn reader_back(app: &AppHandle) {
    if let Some(setups) = of(app) {
        setups.pc_moved(true);
    }
}

/// The card as it stands and what its run has said, for a window that opened since.
#[tauri::command]
pub async fn handed_setup(app: AppHandle) -> Option<Snapshot> {
    // A window's page is up: an ask for a fresh code may be waiting for it.
    crate::changes::said();
    of(&app).map(|setups| setups.snapshot())
}

/// The reader's answer on the card.
#[tauri::command]
pub async fn handed_setup_act(app: AppHandle, id: String, act: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Some(setups) = of(&app) {
            setups.act(&id, &act);
        }
    })
    .await;
}

/// The reader's language, for the sentences pages show as they are given.
#[tauri::command]
pub async fn handed_setup_words(app: AppHandle, words: Words) {
    if let Some(setups) = of(&app) {
        setups.speak(words);
    }
}
