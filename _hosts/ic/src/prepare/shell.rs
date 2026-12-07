// See plan.rs's header: the encoders are asserted on every runner, the runners only exist on Windows.
#![cfg_attr(not(windows), allow(dead_code))]

/* HOW THIS BINARY TALKS TO WINDOWS — one shape for every call, and it is not a quoted command line. */

#[cfg(windows)]
use std::process::{Command, Stdio};

/// The encoding every script here is run with, shared with the desktop app (`intentic-docker-host`).
pub use intentic_docker_host::powershell::encoded;

/* CLIXML — POWERSHELL'S OTHER OUTPUT FORMAT, WHICH ARRIVES UNINVITED AND IS NOT OPTIONAL TO HANDLE. */

/// Every script's first two lines. `$ProgressPreference` is the fix; `$ErrorActionPreference` is set here so
/// that a script which does not say otherwise behaves the same way the elevated ones already did.
const PREAMBLE: &str =
    "$ProgressPreference = 'SilentlyContinue'\n$ErrorActionPreference = 'Continue'\n";

/// Drop any CLIXML document from captured text, leaving the rest exactly as it was. Pure, and tested on every
/// runner: this is a parser for somebody else's format, which is not something to find out about on Windows.
pub fn strip_clixml(text: &str) -> String {
    if !text.contains("CLIXML") && !text.contains("<Objs") {
        return text.to_string();
    }
    let mut kept: Vec<&str> = Vec::new();
    // The document is normally one line after its header, but nothing promises that, so the end is looked for
    // rather than assumed.
    let mut inside = false;
    for line in text.lines() {
        let trimmed = line.trim_start();
        if inside {
            inside = !trimmed.contains("</Objs>");
            continue;
        }
        if trimmed.starts_with("#< CLIXML") || trimmed.starts_with("<Objs") {
            inside = !trimmed.contains("</Objs>");
            continue;
        }
        kept.push(line);
    }
    kept.join("\n")
}

/// What a run of PowerShell came back with. Non-zero is ordinary here — half of these calls are probes whose
/// "no" arrives as an exit code — so this is a value, not an error.
#[cfg(windows)]
pub struct Output {
    pub ok: bool,
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// The UAC prompt was dismissed. Windows' own ERROR_CANCELLED, reused so the elevated wrapper can report
/// "the user said no" as something other than "the command failed".
#[cfg(windows)]
pub const CANCELLED: i32 = 1223;

#[cfg(windows)]
fn powershell() -> Command {
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
    ]);
    command
}

/// Run a script as this user and capture it. Every script is run behind [`PREAMBLE`] and every capture comes
/// back through [`strip_clixml`], so no caller has to remember either.
#[cfg(windows)]
pub fn run(script: &str) -> Output {
    let result = powershell()
        .args(["-EncodedCommand", &encoded(&format!("{PREAMBLE}{script}"))])
        .stdin(Stdio::null())
        .output();
    match result {
        Ok(output) => Output {
            ok: output.status.success(),
            code: output.status.code().unwrap_or(-1),
            stdout: strip_clixml(&String::from_utf8_lossy(&output.stdout)),
            stderr: strip_clixml(&String::from_utf8_lossy(&output.stderr)),
        },
        Err(error) => Output {
            ok: false,
            code: -1,
            stdout: String::new(),
            stderr: format!("could not run powershell: {error}"),
        },
    }
}

/// The same, with a deadline: for a probe that must not hang the flow reading it (a WSL that stopped answering makes
/// `wsl --status` inside the probe wait for good). A run that is cut off comes back not ok, saying so.
#[cfg(windows)]
pub fn run_within(script: &str, limit: std::time::Duration) -> Output {
    let mut command = powershell();
    command.args(["-EncodedCommand", &encoded(&format!("{PREAMBLE}{script}"))]);
    match crate::docker::bounded(command, limit) {
        Ok(ran) if ran.timed_out => Output {
            ok: false,
            code: -1,
            stdout: String::new(),
            stderr: format!("it did not answer within {} seconds", limit.as_secs()),
        },
        Ok(ran) => Output {
            ok: ran.code == Some(0),
            code: ran.code.unwrap_or(-1),
            stdout: strip_clixml(&ran.stdout),
            stderr: strip_clixml(&ran.stderr),
        },
        Err(fail) => Output {
            ok: false,
            code: -1,
            stdout: String::new(),
            stderr: fail.0,
        },
    }
}

/* `Start-Process -Verb RunAs` is the only way to raise a process from a non-elevated one, and it hands back an exit code and nothing else. */

/// Where an elevated run is, as seen from the side that asked for it. The permission prompt and the work behind
/// it are one blocking call to Windows; these are the only two things that can be told apart from outside it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Elevation {
    /// Windows' prompt is up and nobody has answered it, for this long.
    Asking(std::time::Duration),
    /// The prompt was answered with Yes and the script has been running for this long.
    Running(std::time::Duration),
}

/// What [`run_elevated_watched`] reports when Windows' permission prompt closed ITSELF: nobody answered it. Windows' own
/// ERROR_TIMEOUT, reused the way [`CANCELLED`] reuses ERROR_CANCELLED.
#[cfg(windows)]
pub const UNANSWERED: i32 = 1460;

/// How long Windows leaves its permission prompt up before closing it by itself (two minutes; a fresh Windows 11 26H2
/// VM measured 2:04 from asking to the close), less a margin, so a No given in the last seconds is still a No.
const PROMPT_LIFETIME: std::time::Duration = std::time::Duration::from_secs(110);

/// Whether an elevated run that came back cancelled was a prompt nobody answered rather than a No: Windows reports both
/// as ERROR_CANCELLED, and only the clock tells them apart. A prompt answered Yes is neither. Pure.
pub fn unanswered(code: i32, granted: bool, waited: std::time::Duration) -> bool {
    code == 1223 && !granted && waited >= PROMPT_LIFETIME
}

/// How often the waiting side looks, and so how often [`run_elevated_watched`]'s `tick` is called.
#[cfg(windows)]
const WATCH_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/* Run a script elevated, with somebody told once a second where it is. */
// The elevated child's first act is to create a file beside its transcript; that file existing is the prompt
// having been answered. A file of its own rather than a line in the transcript: Windows PowerShell's `>>` writes
// UTF-16, and two writers with two encodings in one file is how a transcript stops being readable.
// A prompt that closed itself unanswered is asked ONCE more: the person was making coffee, or the prompt opened behind
// another window (the reported setup's had Brother's crash dialog in front of it), and a second prompt is the chance
// they did not get, where stopping on "nothing was changed" read as if they had said No.
#[cfg(windows)]
pub fn run_elevated_watched(script: &str, tick: &mut dyn FnMut(Elevation)) -> Output {
    let output = run_elevated_once(script, tick);
    if output.code != UNANSWERED {
        return output;
    }
    crate::ui::note(
        "Windows' permission prompt closed itself after two minutes without an answer; asking once more.",
    );
    run_elevated_once(script, tick)
}

#[cfg(windows)]
fn run_elevated_once(script: &str, tick: &mut dyn FnMut(Elevation)) -> Output {
    use std::time::Instant;
    let log = std::env::temp_dir().join(format!("intentic-elevated-{}.log", std::process::id()));
    let granted = log.with_extension("granted");
    let _ = std::fs::remove_file(&log);
    let _ = std::fs::remove_file(&granted);
    let log_path = log.to_string_lossy().replace('\'', "''");
    let granted_path = granted.to_string_lossy().replace('\'', "''");
    // The child gets the same preamble the parent does: it is the one writing the transcript, and a progress
    // record serialised into that file is XML in the middle of the reason a fix failed.
    let child = format!(
        "{PREAMBLE}New-Item -ItemType File -Force -Path '{granted_path}' | Out-Null\n${LOG} = '{log_path}'\n{script}\n"
    );
    let outer = format!(
        "try {{\n  \
           $p = Start-Process -FilePath 'powershell.exe' \
             -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','{encoded}') \
             -Verb RunAs -WindowStyle Hidden -Wait -PassThru\n  \
           exit $p.ExitCode\n\
         }} catch {{\n  exit {CANCELLED}\n}}\n",
        encoded = encoded(&child)
    );
    let asked = Instant::now();
    let mut running_since: Option<Instant> = None;
    let mut output = watched(move || run(&outer), &mut || {
        if running_since.is_none() && granted.exists() {
            running_since = Some(Instant::now());
        }
        tick(match running_since {
            None => Elevation::Asking(asked.elapsed()),
            Some(since) => Elevation::Running(since.elapsed()),
        });
    })
    .unwrap_or_else(|| Output {
        ok: false,
        code: -1,
        stdout: String::new(),
        stderr: "the elevated run stopped unexpectedly".to_string(),
    });
    if let Ok(transcript) = std::fs::read_to_string(&log) {
        output.stdout = strip_clixml(&transcript);
    }
    let granted_at_all = running_since.is_some() || granted.exists();
    if unanswered(output.code, granted_at_all, asked.elapsed()) {
        output.code = UNANSWERED;
    }
    let _ = std::fs::remove_file(&log);
    let _ = std::fs::remove_file(&granted);
    output
}

/// Run a script as this user, with `tick(elapsed)` called once a second until it ends: a long unelevated job (Docker's
/// per-user installer) that a row has to show as moving.
#[cfg(windows)]
pub fn run_watched(script: &str, tick: &mut dyn FnMut(std::time::Duration)) -> Output {
    use std::time::Instant;
    let script = script.to_string();
    let started = Instant::now();
    watched(move || run(&script), &mut || tick(started.elapsed())).unwrap_or_else(|| Output {
        ok: false,
        code: -1,
        stdout: String::new(),
        stderr: "the run stopped unexpectedly".to_string(),
    })
}

/// `work` on a thread of its own, with `tick` called now and then every WATCH_EVERY until it ends: the row's clock. The
/// end is heard the moment it comes (the thread's answer on a channel), not at the next tick. None when the work
/// panicked.
#[cfg(windows)]
fn watched(
    work: impl FnOnce() -> Output + Send + 'static,
    tick: &mut dyn FnMut(),
) -> Option<Output> {
    use std::sync::mpsc::RecvTimeoutError;
    let (done, finished) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = done.send(work());
    });
    // allow(product-polling): the row's clock, which ticks once a second so a long wait never reads as a hang; it ends the moment the work does.
    loop {
        tick();
        match finished.recv_timeout(WATCH_EVERY) {
            Ok(output) => return Some(output),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

/// The PowerShell variable an elevated script appends its output to — `wsl.exe --install *>> $Log`. Named
/// here so the one place that defines it and the several that use it cannot disagree.
pub const LOG: &str = "Log";

#[cfg(test)]
mod tests {
    use super::*;

    /* THE EXACT BYTES A REAL INSTALL PUT ON SOMEBODY'S SCREEN, where the reason should have been. */
    const REPORTED: &str = "\
System error 1379 has occurred.\n\
The specified local group already exists.\n\
#< CLIXML\n\
<Objs Version=\"1.1.0.1\" xmlns=\"http://schemas.microsoft.com/powershell/2004/04\"><Obj S=\"progress\" RefId=\"0\"><TN RefId=\"0\"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N=\"SourceId\">1</I64><PR N=\"Record\"><AV>Preparing modules for first use.</AV><AI>0</AI><Nil /><PI>-1</PI><PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj></Objs>\n";

    #[test]
    fn the_progress_xml_that_buried_a_real_error_message_is_removed() {
        let cleaned = strip_clixml(REPORTED);
        assert!(
            cleaned.contains("The specified local group already exists."),
            "the reason has to survive: {cleaned}"
        );
        assert!(!cleaned.contains("CLIXML"), "got: {cleaned}");
        assert!(!cleaned.contains("Preparing modules"), "got: {cleaned}");
        assert!(
            !cleaned.contains('<'),
            "no XML may be left at all: {cleaned}"
        );
    }

    #[test]
    fn text_without_any_xml_in_it_is_returned_untouched() {
        // The common case by far, and the one where a clever parser would be a liability.
        for ordinary in [
            "",
            "ok\n",
            "System error 1378 has occurred.\n  indented\n\nblank above",
        ] {
            assert_eq!(strip_clixml(ordinary), ordinary);
        }
    }

    #[test]
    fn a_document_split_over_several_lines_is_still_removed_whole() {
        let text =
            "before\n#< CLIXML\n<Objs Version=\"1.1.0.1\">\n<Obj S=\"progress\" />\n</Objs>\nafter";
        assert_eq!(strip_clixml(text), "before\nafter");
        // …and one that never closes must not eat the file looking for an end that is not coming, beyond the
        // document itself — the header is the point of no return either way.
        assert_eq!(strip_clixml("before\n#< CLIXML\n<Objs>\n"), "before");
    }

    /* What makes the noise above impossible in the first place. */
    /* A PROMPT NOBODY SAW IS NOT A NO — the 2:04 a fresh VM measured before Windows closed one by itself. */
    #[test]
    fn a_prompt_that_timed_out_is_told_from_one_that_was_refused() {
        use std::time::Duration;
        assert!(
            unanswered(1223, false, Duration::from_secs(124)),
            "the measured close"
        );
        assert!(
            !unanswered(1223, false, Duration::from_secs(20)),
            "a quick No is a No"
        );
        assert!(
            !unanswered(1223, true, Duration::from_secs(300)),
            "a Yes that later failed is neither"
        );
        assert!(
            !unanswered(0, false, Duration::from_secs(300)),
            "a success is a success"
        );
        assert!(
            !unanswered(1, false, Duration::from_secs(300)),
            "a failure is a failure"
        );
    }

    #[test]
    fn every_script_runs_with_the_progress_stream_switched_off() {
        assert!(PREAMBLE.contains("$ProgressPreference = 'SilentlyContinue'"));
        assert!(PREAMBLE.contains("$ErrorActionPreference = 'Continue'"));
        assert!(PREAMBLE.ends_with('\n'), "it is a prefix, not a statement");
        assert!(PREAMBLE.is_ascii(), "same rule as every other script here");
    }
}
