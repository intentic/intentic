use std::cell::RefCell;
use std::collections::{BTreeMap, VecDeque};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};

use super::idle::{self, Reading};
use super::receive::{self, Carried, Hands, Mode};
use super::stream::{self, Section, Tally};
use super::warm::{self, Going, SourceHands};
use super::wire::{self, Kind};
use super::{delta, Manifest, Plan, PlanVolume, VERSION};
use crate::logfile::Log;
use crate::util::{Fail, Result};

/* A WARM MOVE END TO END WITHOUT AN ENGINE: the source's passes (warm.rs) and the target's reading (receive.rs) over a
real socket, each volume a folder, the look the real delta.rs SCRIPT under GNU find and sort, the copies GNU tar with the
very flags the helpers use. What it proves is the protocol and the delta: the target's folder ends equal to the source's
after files are added, rewritten in place (same size), removed and turned into folders between the warm pass and the
stop; the pass under stop carries only those; and a move back onto the copy kept carries only what changed since it
arrived. */

const SLUG: &str = "s";
const VOLUME: &str = "intentic-work-s";

/// The look's script pointed at a folder, its scratch file beside it.
fn look_command(dir: &Path, scratch: &Path) -> Command {
    let script = delta::SCRIPT
        .replacen("cd /v", &format!("cd '{}'", dir.display()), 1)
        .replace("/tmp/i", &scratch.display().to_string());
    let mut command = Command::new("sh");
    command.args(["-c", &script]);
    command
}

/// Whether this machine has the GNU find and tar the helper image runs: a test returns early without them (a Mac's BSD
/// tools take other flags), and Linux CI, which has them, runs every one.
fn gnu_tools_here() -> bool {
    let ran = |args: &[&str]| {
        Command::new(args[0])
            .args(&args[1..])
            .output()
            .is_ok_and(|out| {
                out.status.success() && String::from_utf8_lossy(&out.stdout).contains("GNU")
            })
    };
    ran(&["find", "--version"]) && ran(&["tar", "--version"])
}

fn plan(volumes: &[&str]) -> Plan {
    Plan {
        v: VERSION,
        slug: SLUG.into(),
        image: "img".into(),
        base_image: "img".into(),
        base_digest: None,
        image_digest: None,
        recipe: None,
        carry_image: false,
        volumes: volumes
            .iter()
            .map(|name| PlanVolume {
                name: name.to_string(),
                destination: "/work".into(),
                docker_data: false,
                bytes: 0,
                labels: BTreeMap::new(),
            })
            .collect(),
        bytes: 0,
        running: true,
        key_id: None,
        backup_key: false,
        reachable: false,
        ic_version: "test".into(),
        from: "rog".into(),
        arch: None,
    }
}

/// The source: each volume a folder under `root`; `before_stop` runs as the sandbox would go down (its last writes).
struct Folders {
    root: PathBuf,
    scratch: tempfile::TempDir,
    readings: VecDeque<Reading>,
    before_stop: Option<Box<dyn FnOnce(&Path)>>,
    stopped: Rc<RefCell<bool>>,
}

impl Folders {
    fn dir(&self, volume: &str) -> PathBuf {
        self.root.join(volume)
    }
}

impl SourceHands for Folders {
    fn look(&mut self, volume: &PlanVolume, out: &Path, strict: bool) -> Result<()> {
        let (code, said) = stream::capture_to(
            look_command(&self.dir(&volume.name), &self.scratch.path().join("i")),
            None,
            out,
            Duration::from_secs(60),
        )?;
        warm::look_outcome(code, strict, &said, &volume.name)
    }

    fn reader(&mut self, volume: &PlanVolume, live: bool) -> Command {
        let mut command = Command::new("tar");
        command.args(warm::tar_list_flags(
            &self.dir(&volume.name).display().to_string(),
            live,
        ));
        command
    }

    fn reader_gone(&mut self) {}

    fn image(&mut self, _image: &str) -> (Command, u64) {
        unreachable!("no image rides these moves")
    }

    fn idle(&mut self) -> Reading {
        self.readings.pop_front().unwrap_or(Reading::Idle)
    }

    fn stop(&mut self) -> Result<()> {
        if let Some(writes) = self.before_stop.take() {
            writes(&self.dir(VOLUME));
        }
        *self.stopped.borrow_mut() = true;
        Ok(())
    }

    fn stopped(&mut self) -> Result<(Plan, Value, Option<String>)> {
        Ok((plan(&[VOLUME]), json!({}), None))
    }

    fn keys(&mut self) -> Result<Vec<Vec<u8>>> {
        Ok(vec![[&[1u8][..], b"key"].concat()])
    }
}

/// The target: each volume a folder under `root`, every section's tar kept beside it to be read back.
struct Landing {
    root: PathBuf,
    staging: PathBuf,
    /// Volumes already here (a copy kept from an earlier move away).
    kept: Vec<String>,
    sections: Rc<RefCell<Vec<PathBuf>>>,
    began: Option<Mode>,
}

impl Landing {
    fn dir(&self, volume: &str) -> PathBuf {
        self.root.join(volume)
    }
}

impl Hands for Landing {
    fn begin(&mut self, mode: Mode, base: &[String]) -> Result<Vec<String>> {
        self.began = Some(mode);
        std::fs::create_dir_all(&self.staging)?;
        if mode == Mode::Cold {
            for volume in &self.kept {
                let _ = std::fs::remove_dir_all(self.dir(volume));
            }
            return Ok(Vec::new());
        }
        let taken: Vec<String> = base
            .iter()
            .filter(|v| self.kept.contains(v))
            .cloned()
            .collect();
        for volume in self.kept.iter().filter(|v| !taken.contains(v)) {
            let _ = std::fs::remove_dir_all(self.dir(volume));
        }
        Ok(taken)
    }

    fn create_volume(&mut self, name: &str, _labels: &BTreeMap<String, String>) -> Result<()> {
        std::fs::create_dir_all(self.dir(name))?;
        Ok(())
    }

    fn writer(&mut self, name: &str, _docker_data: bool) -> Result<Command> {
        let mut sections = self.sections.borrow_mut();
        let tar = self.root.join(format!("section-{}.tar", sections.len()));
        sections.push(tar.clone());
        let mut command = Command::new("sh");
        command.args([
            "-c",
            &format!(
                "cat > '{tar}' && tar -C '{dir}' --numeric-owner -xpf '{tar}'",
                tar = tar.display(),
                dir = self.dir(name).display()
            ),
        ]);
        Ok(command)
    }

    fn image_loader(&mut self) -> Command {
        unreachable!("no image rides these moves")
    }

    fn image_here(&mut self, _image: &str) -> bool {
        false
    }

    fn remove(&mut self, name: &str, _docker_data: bool, paths: &[&[u8]]) -> Result<()> {
        let list = self.root.join("removals");
        std::fs::write(
            &list,
            paths
                .iter()
                .flat_map(|p| [*p, b"\0"])
                .flatten()
                .copied()
                .collect::<Vec<u8>>(),
        )?;
        let ran = Command::new("sh")
            .args([
                "-c",
                &format!(
                    "cd '{}' && xargs -0 -r rm -rf -- < '{}'",
                    self.dir(name).display(),
                    list.display()
                ),
            ])
            .status()?;
        if !ran.success() {
            return Err(Fail("rm failed".into()));
        }
        Ok(())
    }

    fn cold_manifest(&mut self, name: &str, _docker_data: bool) -> Result<(u64, String)> {
        // The cold manifest of these folders, by the look: the cold path only compares what both sides said.
        let out = self.root.join(format!("{name}.cold.idx"));
        let (code, said) = stream::capture_to(
            look_command(&self.dir(name), &self.root.join("ci")),
            None,
            &out,
            Duration::from_secs(60),
        )?;
        warm::look_outcome(code, true, &said, name)?;
        let (files, hash, _) = delta::manifest(&mut delta::Reader::new(std::io::BufReader::new(
            std::fs::File::open(&out)?,
        ))?)?;
        Ok((files, hash))
    }

    fn look(&mut self, name: &str, _docker_data: bool) -> Result<PathBuf> {
        let out = super::arrival::index(&self.staging, name);
        let (code, said) = stream::capture_to(
            look_command(&self.dir(name), &self.root.join("li")),
            None,
            &out,
            Duration::from_secs(60),
        )?;
        warm::look_outcome(code, true, &said, name)?;
        Ok(out)
    }

    fn writer_gone(&mut self) {}
}

/// A clock that moves only when slept on.
struct Fake(Duration);

impl idle::Clock for Fake {
    fn elapsed(&self) -> Duration {
        self.0
    }
    fn sleep(&mut self, how_long: Duration) {
        self.0 += how_long;
    }
}

/// Every entry of a folder: its path, type, mode and content (or link target), sorted.
fn snapshot(dir: &Path) -> Vec<String> {
    let out = Command::new("sh")
        .args([
            "-c",
            &format!(
                "cd '{}' && find . -printf '%y %m %p %l\\n' | LC_ALL=C sort && find . -type f -exec sha256sum {{}} + | LC_ALL=C sort -k2",
                dir.display()
            ),
        ])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::to_string)
        .collect()
}

/// What a section's tar holds, by path.
fn holds(tar: &Path) -> Vec<String> {
    let out = Command::new("tar").args(["-tf"]).arg(tar).output().unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|line| line.trim_end_matches('/').to_string())
        .collect()
}

struct Moved {
    sent: Result<warm::Went>,
    taken: Result<Carried>,
    sections: Vec<PathBuf>,
    stopped: bool,
    staging: PathBuf,
}

/// One warm move of `from/VOLUME` into `to/VOLUME` over a socket pair.
#[allow(clippy::too_many_arguments)]
fn warm_move(
    from: &Path,
    to: &Path,
    base: Vec<(String, PathBuf)>,
    kept: Vec<String>,
    readings: Vec<Reading>,
    when_idle: bool,
    policy: idle::Policy,
    before_stop: Option<Box<dyn FnOnce(&Path) + Send>>,
) -> Moved {
    let (mut source_session, mut target_session) = wire::pair("move-1");
    let (mut source_end, mut target_end) = UnixStream::pair().unwrap();
    let to = to.to_path_buf();
    let staging = to.join("arriving");
    let staging_for_target = staging.clone();
    let target = std::thread::spawn(move || {
        let sections = Rc::new(RefCell::new(Vec::new()));
        let mut landing = Landing {
            root: to,
            staging: staging_for_target,
            kept,
            sections: Rc::clone(&sections),
            began: None,
        };
        let taken = receive::take(
            &mut target_session,
            &mut target_end,
            "move-1",
            &plan(&[VOLUME]),
            false,
            &mut landing,
        );
        let sections = sections.borrow().clone();
        (taken, sections)
    });
    let log_file = tempfile::NamedTempFile::new().unwrap();
    let log = Log::append(log_file.path()).unwrap();
    let stopped = Rc::new(RefCell::new(false));
    let mut folders = Folders {
        root: from.to_path_buf(),
        scratch: tempfile::tempdir().unwrap(),
        readings: readings.into(),
        before_stop: before_stop.map(|writes| writes as Box<dyn FnOnce(&Path)>),
        stopped: Rc::clone(&stopped),
    };
    let going = Going {
        move_id: "move-1".into(),
        plan: plan(&[VOLUME]),
        inspect: json!({}),
        record: None,
        image: false,
        fresh_nix: false,
        base,
        when_idle,
        running: true,
    };
    let mut journal_said_stopped = false;
    let sent = warm::send(
        &mut source_session.send,
        &mut source_end,
        going,
        &mut folders,
        &mut || {
            journal_said_stopped = true;
            Ok(())
        },
        policy,
        &mut Fake(Duration::ZERO),
        &log,
    );
    let sent = sent.and_then(|went| {
        source_session.send.end(&mut source_end)?;
        Ok(went)
    });
    if let Err(Fail(reason)) = &sent {
        warm::abort(&mut source_session.send, &mut source_end, reason);
    }
    drop(source_end);
    let (taken, sections) = target.join().unwrap();
    let went_down = *stopped.borrow();
    assert_eq!(journal_said_stopped, went_down);
    Moved {
        sent,
        taken,
        sections,
        stopped: went_down,
        staging,
    }
}

const QUICK: idle::Policy = idle::Policy {
    cap: Duration::from_secs(3600),
    poll: Duration::from_secs(5),
    tell_every: Duration::from_secs(30),
    refresh_every: Duration::from_secs(10),
};

/// A sandbox's volume: a few files, a big one, a link, a nested folder.
fn fill(dir: &Path) {
    std::fs::create_dir_all(dir.join("src/deep")).unwrap();
    std::fs::write(dir.join("README"), b"hello\n").unwrap();
    std::fs::write(dir.join("big.bin"), vec![7u8; 300_000]).unwrap();
    std::fs::write(dir.join("src/deep/pkg.json"), br#"{"version":"1.2.3"}"#).unwrap();
    std::fs::write(dir.join("src/gone.txt"), b"bye").unwrap();
    std::fs::write(dir.join("src/becomes-dir"), b"file").unwrap();
    std::os::unix::fs::symlink("README", dir.join("link")).unwrap();
}

/// The sandbox's last writes before it stops: one of each kind of change.
fn last_writes(dir: &Path) {
    // Rewritten in place, same size: only the ctime says so (npm's fixed mtimes would hide it from a size+mtime check).
    std::fs::write(dir.join("src/deep/pkg.json"), br#"{"version":"1.2.4"}"#).unwrap();
    std::fs::write(dir.join("added.txt"), b"new").unwrap();
    std::fs::remove_file(dir.join("src/gone.txt")).unwrap();
    std::fs::remove_file(dir.join("src/becomes-dir")).unwrap();
    std::fs::create_dir(dir.join("src/becomes-dir")).unwrap();
    std::fs::write(dir.join("src/becomes-dir/inside"), b"x").unwrap();
}

/// Past the racy window, so what was written before it is measured by its attributes alone (delta.rs RACY_SECS).
fn past_racy_window() {
    std::thread::sleep(Duration::from_millis(
        (delta::RACY_SECS * 1000.0) as u64 + 300,
    ));
}

#[test]
fn a_warm_move_copies_while_running_and_sends_only_the_last_changes_under_stop() {
    if !gnu_tools_here() {
        return;
    }
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    fill(&a.path().join(VOLUME));
    past_racy_window();
    let moved = warm_move(
        a.path(),
        b.path(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        false,
        QUICK,
        Some(Box::new(|dir: &Path| {
            past_racy_window();
            last_writes(dir);
        })),
    );
    moved.sent.unwrap();
    let carried = moved.taken.unwrap();
    assert!(moved.stopped);
    assert_eq!(carried.mode, Mode::Warm);
    assert_eq!(carried.looked, [VOLUME]);
    assert_eq!(carried.at_rest_key.as_deref(), Some(b"key".as_slice()));
    assert!(carried.manifest.warm.as_ref().is_some_and(|warm| warm.last));
    assert_eq!(
        snapshot(&a.path().join(VOLUME)),
        snapshot(&b.path().join(VOLUME))
    );
    // The warm pass carried the whole volume, the pass under stop only what changed and the folders whose entries
    // changed (`src/deep` did not: a file rewritten in place leaves its folder as it was).
    assert_eq!(moved.sections.len(), 2);
    let warm_pass = holds(&moved.sections[0]);
    assert!(
        warm_pass.contains(&"./big.bin".to_string())
            && warm_pass.contains(&"./src/gone.txt".to_string())
    );
    let mut last = holds(&moved.sections[1]);
    last.sort();
    assert_eq!(
        last,
        [
            ".",
            "./added.txt",
            "./src",
            "./src/becomes-dir",
            "./src/becomes-dir/inside",
            "./src/deep/pkg.json"
        ]
    );
    // The look the target checked its copy by is kept as the arrival a move back starts from.
    assert!(super::arrival::index(&moved.staging, VOLUME).is_file());
}

#[test]
fn a_move_back_onto_the_kept_copy_sends_only_what_changed_since_it_arrived() {
    if !gnu_tools_here() {
        return;
    }
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    fill(&a.path().join(VOLUME));
    past_racy_window();
    // There: a → b, warm. a keeps its copy (the folder as it was under stop); b keeps its arrival.
    let there = warm_move(
        a.path(),
        b.path(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        false,
        QUICK,
        Some(Box::new(|_: &Path| past_racy_window())),
    );
    there.sent.unwrap();
    there.taken.unwrap();
    let arrived = super::arrival::index(&there.staging, VOLUME);
    let kept_arrival = b.path().join("kept.idx");
    std::fs::copy(&arrived, &kept_arrival).unwrap();
    past_racy_window();
    // The sandbox runs on b for a while.
    last_writes(&b.path().join(VOLUME));
    past_racy_window();
    // Back: b → a, onto a's kept copy, starting from b's arrival.
    let back = warm_move(
        b.path(),
        a.path(),
        vec![(VOLUME.to_string(), kept_arrival)],
        vec![VOLUME.to_string()],
        Vec::new(),
        false,
        QUICK,
        None,
    );
    back.sent.unwrap();
    let carried = back.taken.unwrap();
    assert_eq!(carried.manifest.warm.as_ref().unwrap().base, [VOLUME]);
    assert_eq!(
        snapshot(&a.path().join(VOLUME)),
        snapshot(&b.path().join(VOLUME))
    );
    // The first pass was changes onto the kept copy, never the whole volume: the big file stayed where it was.
    let first = holds(&back.sections[0]);
    assert!(!first.contains(&"./big.bin".to_string()), "{first:?}");
    assert!(
        first.contains(&"./src/deep/pkg.json".to_string())
            && first.contains(&"./added.txt".to_string())
    );
    for section in &back.sections {
        assert!(!holds(section).contains(&"./big.bin".to_string()));
    }
}

#[test]
fn when_idle_holds_the_stop_refreshes_while_busy_and_gives_up_at_its_cap_leaving_it_running() {
    if !gnu_tools_here() {
        return;
    }
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    fill(&a.path().join(VOLUME));
    // Busy for four readings (20 s on the fake clock: one refresh, at 10 s), then idle: it stops, and the copy is whole.
    let busy = vec![Reading::Busy(1); 4];
    let moved = warm_move(
        a.path(),
        b.path(),
        Vec::new(),
        Vec::new(),
        busy,
        true,
        QUICK,
        Some(Box::new(last_writes)),
    );
    moved.sent.unwrap();
    moved.taken.unwrap();
    assert!(moved.stopped);
    assert_eq!(
        snapshot(&a.path().join(VOLUME)),
        snapshot(&b.path().join(VOLUME))
    );
    // The warm pass, the refresh, the pass under stop.
    assert_eq!(moved.sections.len(), 3);

    // Busy past the cap: never stopped, and the target is told why rather than seeing the stream break.
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    fill(&a.path().join(VOLUME));
    let policy = idle::Policy {
        cap: Duration::from_secs(15),
        refresh_every: Duration::from_secs(3600),
        ..QUICK
    };
    let moved = warm_move(
        a.path(),
        b.path(),
        Vec::new(),
        Vec::new(),
        vec![Reading::Busy(2); 100],
        true,
        policy,
        None,
    );
    let reason = moved.sent.err().unwrap().0;
    assert!(reason.contains("still busy (2 turns running)"), "{reason}");
    assert!(!moved.stopped);
    let theirs = moved.taken.err().unwrap().0;
    assert!(
        theirs.contains("gave up") && theirs.contains("still busy"),
        "{theirs}"
    );
}

/// A source from before the warm move: its manifest says nothing of `warm`, each volume comes whole with the cold
/// manifest to check, and the target reads it exactly as it always did, freeing the copy it kept.
#[test]
fn a_cold_source_is_read_as_the_cold_move() {
    if !gnu_tools_here() {
        return;
    }
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let from = a.path().join(VOLUME);
    fill(&from);
    // An older copy kept here, which a cold move replaces whole.
    std::fs::create_dir_all(b.path().join(VOLUME)).unwrap();
    std::fs::write(b.path().join(VOLUME).join("stale"), b"old").unwrap();
    let (mut source, mut target) = wire::pair("move-1");
    let mut wire_bytes = Vec::new();
    let manifest = Manifest {
        v: VERSION,
        move_id: "move-1".into(),
        plan: plan(&[VOLUME]),
        inspect: json!({}),
        record: None,
        warm: None,
    };
    source
        .send
        .send(
            &mut wire_bytes,
            Kind::Manifest,
            serde_json::to_string(&manifest).unwrap().as_bytes(),
        )
        .unwrap();
    let mut landing_probe = Landing {
        root: a.path().to_path_buf(),
        staging: a.path().join("unused"),
        kept: Vec::new(),
        sections: Rc::new(RefCell::new(Vec::new())),
        began: None,
    };
    let (files, hash) = landing_probe.cold_manifest(VOLUME, false).unwrap();
    let mut tar = Command::new("tar");
    tar.args([
        "-C",
        &from.display().to_string(),
        "--numeric-owner",
        "-cf",
        "-",
        ".",
    ]);
    stream::send(
        &mut source.send,
        &mut wire_bytes,
        Section {
            begin: json!({ "kind": "volume", "name": VOLUME }),
            command: tar,
            input: None,
            finish: json!({ "files": files, "hash": hash }),
            live: false,
        },
        &mut Tally::new(SLUG, "sending", 0),
    )
    .unwrap();
    source.send.end(&mut wire_bytes).unwrap();
    let mut landing = Landing {
        root: b.path().to_path_buf(),
        staging: b.path().join("arriving"),
        kept: vec![VOLUME.to_string()],
        sections: Rc::new(RefCell::new(Vec::new())),
        began: None,
    };
    let carried = receive::take(
        &mut target,
        &mut std::io::Cursor::new(wire_bytes),
        "move-1",
        &plan(&[VOLUME]),
        false,
        &mut landing,
    )
    .unwrap();
    assert_eq!(landing.began, Some(Mode::Cold));
    assert_eq!(carried.mode, Mode::Cold);
    assert!(carried.looked.is_empty(), "a cold move keeps no arrival");
    assert_eq!(snapshot(&from), snapshot(&b.path().join(VOLUME)));
}

#[test]
fn a_warm_stream_cut_before_the_stop_or_out_of_order_is_refused() {
    let (mut source, mut target) = wire::pair("move-1");
    let mut bytes = Vec::new();
    let first = Manifest {
        v: VERSION,
        move_id: "move-1".into(),
        plan: plan(&[VOLUME]),
        inspect: json!({}),
        record: None,
        warm: Some(super::Warm::default()),
    };
    source
        .send
        .send(
            &mut bytes,
            Kind::Manifest,
            serde_json::to_string(&first).unwrap().as_bytes(),
        )
        .unwrap();
    // Changes to a volume that never arrived.
    source
        .send
        .send(
            &mut bytes,
            Kind::Begin,
            json!({ "kind": "delta", "name": VOLUME })
                .to_string()
                .as_bytes(),
        )
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut landing = Landing {
        root: dir.path().to_path_buf(),
        staging: dir.path().join("arriving"),
        kept: Vec::new(),
        sections: Rc::new(RefCell::new(Vec::new())),
        began: None,
    };
    let error = receive::take(
        &mut target,
        &mut std::io::Cursor::new(bytes),
        "move-1",
        &plan(&[VOLUME]),
        false,
        &mut landing,
    )
    .err()
    .unwrap();
    assert!(error.0.contains("before the volume"), "{}", error.0);

    // A warm stream that ends without its manifest under stop.
    let (mut source, mut target) = wire::pair("move-1");
    let mut bytes = Vec::new();
    source
        .send
        .send(
            &mut bytes,
            Kind::Manifest,
            serde_json::to_string(&first).unwrap().as_bytes(),
        )
        .unwrap();
    source.send.end(&mut bytes).unwrap();
    let error = receive::take(
        &mut target,
        &mut std::io::Cursor::new(bytes),
        "move-1",
        &plan(&[VOLUME]),
        false,
        &mut landing,
    )
    .err()
    .unwrap();
    assert!(
        error.0.contains("before the sandbox was stopped"),
        "{}",
        error.0
    );

    // A cold stream never takes a removal.
    let (mut source, mut target) = wire::pair("move-1");
    let mut bytes = Vec::new();
    let cold = Manifest {
        warm: None,
        ..first
    };
    source
        .send
        .send(
            &mut bytes,
            Kind::Manifest,
            serde_json::to_string(&cold).unwrap().as_bytes(),
        )
        .unwrap();
    source
        .send
        .send(
            &mut bytes,
            Kind::Begin,
            json!({ "kind": "remove", "name": VOLUME })
                .to_string()
                .as_bytes(),
        )
        .unwrap();
    let error = receive::take(
        &mut target,
        &mut std::io::Cursor::new(bytes),
        "move-1",
        &plan(&[VOLUME]),
        false,
        &mut landing,
    )
    .err()
    .unwrap();
    assert!(error.0.contains("does not know"), "{}", error.0);
}
