use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::update_trial::Trials;
use super::Paths;

/* KERNEL CRASHES, as systemd-pstore keeps them (2026-12-07). A kernel that panics (or oopses) writes the tail of its log
into the firmware's persistent store (EFI variables, or ACPI ERST on servers) before the machine resets, and at the next
boot systemd-pstore.service moves each record into /var/lib/systemd/pstore. Nothing read it there: the owner is seldom at
the box to see the QR code Fedora's kernel draws, so a machine that panicked looked like one that merely rebooted. Now
`ic os health`, which greenboot runs as root at every boot, reads the newest record and keeps a summary of it in
/var/lib/intentic-os/kernel-crash.json (the records are root's alone, 0600; the summary is for `ic os status`, which the
machine agent runs as the `intentic` user), and `ic os status` says it as `kernelCrash`.

Retention is systemd's own: its tmpfiles rule (`d /var/lib/systemd/pstore 0755 root root 14d`) deletes records after 14
days, and the first boot after that finds none and clears the summary. Records are read with O_NOATIME, so reading them
at each boot does not keep them young. Nothing is acknowledged: the crash stays in `ic os status`, with its moment, until
its record is cleaned away.

systemd-pstore has laid records out in two ways. Since systemd 253 or so an EFI record goes to `<seconds>/<count>/`, the
record id split into the moment the kernel wrote it and which dump of that second it was; before that, to `<id prefix>/`.
Either way the folder holds the kernel's chunks (`dmesg-efi-<id>`, `dmesg-efi_pstore-<id>` since kernel 6.x,
`dmesg-erst-<id>`) and usually `dmesg.txt`, the chunks put back in order. A record is any folder one or two deep holding
either. Its moment is read from a chunk's name: an EFI id is `<seconds><part:2><count:3>`, an ERST id
`<seconds> << 32 | n`. A record whose moment cannot be read shows its folder's time and is placed in no boot.

WHICH DEPLOYMENT CRASHED. The record says when, not what was booted, so `ic os health` also keeps the last boots it saw:
this boot's id, the moment the kernel started it and the digest bootc booted. A crash belongs to the last boot that
started before it.

ic ONLY REPORTS. A panic before an update's first healthy boot is already a failed boot to greenboot: the kernel resets
the machine (panic=10) before greenboot marks the boot a success, so GRUB has spent one of the boot counter's tries on it,
and an update that keeps panicking runs the counter out and is rolled back without ic. Counting it again here would spend
a second try on the same panic. A panic after that first healthy boot is past greenboot's reach (a healthy boot clears its
counter and its rollback trigger), and one panic on an image that has worked here is no proof against it, so it is
reported: `kernelCrash` names it and the version it hit, and the owner (or the steward, asked by the owner) decides on
`ic os rollback`. */

/// The summary `ic os status` reads, and the boots it was attributed by.
fn record_path(paths: &Paths) -> PathBuf {
    paths.at("/var/lib/intentic-os/kernel-crash.json")
}

/// Where systemd-pstore archives the kernel's records.
fn pstore(paths: &Paths) -> PathBuf {
    paths.at("/var/lib/systemd/pstore")
}

/// The most boots the record keeps: enough to place a crash in the last days' boots.
const BOOTS_KEPT: usize = 16;
/// The most lines of the crash kept, and how long each may be.
const LINES_KEPT: usize = 6;
const LINE_CHARS: usize = 200;
/// The most of one record read: EFI keeps about 10 KiB of log, ERST a little more.
const READ_LIMIT: u64 = 1 << 20;

/// What the kernel's dump says it was (the `Panic#1 Part1` header of each chunk).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Panic,
    Oops,
    /// Any other reason the kernel dumped its log (an emergency restart, a dump at shutdown when asked for).
    Other,
}

/// One boot `ic os health` saw.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Boot {
    /// The kernel's boot id.
    pub id: String,
    /// The image digest bootc booted, when it answered.
    #[serde(default)]
    pub digest: Option<String>,
    /// When the kernel started, in ms since the epoch.
    pub started_at: u64,
}

/// The newest crash record, summarized.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Crash {
    /// Its folder under /var/lib/systemd/pstore.
    pub record: String,
    /// When the kernel wrote it, in ms since the epoch.
    pub at: u64,
    pub kind: Kind,
    /// `Kernel panic - not syncing: …`, else the oops' first line.
    #[serde(default)]
    pub headline: Option<String>,
    /// The oops' first lines, register dumps left out, up to its call trace.
    #[serde(default)]
    pub lines: Vec<String>,
    /// The deployment that was booted, when a boot ic saw places it.
    #[serde(default)]
    pub digest: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
}

/// `/var/lib/intentic-os/kernel-crash.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// The boots seen, oldest first.
    #[serde(default)]
    pub boots: Vec<Boot>,
    /// The newest crash systemd-pstore keeps, None when it keeps none.
    #[serde(default)]
    pub last: Option<Crash>,
}

/// The record on this machine; empty when there is none or it does not read.
pub fn read(paths: &Paths) -> Record {
    super::read_json(&record_path(paths))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn write(paths: &Paths, record: &Record) -> crate::util::Result<()> {
    let body = serde_json::to_string(record)?;
    super::write_atomic(&record_path(paths), format!("{body}\n").as_bytes())
}

/// What `ic os status` shows of the newest crash: `{at, kind, headline, lines, version, digest}`. Pure.
pub fn crash_value(crash: &Crash) -> Value {
    json!({
        "at": crash.at,
        "kind": crash.kind,
        "headline": crash.headline,
        "lines": crash.lines,
        "version": crash.version,
        "digest": crash.digest,
    })
}

impl Record {
    /// Note `boot` as the newest, unless it is already (a second run in one boot), and say the boot before it. Pure.
    pub fn note_boot(&mut self, boot: Boot) -> Option<Boot> {
        if self.boots.last().is_some_and(|last| last.id == boot.id) {
            return self.boots.iter().rev().nth(1).cloned();
        }
        let previous = self.boots.last().cloned();
        self.boots.push(boot);
        if self.boots.len() > BOOTS_KEPT {
            self.boots.drain(..self.boots.len() - BOOTS_KEPT);
        }
        previous
    }

    /// The boot a crash at `at` happened in: the last one seen that started before it. Pure.
    pub fn boot_at(&self, at: u64) -> Option<&Boot> {
        self.boots
            .iter()
            .filter(|boot| boot.started_at <= at)
            .max_by_key(|boot| boot.started_at)
    }
}

/// One record systemd-pstore archived, found by listing alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// Its folder, relative to the pstore folder.
    pub record: String,
    pub dir: PathBuf,
    /// When the kernel wrote it, in ms; the folder's time when no chunk's name says.
    pub at: u64,
    /// Whether `at` was read from the record itself.
    pub exact: bool,
}

/// The moment in a chunk's name, in ms: `dmesg-efi-<seconds><part:2><count:3>` (`dmesg-efi_pstore-` since kernel 6.x),
/// `dmesg-erst-<seconds << 32 | n>`. Pure.
pub fn moment_of(name: &str) -> Option<u64> {
    let digits = |text: &str| -> Option<u64> {
        let text = text.strip_suffix(".enc.z").unwrap_or(text);
        (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
            .then(|| text.parse().ok())
            .flatten()
    };
    if let Some(id) = name
        .strip_prefix("dmesg-efi_pstore-")
        .or_else(|| name.strip_prefix("dmesg-efi-"))
    {
        let seconds = digits(id)? / 100_000;
        return (seconds > 0).then_some(seconds * 1000);
    }
    if let Some(id) = name.strip_prefix("dmesg-erst-") {
        let seconds = digits(id)? >> 32;
        return (seconds > 0).then_some(seconds * 1000);
    }
    None
}

/// Whether a file is one of the kernel's dmesg chunks or systemd's reassembly of them.
fn is_dmesg(name: &str) -> bool {
    name == "dmesg.txt" || name.starts_with("dmesg-")
}

/// Every record under `pstore`, newest last; nothing when the folder is missing. Lists folders and reads no file.
pub fn records(pstore: &Path) -> Vec<Found> {
    let mut found = Vec::new();
    let Ok(top) = std::fs::read_dir(pstore) else {
        return found;
    };
    for entry in top.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(record) = record_in(&dir, name.clone()) {
            found.push(record);
        }
        let Ok(inner) = std::fs::read_dir(&dir) else {
            continue;
        };
        for sub in inner.flatten() {
            let path = sub.path();
            if path.is_dir() {
                let record = format!("{name}/{}", sub.file_name().to_string_lossy());
                found.extend(record_in(&path, record));
            }
        }
    }
    found.sort_by(|a, b| (a.at, &a.record).cmp(&(b.at, &b.record)));
    found
}

/// The record in `dir` when it holds the kernel's log.
fn record_in(dir: &Path, record: String) -> Option<Found> {
    let names: Vec<String> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| is_dmesg(name))
        .collect();
    if names.is_empty() {
        return None;
    }
    let read_moment = names.iter().filter_map(|name| moment_of(name)).max();
    let at = read_moment.unwrap_or_else(|| {
        std::fs::metadata(dir)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|since| since.as_millis() as u64)
            .unwrap_or(0)
    });
    Some(Found {
        record,
        dir: dir.to_path_buf(),
        at,
        exact: read_moment.is_some(),
    })
}

/// The kernel's log in a record: systemd's `dmesg.txt`, else the chunks themselves, oldest part first (a higher part
/// number is older), as systemd-pstore puts them together. None when nothing could be read (not root).
pub fn text_of(dir: &Path) -> Option<String> {
    if let Some(text) = read_quietly(&dir.join("dmesg.txt")) {
        return Some(text);
    }
    let mut chunks: Vec<String> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.starts_with("dmesg-") && !name.ends_with(".enc.z"))
        .collect();
    chunks.sort();
    let parts: Vec<String> = chunks
        .iter()
        .rev()
        .filter_map(|name| read_quietly(&dir.join(name)))
        .collect();
    (!parts.is_empty()).then(|| parts.concat())
}

/// A file's text without touching its access time where the kernel allows it (root, or its owner), so a read at every
/// boot does not keep a record from systemd's 14-day clean-up.
fn read_quietly(path: &Path) -> Option<String> {
    use std::io::Read as _;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOATIME);
    }
    let file = options
        .open(path)
        .or_else(|_| std::fs::File::open(path))
        .ok()?;
    let mut bytes = Vec::new();
    file.take(READ_LIMIT).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// What a log line says, without the syslog level (`<0>`), the time since boot (`[  123.456789]`) and the caller
/// (`[    T1]`) the kernel puts before it. Pure.
fn message(line: &str) -> &str {
    let mut rest = line.trim_end();
    if let Some(after) = rest.strip_prefix('<') {
        if let Some((level, tail)) = after.split_once('>') {
            if !level.is_empty() && level.bytes().all(|b| b.is_ascii_digit()) {
                rest = tail;
            }
        }
    }
    for _ in 0..2 {
        if let Some(after) = rest.strip_prefix('[') {
            if let Some((inside, tail)) = after.split_once(']') {
                let inside = inside.trim();
                let stamp = inside.bytes().all(|b| b.is_ascii_digit() || b == b'.');
                let caller = inside.len() > 1
                    && matches!(inside.as_bytes()[0], b'T' | b'C')
                    && inside[1..].bytes().all(|b| b.is_ascii_digit());
                if !inside.is_empty() && (stamp || caller) {
                    rest = tail.strip_prefix(' ').unwrap_or(tail);
                    continue;
                }
            }
        }
        break;
    }
    rest
}

/// The reason in a chunk's header (`Panic#1 Part1`), or None for a line of the log. Pure.
fn header_reason(line: &str) -> Option<&str> {
    let (reason, rest) = line.split_once('#')?;
    let (count, part) = rest.split_once(" Part")?;
    let numeric = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    (!reason.is_empty()
        && reason.bytes().all(|b| b.is_ascii_alphabetic())
        && numeric(count)
        && numeric(part))
    .then_some(reason)
}

const PANIC: &str = "Kernel panic - not syncing";

/// Where an oops begins: the first line the kernel prints for one.
fn starts_oops(line: &str) -> bool {
    [
        "BUG:",
        "Oops:",
        "kernel BUG at",
        "general protection fault",
        "Unable to handle kernel",
        "watchdog: BUG:",
        "NMI watchdog:",
        "Watchdog detected hard LOCKUP",
        "INFO: task",
        "WARNING:",
        "divide error:",
        "invalid opcode:",
        "stack segment:",
    ]
    .iter()
    .any(|start| line.starts_with(start))
}

/// What says nothing a person can act on: register dumps, page-table walks, the module list, the code bytes.
fn is_noise(line: &str) -> bool {
    if line.trim().is_empty() {
        return true;
    }
    let first = line.split_whitespace().next().unwrap_or_default();
    let register = first.ends_with(':')
        && first.len() <= 5
        && first.starts_with(['R', 'E', 'C', 'D', 'F', 'G'])
        && !matches!(first, "CPU:" | "RIP:");
    register
        || [
            "#PF:",
            "PGD ",
            "PKRU:",
            "Modules linked in:",
            "Code:",
            "Kernel Offset:",
            "<TASK>",
            "</TASK>",
            "sysrq:",
        ]
        .iter()
        .any(|start| line.starts_with(start))
}

/// Where the last oops in `lines` begins: its last first line, walked back over the lines the kernel prints at the head
/// of one (`BUG: …`, `#PF: …`, `PGD …`, `Oops: …` are one oops). Pure.
fn oops_start(lines: &[&str]) -> Option<usize> {
    let mut start = lines.iter().rposition(|line| starts_oops(line))?;
    for at in (0..start).rev() {
        if starts_oops(lines[at]) {
            start = at;
        } else if !is_noise(lines[at]) {
            break;
        }
    }
    Some(start)
}

/// A line cut to what a status line can carry. Pure.
fn short(line: &str) -> String {
    let line = line.trim();
    if line.chars().count() <= LINE_CHARS {
        return line.to_string();
    }
    let mut cut: String = line.chars().take(LINE_CHARS - 1).collect();
    cut.push('…');
    cut
}

/// What a record says: what the kernel dumped it for, the panic's line (else the oops' first), and the oops' first
/// lines up to its call trace. The oops shown is the last one before the panic, which is the one that brought it about.
/// Pure.
pub fn summary(text: &str) -> (Kind, Option<String>, Vec<String>) {
    let mut reason: Option<String> = None;
    let mut lines: Vec<&str> = Vec::new();
    for raw in text.lines() {
        let line = message(raw);
        if let Some(said) = header_reason(line) {
            reason.get_or_insert_with(|| said.to_string());
            continue;
        }
        // systemd before 253 labelled each chunk in dmesg.txt with its file's name.
        if line.starts_with("dmesg-") && line.ends_with(':') && !line.contains(' ') {
            continue;
        }
        lines.push(line);
    }
    let panic_at = lines.iter().rposition(|line| line.starts_with(PANIC));
    let oops_at = oops_start(&lines[..panic_at.unwrap_or(lines.len())]);
    let kind = match reason.as_deref() {
        Some("Panic") => Kind::Panic,
        Some("Oops") => Kind::Oops,
        Some(_) => Kind::Other,
        None if panic_at.is_some() => Kind::Panic,
        None if oops_at.is_some() => Kind::Oops,
        None => Kind::Other,
    };
    let headline = panic_at.or(oops_at).map(|at| short(lines[at]));
    let start = oops_at.or(panic_at);
    let excerpt = start
        .map(|start| {
            lines[start..]
                .iter()
                .take_while(|line| {
                    !line.starts_with("Call Trace:") && !line.starts_with("---[ end trace")
                })
                .filter(|line| !is_noise(line))
                .map(|line| short(line))
                .filter(|line| Some(line) != headline.as_ref())
                .take(LINES_KEPT)
                .collect()
        })
        .unwrap_or_default();
    (kind, headline, excerpt)
}

/// A record summarized, placed in the boot it happened in when its moment is its own, with the version of the digest
/// booted then as the update record or bootc knows it.
fn crash_of(
    found: &Found,
    record: &Record,
    trials: &Trials,
    bootc: Option<&Value>,
) -> Option<Crash> {
    let text = text_of(&found.dir)?;
    let (kind, headline, lines) = summary(&text);
    let digest = found
        .exact
        .then(|| record.boot_at(found.at))
        .flatten()
        .and_then(|boot| boot.digest.clone());
    let version = digest
        .as_deref()
        .and_then(|digest| version_of(digest, trials, bootc));
    Some(Crash {
        record: found.record.clone(),
        at: found.at,
        kind,
        headline,
        lines,
        digest,
        version,
    })
}

/// The version a digest is known by: the update record's, else whichever of bootc's deployments it is. Pure.
fn version_of(digest: &str, trials: &Trials, bootc: Option<&Value>) -> Option<String> {
    if let Some(version) = trials.version(digest) {
        return Some(version.to_string());
    }
    let status = &bootc?["status"];
    ["booted", "staged", "rollback"]
        .iter()
        .map(|key| &status[*key]["image"])
        .find(|image| image["imageDigest"].as_str() == Some(digest))
        .and_then(|image| image["version"].as_str())
        .map(str::to_string)
}

/// This boot as the kernel says it: its id and the moment it started (`btime` in /proc/stat).
fn this_boot(digest: Option<String>) -> Option<Boot> {
    let id = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    let stat = std::fs::read_to_string("/proc/stat").ok()?;
    let started = stat
        .lines()
        .find_map(|line| line.strip_prefix("btime "))
        .and_then(|seconds| seconds.trim().parse::<u64>().ok())?;
    Some(Boot {
        id: id.trim().to_string(),
        digest,
        started_at: started * 1000,
    })
}

/// At the start of `ic os health`: note this boot and summarize the newest crash record for `ic os status`, with the
/// version it hit as the update record or bootc names it. Says nothing back: a crash never changes the verdict (see
/// above).
pub fn at_boot(paths: &Paths, bootc: Option<&Value>, trials: &Trials) {
    let booted = bootc
        .and_then(|bootc| bootc["status"]["booted"]["image"]["imageDigest"].as_str())
        .filter(|digest| !digest.is_empty())
        .map(str::to_string);
    if let Some(this) = this_boot(booted) {
        at_boot_of(paths, this, bootc, trials);
    }
}

/// [`at_boot`] for a boot already read.
fn at_boot_of(paths: &Paths, this: Boot, bootc: Option<&Value>, trials: &Trials) {
    let mut record = read(paths);
    let before = record.clone();
    record.note_boot(this);
    let found = records(&pstore(paths));

    // The newest record, read once: a summary already made of it stands.
    record.last = match found.last() {
        None => None,
        Some(newest)
            if before
                .last
                .as_ref()
                .is_some_and(|last| last.record == newest.record) =>
        {
            before.last.clone()
        }
        Some(newest) => crash_of(newest, &record, trials, bootc).or(before.last.clone()),
    };

    if record == before {
        return;
    }
    if let Err(err) = write(paths, &record) {
        crate::ui::warn(&format!(
            "the kernel's crash record was not kept: {}",
            err.0
        ));
    }
}

/// The newest crash as `ic os status` shows it, or null.
pub fn shown(paths: &Paths) -> Value {
    read(paths)
        .last
        .as_ref()
        .map(crash_value)
        .unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    const B: &str = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
    const A: &str = "sha256:0000000000000000000000000000000000000000000000000000000000000000";

    /// A NULL dereference that killed init, as the kernel dumps it to EFI in two chunks: part 1 is the end of the log.
    const PART2: &str = "Panic#1 Part2\n\
<6>[   41.002001] systemd[1]: Started docker.service - Docker Application Container Engine.\n\
<4>[   80.100000] WARNING: CPU: 0 PID: 77 at drivers/gpu/drm/foo.c:12 foo_bar+0x1/0x2\n\
<4>[   80.100001] ---[ end trace 0000000000000000 ]---\n";
    const PART1: &str = "Panic#1 Part1\n\
<1>[  123.456789] BUG: kernel NULL pointer dereference, address: 0000000000000008\n\
<1>[  123.456790] #PF: supervisor read access in kernel mode\n\
<6>[  123.456791] PGD 0 P4D 0 \n\
<4>[  123.456792] Oops: Oops: 0000 [#1] PREEMPT SMP NOPTI\n\
<4>[  123.456793] CPU: 3 UID: 0 PID: 1 Comm: systemd Not tainted 6.17.7-300.fc44.x86_64 #1 PREEMPT(lazy) \n\
<4>[  123.456794] Hardware name: Micro-Star International Co., Ltd. MS-7C56/B550-A PRO (MS-7C56), BIOS A.F0 03/01/2024\n\
<4>[  123.456795] RIP: 0010:ext4_mb_regular_allocator+0x2b1/0xe30\n\
<4>[  123.456796] Code: 48 8b 45 b8 48 8b 40 08 <48> 8b 40 08\n\
<4>[  123.456797] RSP: 0018:ffffb1d0c0013e60 EFLAGS: 00010246\n\
<4>[  123.456798] RAX: 0000000000000000 RBX: ffff9a3b4f0e8000 RCX: 0000000000000000\n\
<4>[  123.456799] Call Trace:\n\
<4>[  123.456800]  <TASK>\n\
<4>[  123.456801]  ext4_mb_new_blocks+0x5f4/0x1220\n\
<4>[  123.456802]  </TASK>\n\
<4>[  123.456803] ---[ end trace 0000000000000000 ]---\n\
<0>[  123.456804] Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000009\n\
<0>[  123.456805] Kernel Offset: 0x2a000000 from 0xffffffff81000000 (relocation range: 0xffffffff80000000-0xffffffffbfffffff)\n\
<0>[  123.456806] ---[ end Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000009 ]---\n";

    /// A crash someone asked for with sysrq, no oops before it.
    const SYSRQ: &str = "Panic#2 Part1\n\
<6>[   45.100000] sysrq: Trigger a crash\n\
<0>[   45.100001] Kernel panic - not syncing: sysrq triggered crash\n\
<4>[   45.100002] CPU: 0 UID: 0 PID: 1234 Comm: bash Not tainted 6.17.7-300.fc44.x86_64 #1 PREEMPT(lazy)\n\
<4>[   45.100003] Hardware name: QEMU Standard PC (Q35 + ICH9, 2009), BIOS 1.16.3-2.fc40 04/01/2014\n\
<4>[   45.100004] Call Trace:\n\
<4>[   45.100005]  dump_stack_lvl+0x5d/0x80\n";

    /// The moment both fixtures were written: 2026-10-14 04:12:10 UTC.
    const SECONDS: u64 = 1_791_951_130;

    fn boot(id: &str, digest: Option<&str>, started_at: u64) -> Boot {
        Boot {
            id: id.to_string(),
            digest: digest.map(str::to_string),
            started_at,
        }
    }

    fn write_file(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }

    /// systemd 253 and later: `<seconds>/<count>/`, the chunks and dmesg.txt with the parts in order.
    fn current_layout(pstore: &Path, seconds: u64, count: u32, parts: &[&str]) {
        let dir = pstore.join(seconds.to_string()).join(format!("{count:03}"));
        let mut joined = String::new();
        for (index, part) in parts.iter().enumerate() {
            let number = parts.len() - index;
            write_file(
                &dir.join(format!("dmesg-efi_pstore-{seconds}{number:02}{count:03}")),
                part,
            );
            joined.push_str(part);
        }
        write_file(&dir.join("dmesg.txt"), &joined);
    }

    #[test]
    fn a_panic_after_an_oops_names_the_panic_and_the_oops_that_caused_it() {
        let (kind, headline, lines) = summary(&format!("{PART2}{PART1}"));
        assert_eq!(kind, Kind::Panic);
        assert_eq!(
            headline.as_deref(),
            Some("Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000009")
        );
        assert_eq!(
            lines,
            vec![
                "BUG: kernel NULL pointer dereference, address: 0000000000000008",
                "Oops: Oops: 0000 [#1] PREEMPT SMP NOPTI",
                "CPU: 3 UID: 0 PID: 1 Comm: systemd Not tainted 6.17.7-300.fc44.x86_64 #1 PREEMPT(lazy)",
                "Hardware name: Micro-Star International Co., Ltd. MS-7C56/B550-A PRO (MS-7C56), BIOS A.F0 03/01/2024",
                "RIP: 0010:ext4_mb_regular_allocator+0x2b1/0xe30",
            ]
        );
    }

    #[test]
    fn a_panic_with_no_oops_before_it_shows_what_follows_it() {
        let (kind, headline, lines) = summary(SYSRQ);
        assert_eq!(kind, Kind::Panic);
        assert_eq!(
            headline.as_deref(),
            Some("Kernel panic - not syncing: sysrq triggered crash")
        );
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("CPU: 0 UID: 0 PID: 1234 Comm: bash"));
        assert!(lines[1].starts_with("Hardware name: QEMU"));
    }

    #[test]
    fn an_oops_the_kernel_survived_is_an_oops_and_an_unknown_dump_is_other() {
        let oops = PART1
            .replace("Panic#1", "Oops#1")
            .lines()
            .take_while(|line| !line.contains("Kernel panic"))
            .collect::<Vec<_>>()
            .join("\n");
        let (kind, headline, lines) = summary(&oops);
        assert_eq!(kind, Kind::Oops);
        assert_eq!(
            headline.as_deref(),
            Some("BUG: kernel NULL pointer dereference, address: 0000000000000008")
        );
        assert_eq!(lines[0], "Oops: Oops: 0000 [#1] PREEMPT SMP NOPTI");
        let (kind, headline, lines) =
            summary("Emergency#1 Part1\n<6>[ 1.0] reboot: Restarting system\n");
        assert_eq!((kind, headline, lines.len()), (Kind::Other, None, 0));
        // No header at all (a chunk systemd could not tell apart): the text says what it was.
        assert_eq!(
            summary(&PART1.replace("Panic#1 Part1\n", "")).0,
            Kind::Panic
        );
        assert_eq!(summary("").0, Kind::Other);
    }

    #[test]
    fn the_kernels_prefixes_and_systemds_old_labels_are_not_the_message() {
        assert_eq!(message("<0>[  123.456804] Kernel panic"), "Kernel panic");
        assert_eq!(message("[   12.345678][    T1] BUG: x"), "BUG: x");
        assert_eq!(message("plain"), "plain");
        assert_eq!(message("[foo] stays"), "[foo] stays");
        let old = format!("dmesg-efi-179195113002001:\n{PART2}dmesg-efi-179195113001001:\n{PART1}");
        assert_eq!(summary(&old), summary(&format!("{PART2}{PART1}")));
        let long = format!("BUG: {}", "x".repeat(400));
        let (_, headline, _) = summary(&long);
        assert_eq!(
            headline.as_ref().map(|h| h.chars().count()),
            Some(LINE_CHARS)
        );
        assert!(headline.unwrap().ends_with('…'));
    }

    #[test]
    fn a_chunks_name_says_when_the_kernel_wrote_it() {
        assert_eq!(
            moment_of(&format!("dmesg-efi_pstore-{SECONDS}01001")),
            Some(SECONDS * 1000)
        );
        assert_eq!(
            moment_of(&format!("dmesg-efi-{SECONDS}02003")),
            Some(SECONDS * 1000)
        );
        assert_eq!(
            moment_of(&format!("dmesg-erst-{}", (SECONDS << 32) | 7)),
            Some(SECONDS * 1000)
        );
        assert_eq!(moment_of("dmesg.txt"), None);
        assert_eq!(moment_of("dmesg-efi-12"), None);
        assert_eq!(moment_of("dmesg-ramoops-0"), None);
        assert_eq!(moment_of("dmesg-efi-abc"), None);
    }

    #[test]
    fn both_of_systemds_layouts_are_found_and_read_newest_last() {
        let dir = tempfile::tempdir().unwrap();
        let pstore = dir.path();
        assert!(records(&pstore.join("missing")).is_empty());
        // Current: <seconds>/<count>/ with dmesg.txt.
        current_layout(pstore, SECONDS, 1, &[PART2, PART1]);
        // Before systemd 253: <id prefix>/ with the chunks and no dmesg.txt, an older crash.
        let older = SECONDS - 86_400;
        let old_dir = pstore.join(format!("{}", older / 10));
        write_file(&old_dir.join(format!("dmesg-efi-{older}01001")), SYSRQ);
        // Something systemd could not place, at the top: not a record.
        write_file(&pstore.join("dmesg-efi-1.enc.z"), "compressed");
        let found = records(pstore);
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found[0].record, format!("{}", older / 10));
        assert_eq!(found[0].at, older * 1000);
        assert_eq!(found[1].record, format!("{SECONDS}/001"));
        assert!(found.iter().all(|record| record.exact));
        assert_eq!(
            summary(&text_of(&found[0].dir).unwrap()).1.as_deref(),
            Some("Kernel panic - not syncing: sysrq triggered crash")
        );
        // No dmesg.txt: the chunks, oldest part first.
        let chunks_only = pstore.join("chunks");
        write_file(
            &chunks_only.join(format!("dmesg-efi_pstore-{SECONDS}01002")),
            PART1,
        );
        write_file(
            &chunks_only.join(format!("dmesg-efi_pstore-{SECONDS}02002")),
            PART2,
        );
        assert_eq!(text_of(&chunks_only).unwrap(), format!("{PART2}{PART1}"));
    }

    #[test]
    fn a_boot_is_noted_once_and_a_crash_belongs_to_the_boot_it_followed() {
        let mut record = Record::default();
        assert_eq!(record.note_boot(boot("one", Some(A), 1_000)), None);
        assert_eq!(
            record.note_boot(boot("two", Some(B), 5_000)),
            Some(boot("one", Some(A), 1_000))
        );
        // A second run in the same boot keeps the same previous boot.
        assert_eq!(
            record.note_boot(boot("two", Some(B), 5_000)),
            Some(boot("one", Some(A), 1_000))
        );
        assert_eq!(record.boots.len(), 2);
        assert_eq!(record.boot_at(4_999).map(|b| b.id.as_str()), Some("one"));
        assert_eq!(record.boot_at(5_000).map(|b| b.id.as_str()), Some("two"));
        assert_eq!(record.boot_at(999), None);
        for n in 0..40u64 {
            record.note_boot(boot(&format!("b{n}"), None, 10_000 + n));
        }
        assert_eq!(record.boots.len(), BOOTS_KEPT);
    }

    fn trials_with(state: &str) -> Trials {
        serde_json::from_value(json!({ "digests": [{ "digest": B, "version": "2026.10.14.0", "state": state, "at": 1 }] }))
            .unwrap()
    }

    #[test]
    fn the_summary_is_what_status_shows_and_survives_a_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert_eq!(read(&paths), Record::default());
        assert_eq!(shown(&paths), Value::Null);
        let (kind, headline, lines) = summary(&format!("{PART2}{PART1}"));
        let record = Record {
            boots: vec![boot("one", Some(B), 1_000)],
            last: Some(Crash {
                record: format!("{SECONDS}/001"),
                at: SECONDS * 1000,
                kind,
                headline,
                lines,
                digest: Some(B.to_string()),
                version: Some("2026.10.14.0".to_string()),
            }),
        };
        write(&paths, &record).unwrap();
        assert_eq!(read(&paths), record);
        let value = shown(&paths);
        assert_eq!(value["kind"], json!("panic"));
        assert_eq!(value["at"], json!(SECONDS * 1000));
        assert_eq!(value["version"], json!("2026.10.14.0"));
        assert_eq!(value["digest"], json!(B));
        assert_eq!(value.as_object().unwrap().len(), 6);
        assert!(dir
            .path()
            .join("var/lib/intentic-os/kernel-crash.json")
            .is_file());
    }

    #[test]
    fn at_each_boot_the_summary_follows_the_records_and_names_the_version_that_crashed() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let pstore = dir.path().join("var/lib/systemd/pstore");
        let mut bootc = crate::os::status::fixture::bootc_status();
        bootc["status"]["booted"]["image"]["imageDigest"] = json!(B);
        let trial = trials_with("trial");
        // Boot one of image B, nothing recorded yet.
        let one = boot("one", Some(B), (SECONDS - 300) * 1000);
        at_boot_of(&paths, one.clone(), Some(&bootc), &trial);
        assert_eq!(read(&paths).boots, vec![one.clone()]);
        assert_eq!(read(&paths).last, None);
        assert_eq!(shown(&paths), Value::Null);
        // It panics; systemd-pstore archives the record at boot two, which summarizes it and places it in boot one.
        current_layout(&pstore, SECONDS, 1, &[PART2, PART1]);
        let two = boot("two", Some(B), (SECONDS + 30) * 1000);
        at_boot_of(&paths, two.clone(), Some(&bootc), &trial);
        let last = read(&paths).last.expect("summarized");
        assert_eq!(last.record, format!("{SECONDS}/001"));
        assert_eq!(last.digest.as_deref(), Some(B));
        assert_eq!(last.version.as_deref(), Some("2026.10.14.0"));
        assert_eq!(last.kind, Kind::Panic);
        assert_eq!(read(&paths).boots, vec![one, two.clone()]);
        // ic os health run again in the same boot changes nothing.
        let written = read(&paths);
        at_boot_of(&paths, two, Some(&bootc), &trial);
        assert_eq!(read(&paths), written);
        // Later boots keep showing it, already summarized.
        let three = boot("three", Some(B), (SECONDS + 200) * 1000);
        at_boot_of(&paths, three, Some(&bootc), &trial);
        assert_eq!(
            shown(&paths)["headline"],
            json!("Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000009")
        );
        // Once systemd's clean-up has taken the record, the next boot forgets it.
        std::fs::remove_dir_all(&pstore).unwrap();
        let four = boot("four", Some(B), (SECONDS + 400) * 1000);
        at_boot_of(&paths, four, Some(&bootc), &trial);
        assert_eq!(read(&paths).last, None);
        assert_eq!(shown(&paths), Value::Null);
    }

    #[test]
    fn a_crash_is_placed_in_the_boot_it_happened_in_and_named_by_that_images_version() {
        let dir = tempfile::tempdir().unwrap();
        current_layout(dir.path(), SECONDS, 1, &[PART2, PART1]);
        let found = records(dir.path());
        let record = Record {
            boots: vec![
                boot("old", Some(A), (SECONDS - 600) * 1000),
                boot("new", Some(B), (SECONDS - 60) * 1000),
                boot("after", Some(A), (SECONDS + 60) * 1000),
            ],
            last: None,
        };
        let crash = crash_of(&found[0], &record, &trials_with("trial"), None).unwrap();
        assert_eq!(crash.digest.as_deref(), Some(B));
        assert_eq!(crash.version.as_deref(), Some("2026.10.14.0"));
        assert_eq!(crash.kind, Kind::Panic);
        // Not in the update record: bootc's deployments name it.
        let bootc = crate::os::status::fixture::bootc_status();
        let mut placed_on_a = record.clone();
        placed_on_a.boots[1].digest = Some(
            "sha256:0000000000000000000000000000000000000000000000000000000000000000".to_string(),
        );
        let on_a = crash_of(&found[0], &placed_on_a, &Trials::default(), Some(&bootc)).unwrap();
        assert_eq!(on_a.version.as_deref(), Some("2026.10.06.0"));
        // Before any boot ic saw: no deployment is claimed.
        let unplaced = crash_of(
            &found[0],
            &Record::default(),
            &Trials::default(),
            Some(&bootc),
        )
        .unwrap();
        assert_eq!((unplaced.digest, unplaced.version), (None, None));
    }
}
