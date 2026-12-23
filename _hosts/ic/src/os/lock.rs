//! The desktop's optional screen PIN. It is the lock screen's own secret, never an account password: ic keeps a salted
//! hash of it in a folder only the `intentic` user can read, and the lock screen asks ic (`ic os lock check`, through
//! pam_exec in the desktop image's /etc/pam.d/swaylock) instead of the account database. The `intentic` account's own
//! password stays locked, so no login (a console, the session's text prompt, SSH) ever accepts the PIN, and the PIN is
//! never a way in to the account that runs Docker.
//!
//! Whether the screen locks is whether a PIN is stored, and nothing else. The session's lock lines are the image's
//! (/usr/share/intentic-os/sway/config.d/60-lock.conf) and do nothing without a PIN, and the idle delay sits beside the
//! PIN, so all of it is in /var, which every bootc deployment shares. Until 2026-12-07 ic wrote the lines and the delay
//! into /etc/intentic/sway.d/60-lock.conf, and each deployment has its own /etc: a rollback past the day a PIN was set
//! booted with no lock while the PIN still stood. The desktop image's intentic-lock-migrate.service moves an old file's
//! delay here and removes it.

use std::io::Read;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::Paths;
use crate::util::{bail, Fail, Result};

/// PBKDF2-HMAC-SHA256 rounds. Only the account the PIN protects can read the hash, so the lockout below is what stands
/// between a person at the keyboard and the PIN; the rounds make a copied file slow to search, at about a tenth of a
/// second per unlock.
const ROUNDS: u32 = 210_000;

/// Misses in a row that cost nothing. From this one on, each miss starts a wait, doubling from [`FIRST_WAIT_SECS`] up
/// to [`LONGEST_WAIT_SECS`], during which no PIN is checked at all.
const FREE_MISSES: u32 = 5;
const FIRST_WAIT_SECS: u64 = 30;
const LONGEST_WAIT_SECS: u64 = 3600;

/// The idle delay when none was chosen, as the image's idle-lock reads it too.
const IDLE_MINUTES: u16 = 5;

/// What `ic os lock status --json` answers: `{ "enabled", "idleMinutes" }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub idle_minutes: u16,
}

/// The idle delay in a file's text: one whole number of minutes, 1 to 240. Pure.
fn parse_idle(text: &str) -> Option<u16> {
    text.lines()
        .next()
        .and_then(|line| line.trim().parse::<u16>().ok())
        .filter(|minutes| (1..=240).contains(minutes))
}

/// The PIN's own folder: the `intentic` user's alone (0700), beside the rest of what `ic os` keeps.
pub(super) fn folder(paths: &Paths) -> PathBuf {
    paths.at("/var/lib/intentic-os/screen-lock")
}

fn pin_file(paths: &Paths) -> PathBuf {
    folder(paths).join("pin")
}

fn attempts_file(paths: &Paths) -> PathBuf {
    folder(paths).join("attempts.json")
}

/// The idle delay, which the image's idle-lock reads as well (a number of minutes on the first line).
fn idle_file(paths: &Paths) -> PathBuf {
    folder(paths).join("idle-minutes")
}

/// What the lock is: on exactly while a PIN is stored, since a lock without one cannot open and the session's lock
/// lines do nothing without one.
pub(super) fn current(paths: &Paths) -> Settings {
    Settings {
        enabled: pin_file(paths).is_file(),
        idle_minutes: std::fs::read_to_string(idle_file(paths))
            .ok()
            .and_then(|text| parse_idle(&text))
            .unwrap_or(IDLE_MINUTES),
    }
}

pub fn status(json: bool) -> Result<()> {
    let settings = current(&Paths::here());
    if json {
        super::emit_json(&serde_json::to_value(&settings)?);
    } else {
        crate::ui::note(&format!(
            "Screen lock is {}; locks after {} minutes.",
            if settings.enabled { "on" } else { "off" },
            settings.idle_minutes
        ));
    }
    Ok(())
}

fn valid_pin(pin: &[u8]) -> bool {
    (4..=12).contains(&pin.len()) && pin.iter().all(u8::is_ascii_digit)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

/// The stored form of a PIN: `pbkdf2-sha256$<rounds>$<salt>$<hash>`, both in hex. Pure.
fn hashed(pin: &[u8], salt: &[u8]) -> String {
    let rounds = NonZeroU32::new(ROUNDS).expect("rounds");
    let mut hash = [0u8; 32];
    aws_lc_rs::pbkdf2::derive(
        aws_lc_rs::pbkdf2::PBKDF2_HMAC_SHA256,
        rounds,
        salt,
        pin,
        &mut hash,
    );
    format!("pbkdf2-sha256${ROUNDS}${}${}", hex(salt), hex(&hash))
}

/// Whether `pin` is the one `stored` was made from, compared in constant time. Anything malformed matches nothing. Pure.
fn matches(stored: &str, pin: &[u8]) -> bool {
    let fields: Vec<&str> = stored.trim().split('$').collect();
    let [kind, rounds, salt, hash] = fields.as_slice() else {
        return false;
    };
    let (Some(rounds), Some(salt), Some(hash)) = (
        rounds.parse::<u32>().ok().and_then(NonZeroU32::new),
        unhex(salt),
        unhex(hash),
    ) else {
        return false;
    };
    *kind == "pbkdf2-sha256"
        && salt.len() >= 16
        && hash.len() == 32
        && aws_lc_rs::pbkdf2::verify(
            aws_lc_rs::pbkdf2::PBKDF2_HMAC_SHA256,
            rounds,
            &salt,
            pin,
            &hash,
        )
        .is_ok()
}

/// The misses in a row since the last right PIN, and until when (seconds since the epoch) no PIN is checked.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempts {
    misses: u32,
    wait_until: u64,
}

/// The count after one more miss at `now`. Pure.
fn after_miss(before: Attempts, now: u64) -> Attempts {
    let misses = before.misses.saturating_add(1);
    let wait_until = if misses < FREE_MISSES {
        0
    } else {
        let doublings = (misses - FREE_MISSES).min(16);
        now + (FIRST_WAIT_SECS << doublings).min(LONGEST_WAIT_SECS)
    };
    Attempts { misses, wait_until }
}

fn read_attempts(paths: &Paths) -> Attempts {
    super::read_json(&attempts_file(paths))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

/// The folder for the PIN, made private if it is not. A folder root made is handed to `intentic`, whose lock screen
/// reads it: `sudo ic os lock set-pin` at a console must not leave a PIN the session can never check.
fn private_folder(paths: &Paths) -> Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = folder(paths);
    match std::fs::create_dir_all(&dir) {
        Ok(()) => (),
        Err(err) => bail!("Could not make {}: {err}.", dir.display()),
    }
    let metadata = std::fs::symlink_metadata(&dir).map_err(|err| Fail(err.to_string()))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        bail!("{} must be a folder, not a link.", dir.display());
    }
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|err| Fail(format!("Could not make {} private: {err}.", dir.display())))?;
    hand_to_intentic(&dir)?;
    Ok(dir)
}

/// Give a path root just made to the `intentic` user. Its owner says who made it, so no uid lookup is needed.
fn hand_to_intentic(path: &Path) -> Result<()> {
    use std::os::unix::fs::MetadataExt as _;
    let owner = std::fs::metadata(path)
        .map_err(|err| Fail(err.to_string()))?
        .uid();
    if owner == 0 {
        std::os::unix::fs::chown(
            path,
            Some(super::tool::intentic_uid()),
            Some(super::tool::intentic_uid()),
        )
        .map_err(|err| {
            Fail(format!(
                "Could not give {} to intentic: {err}.",
                path.display()
            ))
        })?;
    }
    Ok(())
}

fn write_private(path: &Path, body: &[u8]) -> Result<()> {
    super::write_atomic_mode(path, body, 0o600)?;
    hand_to_intentic(path)
}

fn write_attempts(paths: &Paths, attempts: Attempts) -> Result<()> {
    private_folder(paths)?;
    write_private(
        &attempts_file(paths),
        format!("{}\n", serde_json::to_string(&attempts)?).as_bytes(),
    )
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Whether `pin` opens the lock at `now`, counting a miss. A wait in force refuses before any PIN is compared.
fn verify(paths: &Paths, pin: &[u8], now: u64) -> Result<()> {
    let attempts = read_attempts(paths);
    if now < attempts.wait_until {
        bail!(
            "Too many wrong PINs: the lock screen takes another in {} seconds.",
            attempts.wait_until - now
        );
    }
    let Ok(stored) = std::fs::read_to_string(pin_file(paths)) else {
        bail!("No screen PIN is set.");
    };
    if valid_pin(pin) && matches(&stored, pin) {
        if attempts != Attempts::default() {
            let _ = std::fs::remove_file(attempts_file(paths));
        }
        return Ok(());
    }
    // A miss that cannot be written down still fails. It only goes uncounted: a full disk must not lock the owner out.
    if let Err(err) = write_attempts(paths, after_miss(attempts, now)) {
        crate::ui::warn(&format!("A wrong PIN could not be counted: {}", err.0));
    }
    bail!("That is not the screen PIN.")
}

/// `ic os lock check`: the PIN on stdin, as pam_exec's `expose_authtok` writes it. Exit 0 opens the lock screen.
pub fn check() -> Result<()> {
    // pam_exec names the account being unlocked. The PIN belongs to the session's account and nobody else's.
    if std::env::var("PAM_USER").is_ok_and(|user| user != "intentic") {
        bail!("The screen PIN unlocks only the intentic user's session.");
    }
    let mut pin = Vec::new();
    std::io::stdin().take(64).read_to_end(&mut pin)?;
    // Some pam_exec releases send the PIN's terminating NUL too.
    while matches!(pin.last(), Some(b'\0' | b'\n' | b'\r')) {
        pin.pop();
    }
    let result = verify(&Paths::here(), &pin, now_secs());
    pin.fill(0);
    std::hint::black_box(&pin);
    result
}

/// Start the session's idle lock again with what is stored now, or stop it when no PIN is. The next login reads the
/// same files, so with no desktop session there is nothing to do now. The session is looked for rather than read off
/// SWAYSOCK: the machine agent that may call this starts before sway and has none.
fn apply(enabled: bool) -> Result<()> {
    #[cfg(target_os = "linux")]
    if super::base::here() {
        return apply_on_base(enabled);
    }
    if super::sway::socket().is_some() {
        let mut command = Command::new("systemctl");
        command.args([
            "--user",
            if enabled { "restart" } else { "stop" },
            "intentic-lock.service",
        ]);
        let ran = intentic_bounded::capture(
            command,
            Duration::from_secs(10),
            intentic_bounded::Reach::Tree,
        )?;
        if !ran.success() {
            bail!("The PIN settings were saved, but the screen lock could not start. Sign out and back in to use them.");
        }
    }
    Ok(())
}

/// On Intentic OS's own system no service manager holds the idle lock: the one that runs is ended, and sway starts it
/// again as its own (`_hosts/os/image/desktop`).
#[cfg(target_os = "linux")]
fn apply_on_base(enabled: bool) -> Result<()> {
    let Some(sway) = super::sway::socket() else {
        return Ok(());
    };
    let mut command = Command::new("pkill");
    command.args(["-x", "swayidle"]);
    let _ = intentic_bounded::capture(
        command,
        Duration::from_secs(5),
        intentic_bounded::Reach::Child,
    );
    if enabled {
        intentic_sway_ipc::command(&sway, "exec /usr/lib/os/desktop/idle-lock").map_err(|err| {
            Fail(format!(
                "The PIN settings were saved, but the screen lock could not start: {err}."
            ))
        })?;
    }
    Ok(())
}

fn store_pin(paths: &Paths, pin: &[u8]) -> Result<()> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt)
        .map_err(|err| Fail(format!("Could not make a salt for the PIN: {err}.")))?;
    private_folder(paths)?;
    write_private(
        &pin_file(paths),
        format!("{}\n", hashed(pin, &salt)).as_bytes(),
    )?;
    // A new PIN starts with a clean count.
    let _ = std::fs::remove_file(attempts_file(paths));
    Ok(())
}

pub fn set_pin() -> Result<()> {
    let mut pin = Vec::new();
    std::io::stdin().take(14).read_to_end(&mut pin)?;
    if pin.last() == Some(&b'\n') {
        pin.pop();
    }
    if !valid_pin(&pin) {
        pin.fill(0);
        bail!("Use a PIN of 4 to 12 digits.");
    }
    let paths = Paths::here();
    let result = store_pin(&paths, &pin);
    pin.fill(0);
    std::hint::black_box(&pin);
    result?;
    apply(true)
}

/// A lock screen already up when the PIN goes (turned off over SSH, or by the machine's agent) would have nothing left
/// that it accepts. swaylock unlocks and exits on SIGUSR1.
fn release_lock_screen() {
    let mut command = Command::new("pkill");
    command.args(["-USR1", "-x", "swaylock"]);
    let _ = intentic_bounded::capture(
        command,
        Duration::from_secs(5),
        intentic_bounded::Reach::Child,
    );
}

pub fn off() -> Result<()> {
    let paths = Paths::here();
    match std::fs::remove_file(pin_file(&paths)) {
        Ok(()) => (),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
        Err(err) => bail!("Could not remove the screen PIN: {err}."),
    }
    let _ = std::fs::remove_file(attempts_file(&paths));
    apply(false)?;
    release_lock_screen();
    Ok(())
}

pub fn idle(minutes: u16) -> Result<()> {
    if !(1..=240).contains(&minutes) {
        bail!("Choose between 1 and 240 minutes.");
    }
    let paths = Paths::here();
    store_idle(&paths, minutes)?;
    // A running idle lock reads the delay as it starts. Without a PIN there is none, and none is started.
    if current(&paths).enabled {
        apply(true)?;
    }
    Ok(())
}

fn store_idle(paths: &Paths, minutes: u16) -> Result<()> {
    private_folder(paths)?;
    write_private(&idle_file(paths), format!("{minutes}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_four_to_twelve_ascii_digits_are_pins() {
        for pin in [b"1234".as_slice(), b"0000", b"123456789012"] {
            assert!(valid_pin(pin));
        }
        for pin in [
            b"123".as_slice(),
            b"1234567890123",
            b"1234\n",
            b"12 4",
            b"123\0",
            b"--off",
        ] {
            assert!(!valid_pin(pin));
        }
    }

    #[test]
    fn the_idle_delay_is_one_whole_number_of_minutes_from_1_to_240() {
        assert_eq!(parse_idle("12\n"), Some(12));
        assert_eq!(parse_idle(" 240 "), Some(240));
        assert_eq!(parse_idle("1"), Some(1));
        for bad in ["", "0", "241", "-5", "5m", "twelve", "\n12"] {
            assert_eq!(parse_idle(bad), None, "{bad:?}");
        }
    }

    /* THE BUG THIS GUARDS (2026-12-07): the lock's lines lived in /etc, which bootc gives each deployment its own copy
    of, so a rollback past the day a PIN was set booted unlocked. They are the image's now, so every deployment from
    this one on carries them, and each does nothing without the PIN in /var. */
    #[test]
    fn the_images_lock_lines_lock_only_while_a_pin_is_stored() {
        let config = include_str!(
            "../../../os-image/desktop/rootfs/usr/share/intentic-os/sway/config.d/60-lock.conf"
        );
        let lines: Vec<&str> = config
            .lines()
            .filter(|line| !line.starts_with('#') && !line.trim().is_empty())
            .collect();
        assert_eq!(
            lines,
            vec![
                "exec_always systemctl --user restart intentic-lock.service",
                "exec /usr/libexec/intentic-os/screen-lock",
            ]
        );
        let pin_guard = "[ -s /var/lib/intentic-os/screen-lock/pin ] || exit 0";
        let screen_lock =
            include_str!("../../../os-image/desktop/rootfs/usr/libexec/intentic-os/screen-lock");
        assert!(screen_lock.contains(pin_guard), "{screen_lock}");
        let idle_lock =
            include_str!("../../../os-image/desktop/rootfs/usr/libexec/intentic-os/idle-lock");
        assert!(
            idle_lock.contains("dir=/var/lib/intentic-os/screen-lock")
                && idle_lock.contains("[ -s \"$dir/pin\" ] || exit 0")
                && idle_lock.contains("\"$dir/idle-minutes\"")
                && idle_lock.contains(&format!("minutes={IDLE_MINUTES}")),
            "{idle_lock}"
        );
        let sway =
            include_str!("../../../os-image/desktop/rootfs/usr/share/intentic-os/sway/config");
        assert!(sway.contains("include /usr/share/intentic-os/sway/config.d/*"));
    }

    // A PIN stored before ic moved from ring to aws-lc-rs (2026-12-01) must still open the screen: PBKDF2-HMAC-SHA256 is
    // the same bytes in any implementation, and this record was made by another one (Node's OpenSSL).
    #[test]
    fn a_pin_hashed_by_another_implementation_matches() {
        let stored = "pbkdf2-sha256$210000$07070707070707070707070707070707$31c6cfd3be40bce26b4c0a9ccc042d8d3572e052134d3d625197857f868d7ae9";
        assert_eq!(hashed(b"4821", &[7u8; 16]), stored);
        assert!(matches(stored, b"4821"));
    }

    #[test]
    fn a_stored_pin_matches_only_itself_and_malformed_records_match_nothing() {
        let salt = [7u8; 16];
        let stored = hashed(b"4821", &salt);
        assert!(stored.starts_with("pbkdf2-sha256$210000$07070707"));
        assert!(!stored.contains("4821"));
        assert!(matches(&stored, b"4821"));
        assert!(matches(&format!("{stored}\n"), b"4821"));
        for wrong in [b"4822".as_slice(), b"", b"48210", b"482"] {
            assert!(!matches(&stored, wrong));
        }
        let hash = stored.rsplit('$').next().unwrap();
        for broken in [
            String::new(),
            "4821".to_string(),
            stored.replace("pbkdf2-sha256", "plain"),
            stored.replace("$210000$", "$0$"),
            "pbkdf2-sha256$210000$0707$".to_string(),
            format!("pbkdf2-sha256$210000${}${}", hex(&salt), &hash[..10]),
            format!("{stored}$extra"),
            format!("pbkdf2-sha256$210000$zz{}${hash}", "0".repeat(30)),
        ] {
            assert!(!matches(&broken, b"4821"), "{broken:?}");
        }
    }

    #[test]
    fn misses_are_free_four_times_then_each_doubles_a_wait_up_to_an_hour() {
        let mut attempts = Attempts::default();
        let mut waits = Vec::new();
        for _ in 0..14 {
            attempts = after_miss(attempts, 1000);
            waits.push(attempts.wait_until.saturating_sub(1000));
        }
        assert_eq!(
            waits,
            vec![0, 0, 0, 0, 30, 60, 120, 240, 480, 960, 1920, 3600, 3600, 3600]
        );
        let worn = after_miss(
            Attempts {
                misses: u32::MAX,
                wait_until: 0,
            },
            1000,
        );
        assert_eq!(worn.misses, u32::MAX);
        assert_eq!(worn.wait_until, 1000 + 3600);
    }

    #[test]
    fn the_pin_checks_against_its_own_record_and_a_wait_refuses_even_the_right_pin() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert!(verify(&paths, b"4821", 100).is_err(), "no PIN set");
        store_pin(&paths, b"4821").unwrap();
        use std::os::unix::fs::PermissionsExt as _;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&folder(&paths)), 0o700);
        assert_eq!(mode(&pin_file(&paths)), 0o600);
        // A random salt or hash may contain the four PIN digits by chance.
        let record = std::fs::read_to_string(pin_file(&paths)).unwrap();
        let salt = unhex(record.split('$').nth(2).unwrap()).unwrap();
        assert_eq!(salt.len(), 16);
        assert_eq!(record, format!("{}\n", hashed(b"4821", &salt)));

        assert!(verify(&paths, b"4821", 100).is_ok());
        for _ in 0..FREE_MISSES {
            assert!(verify(&paths, b"0000", 100).is_err());
        }
        assert_eq!(
            read_attempts(&paths),
            Attempts {
                misses: 5,
                wait_until: 130
            }
        );
        assert!(verify(&paths, b"4821", 129).is_err(), "inside the wait");
        assert!(verify(&paths, b"4821", 130).is_ok());
        assert_eq!(read_attempts(&paths), Attempts::default());
        assert!(!attempts_file(&paths).exists());

        // A new PIN starts with a clean count.
        for _ in 0..FREE_MISSES {
            let _ = verify(&paths, b"0000", 200);
        }
        store_pin(&paths, b"99887766").unwrap();
        assert!(verify(&paths, b"99887766", 200).is_ok());
        assert!(verify(&paths, b"4821", 200).is_err());
    }

    #[test]
    fn the_lock_is_on_exactly_while_a_pin_is_stored_and_keeps_its_delay_beside_it() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert_eq!(
            current(&paths),
            Settings {
                enabled: false,
                idle_minutes: 5
            }
        );
        store_idle(&paths, 9).unwrap();
        assert_eq!(
            std::fs::metadata(idle_file(&paths))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            current(&paths),
            Settings {
                enabled: false,
                idle_minutes: 9
            }
        );
        store_pin(&paths, b"1234").unwrap();
        assert_eq!(
            current(&paths),
            Settings {
                enabled: true,
                idle_minutes: 9
            }
        );
        // Everything the lock keeps is under /var: a deployment's /etc holds none of it.
        assert!(idle_file(&paths).starts_with(dir.path().join("var/lib/intentic-os")));
        assert!(!dir.path().join("etc").exists());
        // A delay the file does not spell right is the default, as idle-lock reads it.
        std::fs::write(idle_file(&paths), "0\n").unwrap();
        assert_eq!(current(&paths).idle_minutes, IDLE_MINUTES);
    }
}
