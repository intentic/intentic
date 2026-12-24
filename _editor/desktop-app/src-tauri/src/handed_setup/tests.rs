//! A setup handed over, from its arrival to its last word, with this computer, the platform and the script stood in for.
//! The rounds are the supervisor's own (folder_setup.rs `handed_turns`), taken here one at a time on this thread.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use intentic_ic_client::StopReader;

use super::rules::PARK_LIMIT;
use super::*;
use crate::onboarding::Setup as PcSetup;
use crate::setup_bar::tests::reading;

const REFUSED: &str = "error: the setup code is invalid or expired — codes last 30 minutes. Copy a fresh command from where you got this one.";
const SANDBOX: &str = "cmsandbox0001";
const ID: &str = "sandbox-setup:cmsandbox0001";
const MINUTE: u64 = 60;

pub(super) fn args(code: &str) -> SetupArgs {
    SetupArgs {
        code: code.into(),
        sandbox_id: None,
        name: None,
        cf_token: None,
        sync_dir: None,
        platform_url: None,
        project: None,
        slug: None,
        minted_at: None,
        profile: None,
    }
}

/// The setup every test hands over, on `code`.
fn work(code: &str) -> SetupArgs {
    SetupArgs {
        sandbox_id: Some(SANDBOX.into()),
        name: Some("work".into()),
        ..args(code)
    }
}

struct Run<'a> {
    heard: &'a Heard,
}

impl Run<'_> {
    fn say(&self, text: &str) {
        (self.heard)(Stream::Stdout, &Line::read(text));
    }

    fn complain(&self, text: &str) {
        (self.heard)(Stream::Stderr, &Line::read(text));
    }
}

fn exited(code: Option<i32>) -> Ran {
    let ended = Ended {
        code,
        success: code == Some(0),
        timed_out: false,
        log: None,
        said: StopReader::default(),
    };
    Ran {
        failure: ended.failure("connect.sh"),
        ended: Some(ended),
    }
}

type Script = Box<dyn FnOnce(&Run) -> Ran + Send>;
type Mint = Box<dyn Fn(&SetupArgs) -> FreshCode + Send>;

/// This computer, the platform and the pages.
struct Fake {
    dir: PathBuf,
    pc: Mutex<Pc>,
    docker: AtomicBool,
    mint: Mutex<Mint>,
    /// What each run says and how it ends, in order; one more than given works out.
    scripts: Mutex<VecDeque<Script>>,
    script_up: AtomicBool,
    did: Mutex<Vec<String>>,
    notes: Mutex<Vec<(String, Facts)>>,
    told: Mutex<Vec<Told>>,
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct Stand(Arc<Fake>);

impl Stand {
    fn did(&self, what: impl Into<String>) {
        self.0.did.lock().unwrap().push(what.into());
    }
}

impl World for Stand {
    fn pc(&self, _wait: Duration) -> Pc {
        self.0.pc.lock().unwrap().clone()
    }

    fn docker(&self) -> bool {
        self.did("ask docker");
        self.0.docker.load(Ordering::SeqCst)
    }

    fn recheck_pc(&self) {
        self.did("recheck");
    }

    fn set_up_pc(&self) {
        self.did("set up this PC");
    }

    fn fresh_code(&self, args: &SetupArgs) -> FreshCode {
        self.did(format!(
            "mint for {}",
            args.sandbox_id.as_deref().unwrap_or_default()
        ));
        (self.0.mint.lock().unwrap())(args)
    }

    fn pause(&self, rest: Duration) {
        self.did(format!("pause {}s", rest.as_secs()));
    }

    fn run(&self, args: &SetupArgs, consented: bool, heard: Heard, log: Started) -> Ran {
        self.did(format!(
            "run {}{}",
            args.code,
            if consented { ", agreed" } else { "" }
        ));
        // Whatever else is true of it, a setup that runs is nowhere a later launch could find it.
        assert!(!self.0.dir.join("handed-setup.json").exists());
        assert!(!self.0.dir.join("resume-setup.json").exists());
        let script = self.0.scripts.lock().unwrap().pop_front();
        self.0.script_up.store(true, Ordering::SeqCst);
        log(Some("/home/ada/.intentic/logs/setup.log".into()));
        let ran = script.map_or_else(|| exited(Some(0)), |script| script(&Run { heard: &heard }));
        self.0.script_up.store(false, Ordering::SeqCst);
        ran
    }

    fn running(&self) -> bool {
        self.0.script_up.load(Ordering::SeqCst)
    }

    fn stop(&self) -> Result<(), String> {
        self.did("stop");
        Ok(())
    }

    fn made(&self, args: &SetupArgs) {
        self.did(format!("made on {}", args.code));
    }

    fn end_session(&self, how: SessionEnd) -> Result<(), String> {
        self.did(format!("end session: {}", json!(how)));
        Ok(())
    }

    fn at_rest(&self) {}

    fn hosted(&self, sandbox_id: String, name: String) {
        self.did(format!("hosted {sandbox_id} {name}"));
    }

    fn note(&self, event: &str, facts: Facts) {
        self.0.notes.lock().unwrap().push((event.into(), facts));
    }

    fn tell(&self, told: Told) {
        self.0.told.lock().unwrap().push(told);
    }
}

/// One launch of the app.
#[derive(Clone)]
struct Launch {
    desk: HandedSetups,
    fake: Arc<Fake>,
}

fn launch_in(dir: PathBuf) -> Launch {
    let fake = Arc::new(Fake {
        dir: dir.clone(),
        pc: Mutex::new(Pc::default()),
        docker: AtomicBool::new(true),
        mint: Mutex::new(Box::new(|args| {
            FreshCode::Code(Box::new(SetupArgs {
                code: "fresh".into(),
                minted_at: Some(unix_now()),
                ..args.clone()
            }))
        })),
        scripts: Mutex::default(),
        script_up: AtomicBool::new(false),
        did: Mutex::default(),
        notes: Mutex::default(),
        told: Mutex::default(),
    });
    Launch {
        desk: HandedSetups::load(&dir, Box::new(Stand(fake.clone()))),
        fake,
    }
}

fn folder() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("intentic-handed-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// On a computer that runs a setup as it comes.
fn launch() -> Launch {
    launch_in(folder())
}

/// On a Windows PC that still needs its own setup.
fn launch_on_new_pc() -> Launch {
    let here = launch();
    here.docker(false);
    here.pc("needsSetup", PcSetup::Idle);
    here
}

impl Launch {
    fn docker(&self, answers: bool) {
        self.fake.docker.store(answers, Ordering::SeqCst);
    }

    fn pc(&self, check: &str, setup: PcSetup) {
        *self.fake.pc.lock().unwrap() = Pc {
            windows: true,
            check: Some(check.into()),
            setup,
        };
        self.desk.pc_moved(false);
    }

    fn mints(&self, answer: FreshCode) {
        *self.fake.mint.lock().unwrap() = Box::new(move |_| answer.clone());
    }

    /// What the next run does; `Launch` for what the reader does meanwhile.
    fn next_run(&self, script: impl FnOnce(&Launch, &Run) -> Ran + Send + 'static) {
        let here = self.clone();
        let script: Script = Box::new(move |run| script(&here, run));
        self.fake.scripts.lock().unwrap().push_back(script);
    }

    /// The next run fails, saying `why` at the claim.
    fn next_run_fails(&self, why: &'static str) {
        self.next_run(move |_, run| {
            run.say("intentic: [claiming-code] redeeming the setup code...");
            run.complain(why);
            exited(Some(1))
        });
    }

    /// The supervisor's rounds, until one has nothing left to do.
    fn rounds(&self) {
        for _ in 0..20 {
            let mut moved = false;
            let going = self.desk.going();
            for id in self.desk.in_line() {
                let behind = going.as_deref().map(Some);
                if let Some(work) = self.desk.turn(&id, behind) {
                    (work.go)();
                    moved = true;
                }
            }
            if !moved {
                return;
            }
        }
        panic!("it never came to rest: {:?}", self.did());
    }

    fn hand_over(&self, args: SetupArgs) {
        self.desk.arrive(args);
        self.rounds();
    }

    fn act(&self, act: &str) {
        self.desk.act(ID, act);
        self.rounds();
    }

    fn did(&self) -> Vec<String> {
        self.fake.did.lock().unwrap().clone()
    }

    fn did_of(&self, what: &str) -> Vec<String> {
        let mut did = self.did();
        did.retain(|did| did.starts_with(what));
        did
    }

    fn noted(&self, event: &str) -> Vec<Facts> {
        let notes = self.fake.notes.lock().unwrap();
        let of = notes.iter().filter(|(noted, _)| noted == event);
        of.map(|(_, facts)| facts.clone()).collect()
    }

    fn reports(&self) -> Vec<SetupReport> {
        let told = self.fake.told.lock().unwrap();
        let reports = told.iter().filter_map(|told| match told {
            Told::Report(report) => Some(report.clone()),
            _ => None,
        });
        reports.collect()
    }

    fn last_report(&self) -> SetupReport {
        self.reports().pop().expect("something was told")
    }

    fn view(&self) -> Option<View> {
        self.desk.snapshot().view
    }

    fn card(&self) -> View {
        self.view().expect("its card is up")
    }

    fn has(&self, file: &str) -> bool {
        self.fake.dir.join(file).exists()
    }

    /// The app closed, and opened again on the same folder.
    fn relaunched(self) -> Launch {
        let dir = folder();
        for file in std::fs::read_dir(&self.fake.dir).unwrap() {
            let file = file.unwrap();
            std::fs::copy(file.path(), dir.join(file.file_name())).unwrap();
        }
        launch_in(dir)
    }
}

/* A SETUP RESUMED AFTER A RESTART. */

/// The file a release from before 2026-12-22 parked a setup in.
fn parked_by_an_older_release(dir: &Path, code_minutes: u64, parked_minutes: u64) {
    let now = unix_now();
    let parked = json!({
        "args": {
            "code": "old",
            "sandboxId": SANDBOX,
            "name": "work",
            "cfToken": null,
            "syncDir": null,
            "platformUrl": null,
            "project": null,
            "mintedAt": now - code_minutes * MINUTE,
        },
        "savedAt": now - parked_minutes * MINUTE,
        "how": "restart",
    });
    std::fs::write(dir.join("resume-setup.json"), parked.to_string()).unwrap();
}

/// The launch after the restart, on a code this old.
fn resumed(code_minutes: u64) -> Launch {
    let dir = folder();
    parked_by_an_older_release(&dir, code_minutes, 1);
    launch_in(dir)
}

#[test]
fn a_setup_resumed_on_a_code_past_twenty_minutes_runs_on_a_fresh_one() {
    let here = resumed(21);
    here.rounds();
    // Agreed to before the restart: the resumed run installs, as the run that asked for the restart would have.
    assert_eq!(here.did_of("run"), ["run fresh, agreed"]);
    assert_eq!(here.did_of("made"), ["made on fresh"]);
    let told = &here.noted("desktop_install_resumed")[0];
    assert_eq!(told["renewed"], json!(true));
    // The age it came back at, not the fresh code's.
    assert!(told["codeAgeSeconds"].as_u64() >= Some(21 * MINUTE));
    assert!(here.noted("desktop_install_resume_expired").is_empty());
}

#[test]
fn a_setup_resumed_on_a_young_code_runs_on_it_and_asks_for_nothing() {
    let here = resumed(5);
    here.rounds();
    assert_eq!(here.did_of("mint"), [""; 0]);
    assert_eq!(here.did_of("run"), ["run old, agreed"]);
}

#[test]
fn a_setup_resumed_with_no_fresh_code_to_be_had_runs_on_its_own_while_that_has_minutes_left() {
    let here = resumed(22);
    here.mints(FreshCode::Refused);
    here.rounds();
    assert_eq!(here.did_of("run"), ["run old, agreed"]);
}

#[test]
fn a_setup_resumed_past_its_codes_time_says_so_and_is_forgotten_only_when_no_fresh_one_can_be_had()
{
    let here = resumed(40);
    here.mints(FreshCode::SignedOut);
    here.rounds();
    assert_eq!(here.did_of("run"), [""; 0]);
    assert!(here.card().expired);
    assert!(!here.desk.parked());
    assert!(!here.has("handed-setup.json") && !here.has("resume-setup.json"));
    let told = &here.noted("desktop_install_resume_expired")[0];
    assert!(!told.contains_key("tooOld"));
    // The card's own way on: the reader signs in, and the same setup runs on what that gives.
    here.mints(FreshCode::Code(Box::new(work("later"))));
    here.act("fresh-code");
    assert_eq!(here.did_of("run"), ["run later"]);
}

#[test]
fn a_setup_parked_hours_ago_is_not_resumed_however_fresh_a_code_could_be() {
    // A restart that was cancelled the evening before: whatever the reader did since is not to be overruled.
    let dir = folder();
    let minutes = PARK_LIMIT / MINUTE + 1;
    parked_by_an_older_release(&dir, minutes, minutes);
    let here = launch_in(dir);
    here.rounds();
    assert_eq!(here.did(), [""; 0]);
    assert!(here.card().expired);
    assert!(!here.desk.parked());
    assert!(!here.has("handed-setup.json") && !here.has("resume-setup.json"));
    let told = &here.noted("desktop_install_resume_expired")[0];
    assert_eq!(told["tooOld"], json!(true));
}

#[test]
fn an_ask_with_no_answer_is_made_three_times_five_seconds_apart() {
    let here = resumed(21);
    here.mints(FreshCode::Unreached);
    here.rounds();
    let asked = [
        "mint for cmsandbox0001",
        "pause 5s",
        "mint for cmsandbox0001",
        "pause 5s",
        "mint for cmsandbox0001",
    ];
    assert_eq!(here.did()[..5], asked);
    assert_eq!(here.did_of("run"), ["run old, agreed"]);
}

/* A RUN THE PLATFORM REFUSED AT THE CLAIM. */

#[test]
fn a_refused_claim_runs_again_on_a_fresh_code_for_the_same_sandbox() {
    let here = launch();
    here.next_run_fails(REFUSED);
    here.hand_over(work("dead"));
    assert_eq!(here.did_of("run"), ["run dead", "run fresh"]);
    assert_eq!(here.did_of("mint"), ["mint for cmsandbox0001"]);
    assert!(here.view().is_none());
}

#[test]
fn a_refused_claim_with_no_fresh_code_to_be_had_says_the_code_ran_out() {
    let here = launch();
    here.next_run_fails(REFUSED);
    here.mints(FreshCode::SignedOut);
    here.hand_over(work("dead"));
    assert_eq!(here.did_of("run"), ["run dead"]);
    assert!(here.card().expired);
}

#[test]
fn a_fresh_code_refused_in_turn_is_a_failure_to_show_not_a_loop() {
    let here = launch();
    here.next_run_fails(REFUSED);
    here.next_run_fails(REFUSED);
    here.hand_over(work("dead"));
    assert_eq!(here.did_of("run"), ["run dead", "run fresh"]);
    assert_eq!(here.did_of("mint").len(), 1);
    let card = here.card();
    assert!(!card.expired);
    assert_eq!(card.state, "failed");
    assert!(card.error.is_some());
}

#[test]
fn any_other_failure_is_left_to_the_cards_try_again_on_the_same_code() {
    let here = launch();
    here.next_run_fails("error: Docker Desktop is not running.");
    here.hand_over(work("live"));
    assert_eq!(here.did_of("mint"), [""; 0]);
    assert_eq!(here.did_of("run"), ["run live"]);
    assert!(!here.card().expired);
    let finished = &here.noted("desktop_install_finished")[0];
    assert_eq!(finished["outcome"], json!("failed"));
    here.act("retry");
    assert_eq!(here.did_of("run"), ["run live", "run live"]);
}

/* ON A WINDOWS PC THAT STILL NEEDS ITS OWN SETUP (2026-10-12). */

fn setting_up() -> PcSetup {
    PcSetup::Running {
        step: None,
        percent: 40,
        needs_you: None,
    }
}

#[test]
fn it_is_parked_said_to_be_and_runs_by_itself_once_this_pcs_own_setup_is_done() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), [""; 0]);
    assert!(here.card().parked);
    // Saved as a restart saves one: this PC's setup may well ask for a restart.
    assert!(here.has("handed-setup.json"));
    // This PC's setup is offered and not started: the page hears a question for the reader, answered on the card.
    let told = here.last_report();
    assert_eq!(told.state, "waiting");
    assert_eq!(told.waiting_for.as_deref(), Some("consent"));
    assert_eq!(told.name.as_deref(), Some("work"));
    // A check made before Docker was installed by hand would still say it is needed: asked again, and Docker too.
    assert_eq!(here.did_of("recheck").len(), 1);
    assert_eq!(here.did()[0], "ask docker");
    let noted = &here.noted("desktop_install_pc_setup")[0];
    assert_eq!(noted["action"], json!("parked"));
    assert_eq!(noted["gate"], json!("needsSetup"));
    assert_eq!(noted["trigger"], json!("arrival"));
    assert_eq!(noted["dockerReady"], json!(false));

    // This PC's setup runs, and the setup handed over waits through it; then it finishes, and nobody presses anything.
    here.pc("needsSetup", setting_up());
    here.rounds();
    assert_eq!(here.last_report().waiting_for.as_deref(), Some("pcSetup"));
    assert_eq!(here.did_of("run"), [""; 0]);
    here.pc("needsSetup", PcSetup::Ready);
    here.rounds();
    assert_eq!(here.did_of("run"), ["run live"]);
    let noted = here.noted("desktop_install_pc_setup");
    assert_eq!(noted.last().unwrap()["action"], json!("continued"));
    let started = &here.noted("desktop_install_started")[0];
    assert_eq!(started["trigger"], json!("pcReady"));
}

#[test]
fn it_runs_by_itself_once_the_check_asked_again_says_this_pc_is_ready() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    here.pc("ready", PcSetup::Idle);
    here.rounds();
    assert_eq!(here.did_of("run"), ["run live"]);
}

#[test]
fn it_waits_for_a_check_that_has_not_answered_then_follows_what_it_says() {
    let here = launch_on_new_pc();
    here.pc("checking", PcSetup::Idle);
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), [""; 0]);
    assert!(here.card().parked);
    let noted = &here.noted("desktop_install_pc_setup")[0];
    assert_eq!(noted["gate"], json!("checking"));
    // Nothing to check again yet: the first check is still running.
    assert_eq!(here.did_of("recheck"), [""; 0]);
    here.pc("needsSetup", PcSetup::Idle);
    here.rounds();
    assert!(here.card().parked);
    here.pc("ready", PcSetup::Idle);
    here.rounds();
    assert_eq!(here.did_of("run"), ["run live"]);
}

#[test]
fn it_runs_at_once_when_docker_answers_whatever_an_older_check_says() {
    let here = launch_on_new_pc();
    here.docker(true);
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), ["run live"]);
}

#[test]
fn its_go_ahead_is_the_same_press_as_this_computers_card() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    here.act("consent");
    assert_eq!(here.did_of("set up").len(), 1);
    assert_eq!(here.did_of("run"), [""; 0]);
    assert!(here.card().parked);
    let noted = here.noted("desktop_install_pc_setup");
    let actions: Vec<_> = noted.iter().map(|noted| &noted["action"]).collect();
    // Parked once, however often it is looked at.
    assert_eq!(actions, ["parked", "pressed"]);
    let pressed = here.noted("onboarding_setup");
    assert_eq!(pressed.len(), 1);
    assert_eq!(pressed[0]["from"], json!("device"));
}

#[test]
fn dismissed_it_is_given_up_and_the_pc_turning_ready_then_runs_nothing() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    here.act("dismiss");
    assert!(here.view().is_none());
    assert!(!here.has("handed-setup.json"));
    assert_eq!(here.last_report().state, "closed");
    here.pc("ready", PcSetup::Ready);
    here.rounds();
    assert_eq!(here.did_of("run"), [""; 0]);
}

#[test]
fn it_runs_at_once_anywhere_but_windows() {
    let here = launch_on_new_pc();
    here.fake.pc.lock().unwrap().windows = false;
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), ["run live"]);
}

/* THE HEARTBEAT, AND A RUNNING PULL. */

#[test]
fn the_report_is_sent_again_every_four_seconds_while_it_waits_and_not_once_it_is_closed() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    let (start, before) = (Instant::now(), here.reports().len());
    let at = |seconds| here.desk.beat(start + Duration::from_secs(seconds));
    at(3);
    assert_eq!(here.reports().len(), before);
    let rest = at(5);
    assert_eq!(here.reports().len(), before + 1);
    assert!(rest <= HEARTBEAT, "{rest:?}");
    at(9);
    assert_eq!(here.reports().len(), before + 2);
    here.act("dismiss");
    let closed = here.reports().len();
    at(21);
    assert_eq!(here.reports().len(), closed);
}

#[test]
fn a_running_pull_tells_its_bytes_and_where_it_was_left_when_the_app_quits() {
    let here = launch();
    here.next_run(|here, run| {
        let mut now = Instant::now();
        let hear = |text: &str, now| here.desk.hear(ID, Stream::Stdout, &Line::read(text), now);
        run.say("intentic: [pulling-image] using the sandbox image downloaded ahead of time");
        hear(&reading(800), now);
        let told = here.last_report();
        assert_eq!(told.state, "running");
        assert_eq!(told.step.as_deref(), Some("pulling-image"));
        assert_eq!(told.downloaded, Some(800.0 * 1024.0 * 1024.0));
        assert_eq!(told.download_total, Some(2200.0 * 1024.0 * 1024.0));
        assert!(told
            .remaining_seconds
            .is_some_and(|left| left.fract() == 0.0));
        // Half a minute on, ic's next reading brings the pull's report to the funnel: numbers only.
        assert!(here.noted("desktop_install_progress").is_empty());
        now += Duration::from_secs(31);
        hear(&reading(1100), now);
        let noted = &here.noted("desktop_install_progress")[0];
        assert_eq!(noted["step"], json!("pulling-image"));
        assert_eq!(noted["downloadedMb"], json!(1100.0));
        assert_eq!(noted["downloadTotalMb"], json!(2200.0));
        assert!(noted["bytesPerSecond"].is_number() && noted["remainingSeconds"].is_number());

        here.desk.quitting();
        let left = &here.noted("desktop_install_abandoned")[0];
        assert_eq!(left["step"], json!("pulling-image"));
        assert_eq!(left["downloadedMb"], json!(1100.0));
        assert!(left["percent"].is_number() && left["elapsedSeconds"].is_number());
        exited(None)
    });
    here.hand_over(work("live"));
    // What the run said as it died is nobody's news.
    assert!(here.noted("desktop_install_finished").is_empty());

    // Nothing runs: a quit has nothing to say about it.
    let idle = launch();
    idle.desk.quitting();
    assert!(idle.noted("desktop_install_abandoned").is_empty());
}

/* A SANDBOX TAKEN TO A MACHINE OF OURS while this PC was still downloading it (2026-10-12): the machine adopts the
 * sandbox's address, so a download left going ends in an announce the platform refuses, and a failed setup on a row that
 * is hosted by then. The page asks the app to stop it (`intentic://setup-stop`). */

/// A pull under way, and what the reader does during it.
fn pulling(during: impl FnOnce(&Launch) + Send + 'static) -> Launch {
    let here = launch();
    here.next_run(|here, run| {
        run.say("intentic: [pulling-image] downloading the sandbox image");
        during(here);
        let killed = here.did_of("stop").len() == 1;
        exited(if killed { None } else { Some(0) })
    });
    here.hand_over(work("live"));
    here
}

#[test]
fn a_page_taking_the_sandbox_elsewhere_stops_its_install_as_stopped_and_puts_its_card_away() {
    let here = pulling(|here| here.desk.stop_for_page(SANDBOX));
    assert_eq!(here.did_of("stop").len(), 1);
    let stopped = here.noted("desktop_install_stopped");
    assert_eq!(stopped.len(), 1);
    assert_eq!(stopped[0]["reason"], json!("hosted"));
    let finished = &here.noted("desktop_install_finished")[0];
    // A stop is neither a success nor a failure: no `ok` at all.
    assert_eq!(finished["outcome"], json!("stopped"));
    assert_eq!(finished["stopped"], json!("hosted"));
    assert!(!finished.contains_key("ok") && !finished.contains_key("reason"));
    let step = here.noted("desktop_install_step").pop().unwrap();
    assert_eq!(step["outcome"], json!("stopped"));
    // Told as stopped, then the card put away: its "Try again" would set the now-hosted sandbox up on this PC too.
    let states: Vec<String> = here.reports().into_iter().map(|told| told.state).collect();
    assert_eq!(states[states.len() - 2..], ["stopped", "closed"]);
    assert!(here.view().is_none());
    // The machine of ours is the page's own to start.
    assert_eq!(here.did_of("hosted"), [""; 0]);
}

#[test]
fn a_page_stopping_another_sandbox_or_one_with_no_install_running_does_nothing() {
    let here = launch();
    here.desk.stop_for_page(SANDBOX);
    let here = pulling(|here| here.desk.stop_for_page("cmsandbox0002"));
    here.desk.stop_for_page(SANDBOX);
    assert_eq!(here.did_of("stop"), [""; 0]);
    assert!(here.noted("desktop_install_stopped").is_empty());
}

#[test]
fn a_page_calling_off_a_setup_that_waits_on_this_pc_gives_it_up() {
    let here = launch_on_new_pc();
    here.hand_over(work("live"));
    here.desk.stop_for_page("cmsandbox0002");
    assert!(here.card().parked);
    here.desk.stop_for_page(SANDBOX);
    assert_eq!(here.did_of("stop"), [""; 0]);
    assert!(here.view().is_none());
    assert!(!here.has("handed-setup.json"));
    assert_eq!(here.noted("desktop_install_closed").len(), 1);
    assert_eq!(here.last_report().state, "closed");
    here.pc("ready", PcSetup::Idle);
    here.rounds();
    assert_eq!(here.did_of("run"), [""; 0]);
}

#[test]
fn the_cards_own_stop_is_said_to_be_the_cards_and_leaves_its_try_again() {
    let here = pulling(|here| here.desk.act(ID, "stop"));
    assert_eq!(
        here.noted("desktop_install_stopped")[0]["reason"],
        json!("card")
    );
    assert_eq!(
        here.noted("desktop_install_finished")[0]["stopped"],
        json!("card")
    );
    let card = here.card();
    assert!(card.was_stopped && card.error.is_none());
    assert_eq!(card.state, "stopped");
}

#[test]
fn a_machine_of_ours_asked_for_mid_run_starts_once_the_run_has_stopped() {
    let here = pulling(|here| {
        here.desk.act(ID, "use-hosted");
        assert_eq!(here.did_of("hosted"), [""; 0]);
    });
    assert_eq!(here.did_of("hosted"), ["hosted cmsandbox0001 work"]);
    assert!(here.view().is_none());
}

#[test]
fn back_to_the_workspace_keeps_the_card_of_a_run_that_goes_on_and_says_where_it_was_left() {
    let here = pulling(|here| {
        here.desk.act(ID, "log-shown");
        here.desk.act(ID, "put-away");
        assert_eq!(here.card().state, "running");
        here.desk.act(ID, "stop");
    });
    let shown = &here.noted("desktop_install_log")[0];
    assert_eq!(shown["action"], json!("shown"));
    assert_eq!(shown["running"], json!(true));
    let left = &here.noted("desktop_install_dismissed")[0];
    assert_eq!(left["running"], json!(true));
    assert_eq!(left["step"], json!("pulling-image"));
    // Once it has ended, the card goes with the reader.
    here.act("put-away");
    assert!(here.view().is_none());
    assert_eq!(here.last_report().state, "closed");
}

/* THE RESTART. */

const WSL: &str = r#"intentic-requirement: {"id":"wsl-features","title":"Turn on WSL","problem":"Windows turns it on at a restart.","action":"restart"}"#;

/// A setup that stopped for a restart.
fn asks_for_a_restart() -> Launch {
    let here = launch();
    here.next_run(|_, run| {
        run.say("intentic: [checking-docker] checking this computer...");
        run.say(WSL);
        exited(Some(NEEDS_RESTART))
    });
    here.hand_over(work("live"));
    assert_eq!(here.last_report().waiting_for.as_deref(), Some("restart"));
    here
}

/// The same, with the restart agreed to.
fn restarting() -> Launch {
    let here = asks_for_a_restart();
    here.act("restart-now");
    assert_eq!(here.did_of("end session"), [r#"end session: "restart""#]);
    here
}

#[test]
fn a_setup_waiting_for_its_restart_goes_on_at_the_next_launch_whichever_version_that_is() {
    let here = restarting();
    assert!(here.has("handed-setup.json"));
    // The app was updated in between: the file is all the next one has of it.
    let next = here.relaunched();
    assert!(next.desk.parked());
    assert_eq!(next.desk.in_line(), [ID]);
    next.next_run(|here, _| {
        let card = here.card();
        assert!(card.resuming);
        assert_eq!(card.resumed_how, Some(SessionEnd::Restart));
        assert_eq!(card.name.as_deref(), Some("work"));
        // The restart it asked for is behind it: the list is the last launch's, not this run's.
        assert!(!card.requirements_shown && card.requirements.is_empty());
        exited(Some(0))
    });
    next.rounds();
    assert_eq!(next.noted("desktop_requirements_shown"), []);
    assert_eq!(next.did_of("run"), ["run live, agreed"]);
    let started = &next.noted("desktop_install_started")[0];
    assert_eq!(started["trigger"], json!("resume"));
    assert_eq!(started["resumed"], json!(true));
    // It ran, so the launch after that has nothing to run.
    let after = next.relaunched();
    after.rounds();
    assert_eq!(after.did(), [""; 0]);
    assert!(!after.desk.parked());
}

#[test]
fn a_crash_right_after_a_resumed_run_starts_leaves_nothing_to_run_twice() {
    let next = restarting().relaunched();
    let work = next.desk.turn(ID, None).expect("it runs");
    // The app died before the script even started.
    drop(work);
    let after = next.relaunched();
    after.rounds();
    assert_eq!(after.did(), [""; 0]);
}

#[test]
fn a_card_put_away_while_its_restart_is_waited_for_still_comes_back_after_it() {
    let here = restarting();
    here.act("dismiss");
    assert!(here.card().away);
    assert!(here.desk.parked());
    let next = here.relaunched();
    next.rounds();
    assert_eq!(next.did_of("run"), ["run live, agreed"]);
}

#[test]
fn a_restart_still_asked_for_is_offered_after_its_card_is_put_away() {
    let here = asks_for_a_restart();
    here.act("put-away");
    assert!(here.card().away);
    assert_eq!(here.last_report().state, "closed");
    // Not agreed to, so nothing is kept for a launch.
    assert!(!here.desk.parked());
    here.act("restart-now");
    assert!(here.desk.parked());
}

#[test]
fn a_new_link_takes_the_place_of_a_setup_waiting_for_its_restart() {
    let here = restarting();
    let other = SetupArgs {
        sandbox_id: Some("cmsandbox0002".into()),
        ..work("other")
    };
    here.hand_over(other);
    assert_eq!(here.did_of("run"), ["run live", "run other"]);
    assert!(!here.desk.parked());
    assert!(!here.has("handed-setup.json"));
}

#[test]
fn a_setup_tried_again_instead_of_restarted_is_parked_no_more() {
    let here = restarting();
    here.act("recheck");
    assert_eq!(here.did_of("run").len(), 2);
    assert!(!here.desk.parked());
}

/* PARKED BY AN OLDER RELEASE: its file read once, taken into this one's, and only then removed. */

#[test]
fn an_older_releases_park_is_taken_in_and_its_file_goes_once_that_is_written() {
    let dir = folder();
    parked_by_an_older_release(&dir, 5, 1);
    let here = launch_in(dir);
    assert!(here.has("handed-setup.json"));
    assert!(!here.has("resume-setup.json"));
    assert!(here.desk.parked());
    // Closed before it ran: the next launch has it from this release's own file.
    let next = here.relaunched();
    next.rounds();
    assert_eq!(next.did_of("run"), ["run old, agreed"]);
}

#[test]
fn an_older_releases_park_with_no_word_of_how_the_session_ended_came_from_a_restart() {
    let dir = folder();
    let parked = json!({
        "args": { "code": "old", "sandboxId": SANDBOX },
        "savedAt": unix_now() - MINUTE,
    });
    std::fs::write(dir.join("resume-setup.json"), parked.to_string()).unwrap();
    let here = launch_in(dir);
    here.next_run(|here, _| {
        assert_eq!(here.card().resumed_how, Some(SessionEnd::Restart));
        exited(Some(0))
    });
    here.rounds();
    assert_eq!(here.did_of("run"), ["run old, agreed"]);
}

#[test]
fn a_crash_between_taking_an_older_park_in_and_removing_its_file_runs_it_once() {
    let dir = folder();
    parked_by_an_older_release(&dir, 5, 1);
    let old = std::fs::read(dir.join("resume-setup.json")).unwrap();
    let here = launch_in(dir);
    // As it was between the two writes: both files there.
    std::fs::write(here.fake.dir.join("resume-setup.json"), &old).unwrap();
    let next = here.relaunched();
    assert!(!next.has("resume-setup.json"));
    assert_eq!(next.desk.in_line(), [ID]);
    next.rounds();
    assert_eq!(next.did_of("run"), ["run old, agreed"]);
    let after = next.relaunched();
    after.rounds();
    assert_eq!(after.did(), [""; 0]);
}

#[test]
fn a_park_by_an_older_release_installed_over_this_one_is_the_later_one_and_stands() {
    let here = restarting();
    parked_by_an_older_release(&here.fake.dir, 5, 1);
    let next = here.relaunched();
    next.rounds();
    assert_eq!(next.did_of("run"), ["run old, agreed"]);
}

/* ONE SETUP AT A TIME, AND THE PAGE. */

#[test]
fn a_second_link_waits_for_the_setup_that_runs_and_then_runs_too() {
    let here = launch();
    here.next_run(|here, _| {
        here.desk.arrive(SetupArgs {
            sandbox_id: Some("cmsandbox0002".into()),
            name: Some("shop".into()),
            ..args("second")
        });
        here.rounds();
        assert_eq!(here.did_of("run"), ["run live"]);
        // The card stays with the one running.
        assert_eq!(here.card().name.as_deref(), Some("work"));
        exited(Some(0))
    });
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), ["run live", "run second"]);
}

#[test]
fn the_same_link_pressed_again_while_its_setup_runs_starts_nothing() {
    let here = pulling(|here| here.desk.arrive(work("again")));
    here.rounds();
    assert_eq!(here.did_of("run"), ["run live"]);
}

#[test]
fn a_link_pressed_again_mid_run_is_what_runs_next_when_the_first_ones_claim_is_refused() {
    // Asking for the second code is what ends the first, so the refusal is likely, and the answer to it is here already.
    let here = launch();
    here.next_run(|here, run| {
        here.desk.arrive(work("again"));
        run.say("intentic: [claiming-code] redeeming the setup code...");
        run.complain(REFUSED);
        exited(Some(1))
    });
    here.hand_over(work("dead"));
    assert_eq!(here.did_of("run"), ["run dead", "run again"]);
    assert_eq!(here.did_of("mint"), [""; 0]);
    assert!(here.desk.going().is_none() && here.view().is_none());
}

#[test]
fn a_link_pressed_again_while_a_fresh_code_is_asked_for_is_what_runs() {
    let here = launch();
    here.next_run_fails(REFUSED);
    let reader = here.clone();
    *here.fake.mint.lock().unwrap() = Box::new(move |_| {
        reader.desk.arrive(work("again"));
        FreshCode::Code(Box::new(work("fresh")))
    });
    here.hand_over(work("dead"));
    assert_eq!(here.did_of("run"), ["run dead", "run again"]);
    assert!(here.desk.going().is_none() && here.view().is_none());
}

#[test]
fn a_page_closed_and_opened_again_mid_run_draws_the_run_where_it_is() {
    let here = launch();
    here.next_run(|here, run| {
        run.say("intentic: [checking-docker] checking this computer...");
        run.say(WSL);
        run.say(r#"intentic-requirement-state: {"id":"wsl-features","state":"running"}"#);
        run.say("intentic: [pulling-image] downloading the sandbox image");
        run.complain("a word on stderr");
        // No page was there for any of it. One opens now.
        let opened = here.desk.snapshot();
        let card = opened.view.expect("its card");
        assert_eq!(card.state, "running");
        assert_eq!(card.rows[0].state, "running");
        assert_eq!(card.requirements[0].id, "wsl-features");
        let bar = serde_json::to_value(card.bar.expect("its bar")).unwrap();
        assert!(bar["percent"].as_f64().is_some_and(|at| at > 0.0), "{bar}");
        // Everything it said but the markers, which are the app's own protocol.
        let said: Vec<String> = opened
            .lines
            .iter()
            .filter_map(|line| match line {
                RunEvent::Line { text, .. } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(said.len(), 3, "{said:?}");
        assert_eq!(said[2], "a word on stderr");
        // And what comes next is told, as to a page that was there all along.
        let before = here.fake.told.lock().unwrap().len();
        run.say("intentic: [starting-container] starting the sandbox...");
        let told = here.fake.told.lock().unwrap();
        assert!(told[before..]
            .iter()
            .any(|told| matches!(told, Told::View(Some(_)))));
        exited(Some(0))
    });
    here.hand_over(work("live"));
    assert_eq!(here.did_of("run"), ["run live"]);
}

#[test]
fn nothing_told_noted_or_shown_carries_the_code_or_the_token() {
    let here = launch();
    here.next_run(|here, run| {
        run.say("intentic: [claiming-code] redeeming the setup code...");
        run.complain("error: claiming s3cr3t-code failed");
        here.desk.act(ID, "stop");
        exited(Some(1))
    });
    here.hand_over(SetupArgs {
        cf_token: Some("s3cr3t-token".into()),
        ..work("s3cr3t-code")
    });
    here.act("dismiss");
    let mut said: Vec<String> = Vec::new();
    for told in here.fake.told.lock().unwrap().iter() {
        said.push(match told {
            Told::View(view) => json!(view).to_string(),
            Told::Report(report) => json!(report).to_string(),
            Told::Process(process) => json!(process).to_string(),
            Told::ProcessGone(id) => id.clone(),
        });
    }
    for (event, facts) in here.fake.notes.lock().unwrap().iter() {
        said.push(format!("{event} {}", json!(facts)));
    }
    assert!(said.len() > 10);
    for said in said {
        assert!(!said.contains("s3cr3t"), "{said}");
    }
}

/* A COMMAND THAT SAYS IT FAILED AND LEAVES ITS SETUP HANGING. */

const FAILED: &str = "Command failed, exit code 1: winget install";

#[test]
fn a_run_whose_command_failed_is_ended_two_seconds_later_and_not_before() {
    let here = launch();
    here.next_run(|here, _| {
        let now = Instant::now();
        let failed = Line::read(FAILED);
        here.desk.hear(ID, Stream::Stderr, &failed, now);
        here.desk.beat(now + Duration::from_millis(1_900));
        assert_eq!(here.did_of("stop"), [""; 0]);
        here.desk.beat(now + Duration::from_millis(2_000));
        assert_eq!(here.did_of("stop").len(), 1);
        // Once, however long it takes to die.
        here.desk.beat(now + Duration::from_secs(9));
        assert_eq!(here.did_of("stop").len(), 1);
        exited(None)
    });
    here.hand_over(work("live"));
    let card = here.card();
    assert_eq!(card.state, "failed");
    assert!(card.error.is_some_and(|why| why.contains("winget install")));
}

#[test]
fn a_run_that_goes_on_after_a_failed_command_is_left_to() {
    let here = launch();
    here.next_run(|here, run| {
        let now = Instant::now();
        let failed = Line::read(FAILED);
        here.desk.hear(ID, Stream::Stderr, &failed, now);
        run.say("intentic: [pulling-image] downloading the sandbox image");
        here.desk.beat(now + Duration::from_secs(9));
        assert_eq!(here.did_of("stop"), [""; 0]);
        assert_eq!(here.card().error, None);
        exited(Some(0))
    });
    here.hand_over(work("live"));
    assert_eq!(here.did_of("made"), ["made on live"]);
}

/* WHAT IS ASKED FIRST. */

#[test]
fn a_go_ahead_runs_it_again_agreed_from_where_the_bar_stood_with_the_list_still_up() {
    let here = launch();
    here.next_run(|here, run| {
        run.say("intentic: [checking-docker] checking this computer...");
        run.say(r#"intentic-requirement: {"id":"docker","title":"Install Docker","action":"fixElevated"}"#);
        here.desk.beat(Instant::now() + Duration::from_secs(20));
        exited(Some(NEEDS_CONSENT))
    });
    here.hand_over(work("live"));
    let card = here.card();
    assert!(card.requirements_shown && card.awaiting_consent && card.error.is_none());
    assert_eq!(here.last_report().waiting_for.as_deref(), Some("consent"));
    assert_eq!(
        here.last_report().requirements,
        Some(vec!["docker".to_string()])
    );
    let asked = here.noted("desktop_requirements_shown");
    assert_eq!(asked.len(), 1);
    assert_eq!(
        asked[0]["requirementActions"],
        json!({ "docker": "fixElevated" })
    );
    here.next_run(|here, _| {
        assert_eq!(here.card().requirements[0].id, "docker");
        exited(Some(0))
    });
    here.act("consent");
    assert_eq!(here.did_of("run"), ["run live", "run live, agreed"]);
    let started = here.noted("desktop_install_started");
    assert_eq!(started[1]["trigger"], json!("consent"));
    assert_eq!(started[1]["consented"], json!(true));
    assert!(started[1]["fromPercent"]
        .as_f64()
        .is_some_and(|from| from > 0.0));
}

#[test]
fn a_stop_pressed_before_the_script_is_up_ends_it_once_it_is() {
    let here = launch();
    here.desk.arrive(work("live"));
    let run = here.desk.turn(ID, None).expect("it runs");
    here.desk.act(ID, "stop");
    assert_eq!(here.did_of("stop"), [""; 0]);
    here.next_run(|here, _| {
        here.desk.beat(Instant::now());
        assert_eq!(here.did_of("stop").len(), 1);
        exited(None)
    });
    (run.go)();
    assert_eq!(here.card().state, "stopped");
}
