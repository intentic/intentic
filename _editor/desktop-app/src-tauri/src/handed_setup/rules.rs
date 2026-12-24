//! WHEN A HANDED-OVER SETUP RUNS, WAITS OR IS GIVEN UP, as plain functions of what is known: this PC's own setup first,
//! and then the code's age. Pure.

use intentic_ic_client::Requirement;
use serde::Serialize;

use crate::onboarding::Setup as PcSetup;
use crate::project::Minted;
use crate::setup_link::SetupArgs;
use crate::setup_progress::WaitingFor;
use crate::state::SessionEnd;

/* THE CODE'S AGE. Setup codes last 30 minutes (the platform's setup-code.ts). A setup resumed on one older than 20 asks
 * for a fresh one first, since its claim is still minutes of Docker ahead of it; one that cannot be had (signed out,
 * offline, refused) leaves the old code to run while it has 5 minutes left, and the card saying it ran out past that. */
pub const RENEW_AFTER: u64 = 20 * 60;
pub const RUN_OLD_UNTIL: u64 = 25 * 60;
/// A park this old is not resumed at all, however fresh a code could be: the restart it waited for was cancelled or
/// refused, and whatever the reader did since (the sandbox set up elsewhere, on a hosted machine, or given up on) is not
/// for this app to overrule by installing Docker unasked and claiming the sandbox again. The longest real restart round
/// trip measured was under two hours (PostHog, 2026-10-08).
pub const PARK_LIMIT: u64 = 6 * 60 * 60;

/// How old a parked setup's code is: since it was minted, or, for a setup parked by a version that did not keep that,
/// since the park, the least it can be. Saturating, because a clock that moved backwards over the restart (they do)
/// must read as "just now" rather than as an age of eighteen quintillion seconds.
pub fn code_age(minted_at: Option<u64>, parked_at: u64, now: u64) -> u64 {
    now.saturating_sub(minted_at.unwrap_or(parked_at))
}

/// What asked for a run, for the funnel: the app on a link's arrival or after a restart, or which of the reader's presses
/// (the requirements card's go-ahead or its "Check again", a stopped run's "Try again"), or the app again on a fresh code
/// after the platform refused the last one at the claim, or once this PC was ready. A run that stops on a question and a
/// reader who presses again look the same from the outcome alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Trigger {
    Arrival,
    Resume,
    Consent,
    Recheck,
    Retry,
    Renewed,
    PcReady,
}

/// What a fresh code is asked for: a setup resumed on an old one, or a run whose claim the platform refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RenewFrom {
    Resume,
    Claim,
}

/* WHETHER IT CAN RUN ON THIS PC YET (2026-10-12). On Windows, Docker and WSL for this PC are set up by onboarding.rs (the
 * "Set up this PC" of This computer's card), not by a sandbox's setup run. A setup handed over while this PC still needs
 * that used to do nothing at all: the card offered only "Back" and "Dismiss", and the workspace page waited on a run that
 * never started. Now it is parked, the card for this PC offers this PC's setup, and the parked one carries on by itself
 * once the PC is ready. */

/// Run it now, wait for a PC check that has not answered yet, or let this PC's own setup come first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Gate {
    Go,
    Checking,
    NeedsSetup,
}

/// This PC as onboarding.rs knows it now.
#[derive(Debug, Clone, Default)]
pub struct Pc {
    /// The only system gated.
    pub windows: bool,
    /// The check's state (`ic docker prepare --dry-run`); none while it has not answered.
    pub check: Option<String>,
    pub setup: PcSetup,
}

impl Pc {
    pub fn unanswered(&self) -> bool {
        matches!(self.check.as_deref(), None | Some("checking"))
    }

    pub fn setting_up(&self) -> bool {
        matches!(self.setup, PcSetup::Running { .. })
    }
}

/// The gate, by whether Docker answered just now. Docker answering, whoever installed it (by hand, 2026-10-12), and this
/// PC's own setup having just finished both outrank a check made before them.
pub fn pc_gate(pc: &Pc, docker: bool) -> Gate {
    if !pc.windows || docker || pc.setup == PcSetup::Ready {
        return Gate::Go;
    }
    match pc.check.as_deref() {
        // Deciding before the check has answered is how a setup went ahead on a PC that was not ready.
        None | Some("checking") => Gate::Checking,
        Some("needsSetup") => Gate::NeedsSetup,
        // A PC that cannot run a sandbox, or a check that could not say: the setup's own prepare finds out what is wrong
        // and says so on its requirements card, which also offers a machine we host.
        _ => Gate::Go,
    }
}

/// What a setup parked behind this PC's own waits for. `PcSetup` only while nothing is asked of the reader: that setup
/// running, finished, or not yet known to be needed, after which the parked one carries on by itself. One not started,
/// stopped on a failure or on Windows' permission, waits on the reader's press; a restart or a sign-out it waits on is
/// said as itself. (2026-10-26) Every park was `PcSetup`, and Home's tile for the new sandbox spun over a run that would
/// never start until the reader found This computer's card by themselves.
pub fn parked_waiting_for(pc: &Pc) -> WaitingFor {
    match &pc.setup {
        PcSetup::Running { .. } | PcSetup::Ready => WaitingFor::PcSetup,
        PcSetup::Waiting { for_, .. } => match for_.as_str() {
            "restart" => WaitingFor::Restart,
            "signOut" => WaitingFor::SignOut,
            _ => WaitingFor::Consent,
        },
        PcSetup::Failed { .. } => WaitingFor::Consent,
        PcSetup::Idle if pc.check.as_deref() == Some("needsSetup") => WaitingFor::Consent,
        PcSetup::Idle => WaitingFor::PcSetup,
    }
}

/// What the card's question asks: a restart (or a sign-out the last sign-out did not settle, which the card answers with
/// a restart too), a sign-out, or a go-ahead.
pub fn asks(requirements: &[Requirement], ended: Option<SessionEnd>) -> WaitingFor {
    let any = |action: &str| requirements.iter().any(|held| held.action == action);
    match any("signOut") {
        _ if any("restart") => WaitingFor::Restart,
        true if ended == Some(SessionEnd::SignOut) => WaitingFor::Restart,
        true => WaitingFor::SignOut,
        false => WaitingFor::Consent,
    }
}

/// What the decision reads of a setup.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Due {
    /// Its run goes, or its fresh code is being asked for: neither is started twice.
    pub busy: bool,
    pub asked: Option<Trigger>,
    pub renew: Option<RenewFrom>,
    /// Parked until this PC's own setup is done.
    pub parked: bool,
    pub parked_at: Option<u64>,
    pub minted_at: Option<u64>,
    /// How the ask for a fresh code of a setup resumed went, once it was made.
    pub renewed: Option<bool>,
}

impl Due {
    /// Seconds since it was parked, and its code's age.
    pub fn ages(&self, now: u64) -> (u64, u64) {
        let parked_at = self.parked_at.unwrap_or(now);
        (
            now.saturating_sub(parked_at),
            code_age(self.minted_at, parked_at, now),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Keep,
    /// Kept across a restart until this PC is ready.
    Park(Gate, Trigger),
    Renew(RenewFrom),
    /// Its code ran out, or its park did: the card offers a fresh one, and nothing runs by itself.
    GiveUp {
        too_old: bool,
    },
    Run(Trigger),
}

/// What one setup does now. `gate` is asked last, since it asks Docker.
pub fn decide(due: &Due, now: u64, gate: impl FnOnce() -> Gate) -> Decision {
    if due.busy {
        return Decision::Keep;
    }
    if let Some(from) = due.renew {
        return Decision::Renew(from);
    }
    let Some(trigger) = due.asked.or(due.parked.then_some(Trigger::PcReady)) else {
        return Decision::Keep;
    };
    if trigger == Trigger::Resume {
        let (parked_for, code) = due.ages(now);
        if parked_for > PARK_LIMIT {
            return Decision::GiveUp { too_old: true };
        }
        if code > RENEW_AFTER && due.renewed.is_none() {
            return Decision::Renew(RenewFrom::Resume);
        }
        if code > RUN_OLD_UNTIL && due.renewed != Some(true) {
            return Decision::GiveUp { too_old: false };
        }
    }
    match gate() {
        Gate::Go => Decision::Run(trigger),
        _ if due.asked.is_none() => Decision::Keep,
        shut => Decision::Park(shut, trigger),
    }
}

/// Whether a line says the platform refused the setup code at the claim as unknown or past its thirty minutes: ic's own
/// sentence for it (its platform.rs).
pub fn claim_refused(line: &str) -> bool {
    line.to_ascii_lowercase()
        .contains("setup code is invalid or expired")
}

/* A FRESH CODE FOR THE SAME SANDBOX (2026-10-08).
 *
 * A code lives thirty minutes from its minting (the platform's setup-code.ts), and a Windows setup with two restarts in
 * it can take longer than that: it came back to a code the claim refused, and "Try again" ran the same dead code again.
 * The app mints one itself, with the workspace's session, as it does for a folder's own sandbox (folder_setup.rs). */

/// What asking for a fresh code came back with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FreshCode {
    /// The same setup, on the code the platform hands out for its sandbox now.
    Code(Box<SetupArgs>),
    /// Nobody is signed in here to ask with.
    SignedOut,
    /// The platform said no (a sandbox gone, or not this account's), or the setup names no sandbox to ask for.
    Refused,
    /// No answer at all: the network, as in the first seconds after a sign-in. Worth asking again.
    Unreached,
}

impl FreshCode {
    pub fn word(&self) -> &'static str {
        match self {
            FreshCode::Code(_) => "code",
            FreshCode::SignedOut => "signedOut",
            FreshCode::Refused => "refused",
            FreshCode::Unreached => "unreached",
        }
    }
}

/// The setup on what the platform minted. The platform hands back the code it already holds while that one lives
/// (setup-code.ts `heldCodeFor`), so the same code keeps the age it had; only a new one starts its thirty minutes now.
pub fn renewed(args: &SetupArgs, minted: Minted, now: u64) -> FreshCode {
    match minted {
        Minted::Code { code, .. } => FreshCode::Code(Box::new(SetupArgs {
            minted_at: if code == args.code {
                args.minted_at
            } else {
                Some(now)
            },
            code,
            ..args.clone()
        })),
        Minted::SignedOut => FreshCode::SignedOut,
        Minted::Refused(_) => FreshCode::Refused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: u64 = 60;
    const NOW: u64 = 1_790_000_000;

    fn pc(check: Option<&str>, setup: PcSetup) -> Pc {
        Pc {
            windows: true,
            check: check.map(str::to_string),
            setup,
        }
    }

    fn running() -> PcSetup {
        PcSetup::Running {
            step: None,
            percent: 40,
            needs_you: None,
        }
    }

    fn waiting(for_: &str) -> PcSetup {
        PcSetup::Waiting {
            for_: for_.into(),
            restart_at: None,
        }
    }

    /* A SETUP HANDED OVER TO THIS PC: whether it runs now, waits for the PC check, or waits for this PC's own setup. */

    #[test]
    fn it_runs_at_once_anywhere_but_windows_whatever_the_check_says() {
        for check in [None, Some("needsSetup")] {
            let elsewhere = Pc {
                windows: false,
                ..pc(check, PcSetup::Idle)
            };
            assert_eq!(pc_gate(&elsewhere, false), Gate::Go);
        }
    }

    #[test]
    fn it_waits_for_a_check_that_has_not_answered_rather_than_reading_silence_as_a_go_ahead() {
        for check in [None, Some("checking")] {
            assert_eq!(pc_gate(&pc(check, PcSetup::Idle), false), Gate::Checking);
        }
    }

    #[test]
    fn it_waits_for_this_pcs_own_setup_when_the_check_says_it_is_needed() {
        let needs = pc(Some("needsSetup"), PcSetup::Idle);
        assert_eq!(pc_gate(&needs, false), Gate::NeedsSetup);
    }

    #[test]
    fn it_runs_once_docker_answers_whoever_installed_it_whatever_an_older_check_says() {
        for check in [None, Some("needsSetup")] {
            assert_eq!(pc_gate(&pc(check, PcSetup::Idle), true), Gate::Go);
        }
    }

    #[test]
    fn it_runs_once_this_pcs_own_setup_says_it_is_done_whatever_the_check_before_it_said() {
        let gate = |check, setup| pc_gate(&pc(check, setup), false);
        assert_eq!(gate(Some("needsSetup"), PcSetup::Ready), Gate::Go);
        assert_eq!(gate(Some("needsSetup"), running()), Gate::NeedsSetup);
        assert_eq!(gate(None, waiting("admin")), Gate::Checking);
    }

    #[test]
    fn it_runs_on_a_ready_pc_and_on_one_whose_own_prepare_has_to_say_why_not() {
        for check in ["ready", "unknown", "cantRun"] {
            assert_eq!(pc_gate(&pc(Some(check), PcSetup::Idle), false), Gate::Go);
        }
    }

    /* PARKED BEHIND THIS PC'S OWN SETUP, as the workspace page is told: Home's tile spins only while nothing is asked of
     * the reader, and wears its "needs you" mark while the card waits on a press. */

    #[test]
    fn a_parked_one_carries_on_by_itself_while_this_pcs_setup_runs_or_is_not_known_to_be_needed() {
        for seen in [
            pc(Some("needsSetup"), running()),
            pc(Some("needsSetup"), PcSetup::Ready),
            pc(Some("checking"), PcSetup::Idle),
            pc(None, PcSetup::Idle),
        ] {
            assert_eq!(parked_waiting_for(&seen), WaitingFor::PcSetup);
        }
    }

    #[test]
    fn a_parked_one_waits_on_the_reader_while_this_pcs_setup_is_offered_or_stopped() {
        let failed = PcSetup::Failed {
            reason: "WSL would not start".into(),
        };
        for setup in [PcSetup::Idle, failed, waiting("admin")] {
            let seen = pc(Some("needsSetup"), setup);
            assert_eq!(parked_waiting_for(&seen), WaitingFor::Consent);
        }
    }

    #[test]
    fn a_restart_or_a_sign_out_this_pcs_setup_waits_on_is_said_as_itself() {
        let waits = |for_| parked_waiting_for(&pc(Some("needsSetup"), waiting(for_)));
        assert_eq!(waits("restart"), WaitingFor::Restart);
        assert_eq!(waits("signOut"), WaitingFor::SignOut);
    }

    #[test]
    fn a_sign_out_the_last_one_did_not_settle_is_asked_as_a_restart() {
        let asking = |action: &str| {
            vec![Requirement {
                id: "docker-users".into(),
                action: action.into(),
                ..Requirement::default()
            }]
        };
        let signed_out = Some(SessionEnd::SignOut);
        assert_eq!(asks(&asking("signOut"), None), WaitingFor::SignOut);
        assert_eq!(asks(&asking("signOut"), signed_out), WaitingFor::Restart);
        assert_eq!(asks(&asking("restart"), None), WaitingFor::Restart);
        assert_eq!(asks(&asking("fixElevated"), None), WaitingFor::Consent);
    }

    /* THE CODE, across however many restarts it was parked over. */

    fn resumed(code_minutes: u64) -> Due {
        Due {
            asked: Some(Trigger::Resume),
            parked_at: Some(NOW - MINUTE),
            minted_at: Some(NOW - code_minutes * MINUTE),
            ..Due::default()
        }
    }

    fn decided(due: &Due) -> Decision {
        decide(due, NOW, || Gate::Go)
    }

    #[test]
    fn a_parked_codes_age_runs_from_its_minting_not_from_the_last_park() {
        // Minted at 1000, parked again at 2500 after a second restart, resumed at 2800: 30 minutes old, not 5.
        assert_eq!(code_age(Some(1_000), 2_500, 2_800), 1_800);
        // A file from before the minting was kept: the park is the least it can be.
        assert_eq!(code_age(None, 2_500, 2_800), 300);
        // A clock that went backwards over the restart reads as just now.
        assert_eq!(code_age(Some(3_000), 2_500, 2_800), 0);
    }

    #[test]
    fn a_young_code_runs_as_it_is() {
        for minutes in [5, 20] {
            assert_eq!(decided(&resumed(minutes)), Decision::Run(Trigger::Resume));
        }
    }

    #[test]
    fn a_code_past_twenty_minutes_is_renewed_first_and_once() {
        let mut due = resumed(21);
        assert_eq!(decided(&due), Decision::Renew(RenewFrom::Resume));
        // The platform handed back the code it still held: no reason to ask again.
        due.renewed = Some(true);
        assert_eq!(decided(&due), Decision::Run(Trigger::Resume));
    }

    #[test]
    fn with_no_fresh_code_the_old_one_runs_while_it_has_minutes_left() {
        let without = |minutes| Due {
            renewed: Some(false),
            ..resumed(minutes)
        };
        assert_eq!(decided(&without(25)), Decision::Run(Trigger::Resume));
        assert_eq!(decided(&without(26)), Decision::GiveUp { too_old: false });
    }

    #[test]
    fn a_park_past_six_hours_is_given_up_however_fresh_a_code_could_be() {
        let mut due = Due {
            parked_at: Some(NOW - PARK_LIMIT),
            ..resumed(5)
        };
        assert_eq!(decided(&due), Decision::Run(Trigger::Resume));
        due.parked_at = Some(NOW - PARK_LIMIT - 1);
        assert_eq!(decided(&due), Decision::GiveUp { too_old: true });
    }

    #[test]
    fn a_park_for_this_pcs_own_setup_runs_when_the_gate_opens_and_is_parked_once() {
        let parked = Due {
            parked: true,
            ..Due::default()
        };
        let at = |due: &Due, gate| decide(due, NOW, || gate);
        assert_eq!(at(&parked, Gate::Checking), Decision::Keep);
        assert_eq!(at(&parked, Gate::Go), Decision::Run(Trigger::PcReady));
        // A setup resumed after a restart that finds this PC's own setup still ahead of it waits again.
        assert_eq!(
            at(&resumed(5), Gate::NeedsSetup),
            Decision::Park(Gate::NeedsSetup, Trigger::Resume)
        );
    }

    #[test]
    fn a_run_going_or_a_code_being_asked_for_is_left_alone_and_a_stop_waits_for_its_reader() {
        let busy = Due {
            busy: true,
            ..resumed(5)
        };
        assert_eq!(decided(&busy), Decision::Keep);
        assert_eq!(decided(&Due::default()), Decision::Keep);
        // The gate asks Docker, so nothing asks it that does not need its answer.
        let kept = decide(&Due::default(), NOW, || panic!("asked for nothing"));
        assert_eq!(kept, Decision::Keep);
    }

    #[test]
    fn a_refused_claim_is_told_by_ics_own_sentence() {
        assert!(claim_refused("error: the setup code is invalid or expired — codes last 30 minutes. Copy a fresh command from where you got this one."));
        for other in [
            "error: Docker Desktop is not running.",
            "error: could not reach the platform at https://api.intentic.dev to redeem the setup code.",
            // Another machine holding the code is a refusal no fresh code would change.
            "error: this setup code was already used on another machine",
        ] {
            assert!(!claim_refused(other));
        }
    }

    #[test]
    fn a_fresh_code_carries_the_same_setup_and_starts_its_own_thirty_minutes() {
        let args = SetupArgs {
            // The profile the setup came with rides the fresh code too: the platform seeds the sandbox from it.
            profile: Some("desk".into()),
            minted_at: Some(1_000),
            ..super::super::tests::args("dead")
        };
        let minted = |code: &str| Minted::Code {
            code: code.into(),
            slug: None,
            hostname: None,
        };
        let on = |code: &str, minted_at| {
            FreshCode::Code(Box::new(SetupArgs {
                code: code.into(),
                minted_at: Some(minted_at),
                ..args.clone()
            }))
        };
        assert_eq!(renewed(&args, minted("fresh"), 3_000), on("fresh", 3_000));
        // The platform hands back the code it still holds while that one lives: same code, same age.
        assert_eq!(renewed(&args, minted("dead"), 3_000), on("dead", 1_000));
        assert_eq!(
            renewed(&args, Minted::SignedOut, 3_000),
            FreshCode::SignedOut
        );
        let gone = Minted::Refused("gone".into());
        assert_eq!(renewed(&args, gone, 3_000), FreshCode::Refused);
    }
}
