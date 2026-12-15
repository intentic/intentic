use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::docker;
use crate::logfile::intentic_home;
use crate::sandbox::{container_of, is_slug, slugs_of};
use crate::ui;
use crate::util::{bail, sha256_hex, Fail, Result};

/* Mount a 32-byte at-rest key read-only: reuse the container's key first, then ic's key, or create one outside container volumes.
 * INTENTIC_AT_REST=off is sticky and only applies without an existing key; replacing a key would make stored secrets unreadable.
 * Key ownership follows the auth store: sandboxes sharing a logins volume must share its key.
 * Keep keys with trash and backups until their encrypted data is gone; never delete an operator-supplied key. */

/// Where the daemon reads the key (KEY_ENV names it), and the one a rotation reads the stores' old key from.
pub const KEY_MOUNT: &str = "/run/secrets/intentic-at-rest-key";
pub const PREVIOUS_KEY_MOUNT: &str = "/run/secrets/intentic-at-rest-previous-key";
pub const KEY_ENV: &str = "INTENTIC_AT_REST_KEY_FILE";
pub const PREVIOUS_KEY_ENV: &str = "INTENTIC_AT_REST_PREVIOUS_KEY_FILE";
/// The operator's own key files on this machine, which win over ic's.
pub const HOST_FILE_ENV: &str = "INTENTIC_AT_REST_KEY_HOST_FILE";
pub const PREVIOUS_HOST_FILE_ENV: &str = "INTENTIC_AT_REST_PREVIOUS_KEY_HOST_FILE";
/// `off` leaves a sandbox that has no key without one. This run's value wins over the one the container carries.
pub const SWITCH_ENV: &str = "INTENTIC_AT_REST";
/// Where a dev sandbox's shared logins volume is mounted: the daemon's auth root, and so the stores, when it is there.
pub const AUTH_MOUNT: &str = "/agent-auth";
/// What the daemon takes as raw key bytes (keyFromFile in at-rest.ts).
const KEY_LEN: usize = 32;

/// The folder ic keeps keys in, the backup keys' too: this home, never a volume or a bind of a container's.
fn keys_dir(home: &Path) -> PathBuf {
    home.join("keys")
}

/// ic's own key for the stores on one sandbox's own volume. Pure.
fn sandbox_key_in(home: &Path, slug: &str) -> PathBuf {
    keys_dir(home).join(format!("at-rest-{slug}.key"))
}

/// The one key of a logins volume the sandboxes mounting it share, in a folder of its own so no slug can name it. A
/// volume's name is a file name already; a host folder bound there instead is named by a digest of its path. Pure.
fn shared_key_in(home: &Path, source: &str) -> PathBuf {
    let name = if is_slug(source) {
        source.to_string()
    } else {
        sha256_hex(source.as_bytes())[..16].to_string()
    };
    keys_dir(home)
        .join("at-rest-shared")
        .join(format!("{name}.key"))
}

/// ic's own key for a sandbox's stores: the logins volume's when the container mounts one at AUTH_MOUNT (`auth`, its
/// source as docker names it), else the sandbox's. Pure.
fn own_key_in(home: &Path, slug: &str, auth: Option<&str>) -> PathBuf {
    match auth {
        Some(source) => shared_key_in(home, source),
        None => sandbox_key_in(home, slug),
    }
}

pub fn sandbox_key(slug: &str) -> PathBuf {
    sandbox_key_in(&intentic_home(), slug)
}

pub fn shared_key(source: &str) -> PathBuf {
    shared_key_in(&intentic_home(), source)
}

/// Whether a value of SWITCH_ENV turns encryption off: `off`, as the README says, or the other ways a person writes
/// no. Anything else, unset included, leaves it on. Pure.
pub fn says_off(value: Option<&str>) -> bool {
    value.is_some_and(|value| {
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "off" | "0" | "false" | "no"
        )
    })
}

/// One value out of a NUL-framed env: the first non-empty one, which is the run contract's reading. Pure.
pub fn env_value(env: &[u8], name: &str) -> Option<String> {
    String::from_utf8_lossy(env)
        .split('\0')
        .filter_map(|pair| pair.split_once('='))
        .filter(|(key, value)| *key == name && !value.is_empty())
        .map(|(_, value)| value.to_string())
        .next()
}

/// An operator's key file, named in the variable `name`: an absolute path to a file that exists, refused before anything
/// starts otherwise. None when the variable is unset.
pub fn host_file(name: &str) -> Result<Option<PathBuf>> {
    let Some(value) = std::env::var(name).ok().filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let path = PathBuf::from(value);
    if !path.is_absolute() || !path.is_file() {
        bail!("{name} must name an existing absolute host file");
    }
    Ok(Some(path))
}

/// Where a run's key comes from.
#[derive(Debug, PartialEq, Eq)]
pub enum Source {
    /// The operator's own file (HOST_FILE_ENV), mounted from where it is.
    Given(PathBuf),
    /// What the container being replaced mounts, replayed as docker names it: an operator's file or ic's, it is the key
    /// the stores are encrypted with.
    Kept(String),
    /// ic's own key, made the first time a sandbox needs it (`prepare`).
    Own(PathBuf),
    /// No key: the operator opted out, and none exists that anything could be encrypted with.
    Off,
}

impl Source {
    pub fn is_on(&self) -> bool {
        !matches!(self, Source::Off)
    }

    /// The `-v` spec that mounts the key read-only where the daemon reads it; None when there is no key. A host file goes
    /// through `bind_spec`, which spells it the way the engine in use reaches it.
    pub fn mount(&self) -> Result<Option<String>> {
        let rest = format!("{KEY_MOUNT}:ro");
        Ok(match self {
            Source::Given(path) | Source::Own(path) => Some(docker::bind_spec(path, &rest)?),
            // Docker's own name for the source, handed back as it is, as the logins volume and the dev binds are.
            Source::Kept(source) => Some(format!("{source}:{rest}")),
            Source::Off => None,
        })
    }
}

/// What a run knows when it decides.
pub struct Facts<'a> {
    /// The operator's own file, named on this run.
    pub given: Option<&'a Path>,
    /// What the container being replaced mounts at KEY_MOUNT.
    pub mounted: Option<&'a str>,
    /// Whether what it mounts is ic's own key file, and that file is gone from this machine.
    pub mounted_gone: bool,
    /// Whether that container's env names a key (KEY_ENV): it was given one, still mounted or not.
    pub named: bool,
    /// The opt-out, this run's or the one the container carries.
    pub off: bool,
    /// Whether Docker Compose runs the container being replaced (compose.rs): its next `up` starts it from Compose's file,
    /// which mounts no key ic adds, so a key made here would leave its stores encrypted with a key the next container lacks.
    pub compose: bool,
    /// ic's own key for these stores, and whether it exists.
    pub own: &'a Path,
    pub own_made: bool,
}

/// The rule, in order: the operator's file; the key the container has; ic's own key if it exists already, whatever this
/// run asks, since something may be encrypted with it (a sandbox removed and set up again under its name gets its kept
/// volumes back, and a shared logins volume holds its siblings' stores); for a container that was given a key it no
/// longer mounts and that is not ic's, a stop, since a new key cannot read what the lost one encrypted and the daemon
/// would refuse to boot; the opt-out, or a container Docker Compose runs; a new key of ic's. Pure.
pub fn choose(slug: &str, facts: &Facts) -> Result<Source> {
    if let Some(given) = facts.given {
        return Ok(Source::Given(given.to_path_buf()));
    }
    if let Some(mounted) = facts.mounted {
        // Handed a bind source that is not there, docker makes an empty folder in its place and the daemon cannot start.
        if facts.mounted_gone {
            bail!(
                "{}",
                ui::explain(
                    &format!("{slug} was left as it is: its at-rest key {mounted} is gone from this machine."),
                    Some("its stored credentials are encrypted with that key, and cannot be read without it."),
                    Some("put the key file back from wherever you keep a copy of it, and run this again."),
                )
            );
        }
        return Ok(Source::Kept(mounted.to_string()));
    }
    if facts.own_made {
        return Ok(Source::Own(facts.own.to_path_buf()));
    }
    if facts.named {
        bail!(
            "{}",
            ui::explain(
                &format!("{slug} was left as it is: its container was given an at-rest key that it no longer mounts."),
                Some("its stored credentials are encrypted with that key, and ic holds no copy of it: with a new one the sandbox could not read them, and would not start."),
                Some(&format!("run this again with {HOST_FILE_ENV}=<that key file>.")),
            )
        );
    }
    if facts.off || facts.compose {
        return Ok(Source::Off);
    }
    Ok(Source::Own(facts.own.to_path_buf()))
}

/// What a run knows of the container it replaces.
pub struct Old<'a> {
    /// Its KEY_MOUNT source, as docker names it.
    pub mounted: Option<&'a str>,
    /// Its whole env, NUL-framed.
    pub env: &'a [u8],
    /// Whether Docker Compose runs it (compose.rs `owns`).
    pub compose: bool,
}

/// This run's key for a sandbox (`choose`), from what the container it replaces carries (`old`, None for a new one),
/// the logins volume it mounts (`auth`), the operator's file (`given`) and SWITCH_ENV.
pub fn decide(
    slug: &str,
    old: Option<&Old>,
    auth: Option<&str>,
    given: Option<&Path>,
) -> Result<Source> {
    let asked = std::env::var(SWITCH_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let carried = old.and_then(|old| env_value(old.env, SWITCH_ENV));
    let off = says_off(asked.as_deref().or(carried.as_deref()));
    let own = own_key_in(&intentic_home(), slug, auth);
    let own_made = own.exists();
    let mounted = old.and_then(|old| old.mounted);
    let source = choose(
        slug,
        &Facts {
            given,
            mounted,
            mounted_gone: !own_made
                && mounted.is_some_and(|source| {
                    Path::new(source) == own || docker::bind_source(&own).as_deref() == Some(source)
                }),
            named: old.is_some_and(|old| env_value(old.env, KEY_ENV).is_some()),
            off,
            compose: old.is_some_and(|old| old.compose),
            own: &own,
            own_made,
        },
    )?;
    // Overruled only by a key that exists already: one this sandbox was given, or the one its logins volume's siblings made.
    if off && source.is_on() {
        ui::note(&format!(
            "{SWITCH_ENV}=off does not apply to {slug}: it has an at-rest key already, and its stored credentials may be encrypted with it."
        ));
    }
    Ok(source)
}

/// Make ic's own key when this run's answer is a new one and `make` says it starts a container (a check starts none),
/// and say so: losing it loses the stores, so a person is told where it is the moment it exists.
pub fn prepare(source: &Source, slug: &str, auth: Option<&str>, make: bool) -> Result<()> {
    let Source::Own(path) = source else {
        return Ok(());
    };
    if !make || !ensure(path)? {
        return Ok(());
    }
    let whose = match auth {
        Some(volume) => format!("the logins volume {volume}"),
        None => slug.to_string(),
    };
    ui::note(&format!(
        "The credentials {whose} stores are encrypted at rest from now on, with a key made for it: {}. Keep that file: without it they cannot be read.",
        path.display()
    ));
    if let Some(volume) = auth {
        match siblings_without_key(volume, slug).as_slice() {
            [] => {}
            [other] => ui::warn(&format!(
                "{other} also mounts {volume} and has no key yet: it reads those credentials only once a recreate gives it this key (ic sandbox update {other}, rollback or rebuild)."
            )),
            others => ui::warn(&format!(
                "{} also mount {volume} and have no key yet: each reads those credentials only once a recreate gives it this key (ic sandbox update <slug>, rollback or rebuild).",
                others.join(", ")
            )),
        }
    }
    Ok(())
}

/// Make the key at `path` unless it exists: 32 bytes from the operating system's random source, placed by `place`. True
/// when this call made it.
pub fn ensure(path: &Path) -> Result<bool> {
    if is_key_file(path)? {
        return Ok(false);
    }
    let mut key = [0u8; KEY_LEN];
    getrandom::fill(&mut key).map_err(|err| {
        Fail(format!(
            "the operating system gave no random bytes for an at-rest key ({err}). Nothing was changed."
        ))
    })?;
    place(path, &key)
}

/// Whether a key file stands at `path`; refused when something else does, which can never be a key.
fn is_key_file(path: &Path) -> Result<bool> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => bail!(
            "{} is not a file, so it cannot be an at-rest key. Nothing was changed.",
            path.display()
        ),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => bail!("could not read {}: {err}", path.display()),
    }
}

/// Write `bytes` as the key at `path` unless one is there: to a temporary file beside it, moved into place only when
/// whole and only if nothing is there by then, so neither a crash nor a second ic run making the same key (two sandboxes
/// sharing a logins volume) leaves a short one or replaces one. Readable by this user alone on Unix; on Windows it takes
/// the ACL of the profile folder it is in, as the backup key does. Shared with a restore that brings a sandbox's key back
/// out of its backup (backup.rs). True when this call wrote it.
pub fn place(path: &Path, bytes: &[u8]) -> Result<bool> {
    if is_key_file(path)? {
        return Ok(false);
    }
    let file = staged(path, bytes)?;
    match file.persist_noclobber(path) {
        Ok(_) => Ok(true),
        // Another ic run made it since the look above: that one is the key.
        Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(err) => Err(Fail(format!(
            "could not write {}: {}",
            path.display(),
            err.error
        ))),
    }
}

/// `bytes` in a whole, synced temporary file beside `path`, in a keys folder only this user can open.
fn staged(path: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile> {
    let dir = path.parent().expect("a key path has a parent");
    let mut folder = std::fs::DirBuilder::new();
    folder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        folder.mode(0o700);
    }
    folder.create(dir)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".at-rest-").suffix(".part");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o600));
    }
    let mut file = builder.tempfile_in(dir)?;
    std::io::Write::write_all(&mut file, bytes)?;
    file.as_file().sync_all()?;
    Ok(file)
}

/* A KEY CARRIED IN FROM ANOTHER SANDBOX'S BACKUP (backup.rs). Restored stores encrypted under another sandbox's key are
handed to this one's daemon as its PREVIOUS key, the rotation door it already has: at boot it reads each store with
whichever key's id the store names and writes it back under this sandbox's own (migrateAtRestStores in the daemon's
at-rest.ts). The file is ic's, beside the sandbox's own key; a later restore carrying another key replaces it, because by
then the boot after the last one has re-encrypted everything the old one opened. */

/// Where a carried key waits for the daemon to rotate away from it. Pure.
fn previous_key_in(home: &Path, slug: &str) -> PathBuf {
    keys_dir(home).join(format!("at-rest-previous-{slug}.key"))
}

pub fn previous_key(slug: &str) -> PathBuf {
    previous_key_in(&intentic_home(), slug)
}

/// Write a carried key as `slug`'s previous key, replacing one an earlier restore left.
pub fn place_previous(slug: &str, bytes: &[u8]) -> Result<PathBuf> {
    let path = previous_key(slug);
    let file = staged(&path, bytes)?;
    file.persist(&path)
        .map_err(|err| Fail(format!("could not write {}: {}", path.display(), err.error)))?;
    Ok(path)
}

/// The id the daemon gives a key (`fingerprint` in at-rest.ts): the first 16 hex digits of the SHA-256 of its 32 bytes,
/// read off a key file the way `keyFromFile` reads one (raw bytes, 64 hex digits, or base64). None for what the daemon
/// would refuse as a key. Pure.
pub fn key_id_of(content: &[u8]) -> Option<String> {
    let bytes: Vec<u8> = if content.len() == KEY_LEN {
        content.to_vec()
    } else {
        let text = std::str::from_utf8(content).ok()?.trim();
        if text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit()) {
            (0..64)
                .step_by(2)
                .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
                .collect::<Option<Vec<u8>>>()?
        } else {
            base64_decode(text).filter(|bytes| bytes.len() == KEY_LEN)?
        }
    };
    (bytes.len() == KEY_LEN).then(|| sha256_hex(&bytes)[..16].to_string())
}

/// Standard base64 with padding, the one spelling `keyFromFile` accepts besides raw and hex. Pure.
pub(crate) fn base64_decode(text: &str) -> Option<Vec<u8>> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let body = text.trim_end_matches('=');
    if !text.len().is_multiple_of(4) || text.len() - body.len() > 2 {
        return None;
    }
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in body.bytes() {
        let value = ALPHABET.iter().position(|&a| a == c)? as u32;
        acc = (acc << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// The key id of the key file a container mounts, when this machine can read that file. None when it mounts none, or
/// one this machine cannot open (a volume, the other side of WSL).
pub fn mounted_key_id(container: &str) -> Option<String> {
    let inspect: Value = serde_json::from_str(&docker::inspect(container, "{{json .}}")?).ok()?;
    let file = local_path_of(&key_file(&inspect)?);
    key_id_of(&std::fs::read(file).ok()?)
}

/// The env a recreate replays with the previous key named where the daemon reads it. Pure.
pub fn with_previous_key_env(env: &[u8]) -> Vec<u8> {
    let mut env = env.to_vec();
    if env_value(&env, PREVIOUS_KEY_ENV).is_none() {
        if !env.is_empty() && !env.ends_with(&[0]) {
            env.push(0);
        }
        env.extend_from_slice(format!("{PREVIOUS_KEY_ENV}={PREVIOUS_KEY_MOUNT}").as_bytes());
        env.push(0);
    }
    env
}

/// The env a recreate replays, naming the key it mounts: a container that had none, or that was made through an image
/// whose contract did not replay the name, carries none. Pure.
pub fn with_key_env(env: &[u8]) -> Vec<u8> {
    let mut env = env.to_vec();
    if env_value(&env, KEY_ENV).is_none() {
        if !env.is_empty() && !env.ends_with(&[0]) {
            env.push(0);
        }
        env.extend_from_slice(format!("{KEY_ENV}={KEY_MOUNT}").as_bytes());
        env.push(0);
    }
    env
}

/// What ic adds to a run line beside the contract's for this answer: the opt-out, so the container carries it to every
/// later recreate. It rides there for HOST_ENV's reason (connect.rs): the contract replays only the names it lists, and
/// the images already published do not list it. Pure.
pub fn stamp(source: &Source) -> Vec<String> {
    match source {
        Source::Off => vec!["-e".to_string(), format!("{SWITCH_ENV}=off")],
        _ => Vec::new(),
    }
}

/// Whether a run line passes the daemon its key: an image from before encryption at rest replays no KEY_ENV, so the
/// daemon it starts reads nothing a newer one encrypted. Pure.
pub fn passes_key(argv: &[String]) -> bool {
    let named = format!("{KEY_ENV}=");
    argv.iter().any(|arg| arg.starts_with(&named))
}

/// The other sandboxes mounting the logins volume `volume` with no key yet. They cannot read the stores once this one has
/// encrypted them, until a recreate gives them the same key, which it does once that key exists (`choose`).
fn siblings_without_key(volume: &str, this: &str) -> Vec<String> {
    let Some(names) = docker::try_capture(&[
        "ps",
        "-a",
        "--filter",
        &format!("volume={volume}"),
        "--format",
        "{{.Names}}",
    ]) else {
        return Vec::new();
    };
    let names: Vec<String> = names.lines().map(str::trim).map(str::to_string).collect();
    slugs_of(&names)
        .into_iter()
        .filter(|slug| slug != this)
        .filter(|slug| docker::mount_source(&container_of(slug), KEY_MOUNT).is_none())
        .collect()
}

/// Delete ic's own key file. A failure is said, not raised: what it encrypted is gone either way.
pub fn forget(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => ui::warn(&format!("{} could not be deleted: {err}", path.display())),
    }
}

/// After a sandbox's volumes are deleted for good (trash.rs): its key goes too, unless this side's backups of it still
/// hold its encrypted stores, in which case it goes with them (tidy.rs).
pub fn forget_with_data(slug: &str) {
    let backed_up = crate::sandbox::backup::backups_dir(slug).exists()
        || crate::sandbox::backup::key_path(slug).exists();
    if !backed_up {
        forget(&sandbox_key(slug));
    }
}

/// The at-rest key file the sandbox mounts (this file), as a path on this machine. The placeholder a move
/// recreates from carries named volumes only, and a reshape that finds no key mounted can recover only ic's own key,
/// and only from the home it runs with: an operator's file, or a key made under another home, would stop the move with
/// "given an at-rest key that it no longer mounts" (the desktop-windows smoke, 2026-10-18). Read from
/// `HostConfig.Binds` first, then the effective bind mounts (a container made with `--mount` has no Binds). Docker
/// Desktop can name the source through its Linux drive mount, including after a recreate replays `.Mounts.Source`.
/// All those spellings must name the same Windows file, even when this run uses a different ic home. Shared with the
/// engine move (engine/moves.rs) and `ic sandbox start` (power.rs), which both refuse a key that is gone. Pure.
pub(crate) fn key_file(inspect: &Value) -> Option<PathBuf> {
    let marker = format!(":{}", KEY_MOUNT);
    inspect["HostConfig"]["Binds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .find_map(|bind| {
            let at = bind.rfind(&marker)?;
            let after = &bind[at + marker.len()..];
            (after.is_empty() || after.starts_with(':')).then(|| bind[..at].to_string())
        })
        .or_else(|| {
            inspect["Mounts"].as_array()?.iter().find_map(|mount| {
                (mount["Type"] == "bind" && mount["Destination"] == KEY_MOUNT)
                    .then(|| mount["Source"].as_str().map(str::to_string))
                    .flatten()
            })
        })
        .map(|source| windows_path_of(&source))
        .map(PathBuf::from)
}

/// A drive path from our WSL engine or Docker Desktop as Windows names it (`C:\Users\x`); anything else as it is. Pure.
pub(crate) fn windows_path_of(source: &str) -> String {
    let Some(rest) = [
        intentic_docker_host::wsl_path::DRIVES_ROOT,
        "/run/desktop/mnt/host/",
        "/host_mnt/",
        "/",
    ]
    .iter()
    .find_map(|prefix| source.strip_prefix(prefix)) else {
        return source.to_string();
    };
    let mut parts = rest.split('/');
    match parts.next() {
        Some(drive) if drive.len() == 1 && drive.chars().all(|c| c.is_ascii_alphabetic()) => {
            let tail: Vec<&str> = parts.filter(|part| !part.is_empty()).collect();
            format!("{}:\\{}", drive.to_ascii_uppercase(), tail.join("\\"))
        }
        _ => source.to_string(),
    }
}

/// A Windows path (`C:\\Users\\x`) as this machine can open it: itself on Windows, WSL's drive mount anywhere else, where
/// a drive that is not mounted is simply a path that is not there. Anything else as it is. Pure.
pub(crate) fn local_path_of(path: &Path) -> PathBuf {
    if cfg!(windows) {
        return path.to_path_buf();
    }
    let text = path.to_string_lossy();
    let mut chars = text.chars();
    match (chars.next(), chars.next(), chars.next()) {
        (Some(drive), Some(':'), Some('\\')) if drive.is_ascii_alphabetic() => {
            let tail: Vec<&str> = text[3..]
                .split('\\')
                .filter(|part| !part.is_empty())
                .collect();
            PathBuf::from(format!(
                "{}{}/{}",
                intentic_docker_host::wsl_path::DRIVES_ROOT,
                drive.to_ascii_lowercase(),
                tail.join("/")
            ))
        }
        _ => path.to_path_buf(),
    }
}

/// The key a container mounts when it is GONE from this machine: a directory stands where the file was (Docker makes
/// one at a bind source that went missing, then refuses to mount it onto a file), or nothing does while the folder
/// it lived in is there. Undefined when it is a file, when nothing is mounted, and when this machine cannot see that
/// folder at all, so a check run from the wrong side of WSL never calls a key lost that is merely out of its sight.
pub(crate) fn lost_key(inspect: &Value) -> Option<PathBuf> {
    let key = key_file(inspect)?;
    let local = local_path_of(&key);
    let gone = local.is_dir() || (!local.exists() && local.parent().is_some_and(Path::is_dir));
    gone.then_some(key)
}

/// What `ic sandbox start` says instead of docker's mount error when a sandbox's key is gone (`lost_key`). A runner's
/// stores hold only its pairing with the sandbox it works for, so a fresh one costs nothing; any other sandbox's
/// encrypted secrets are readable with the original key and nothing else. Pure.
pub(crate) fn lost_key_message(slug: &str, key: &Path) -> String {
    let headline = format!(
        "{slug} cannot start: the at-rest key its stores are encrypted with is gone from {}.",
        key.display()
    );
    match slug.strip_prefix("runner-") {
        Some(name) => ui::explain(
            &headline,
            Some("a runner's stores hold only its pairing, which no new key can read, so it cannot pair again as it is."),
            Some(&format!(
                "remove it and add it again from the sandbox it works for (Devices, this machine, its runner), or here: ic runner remove {name}"
            )),
        ),
        None => ui::explain(
            &headline,
            Some("its secrets, credentials and privacy vault can be read with that key and no other."),
            Some("put the original key file back at that path (from wherever it was copied), then start it again."),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mounting(source: &Path) -> Value {
        serde_json::json!({ "Mounts": [{
            "Type": "bind", "Source": source.to_str().unwrap(), "Destination": KEY_MOUNT,
        }] })
    }

    /// runner-omen, 2026-10-18: a smoke run recreated it under a temporary ic home, the home was wiped, and Docker put
    /// a directory where its key had been. Every start then ended in "not a directory".
    #[test]
    fn a_key_is_lost_when_a_directory_or_nothing_stands_in_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("at-rest-runner-omen.key");
        let inspect = mounting(&key);
        assert_eq!(lost_key(&inspect), Some(key.clone()));
        std::fs::create_dir(&key).unwrap();
        assert_eq!(lost_key(&inspect), Some(key.clone()));
        std::fs::remove_dir(&key).unwrap();
        std::fs::write(&key, [7u8; KEY_LEN]).unwrap();
        assert_eq!(lost_key(&inspect), None);
        assert_eq!(lost_key(&serde_json::json!({})), None);
    }

    /// A key in a folder this machine cannot see (the other side of WSL, an unmounted drive) is out of sight, not lost.
    #[test]
    fn a_key_whose_folder_this_machine_cannot_see_is_not_called_lost() {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("no-such-folder").join("key");
        assert_eq!(lost_key(&mounting(&key)), None);
    }

    #[test]
    fn a_windows_key_path_is_opened_through_wsls_drive_mount_off_windows() {
        let path = PathBuf::from(r"C:\Users\me\.intentic\keys\at-rest-a.key");
        let expected = if cfg!(windows) {
            path.clone()
        } else {
            PathBuf::from("/mnt/c/Users/me/.intentic/keys/at-rest-a.key")
        };
        assert_eq!(local_path_of(&path), expected);
        assert_eq!(
            local_path_of(Path::new("/srv/keys/a.key")),
            PathBuf::from("/srv/keys/a.key")
        );
    }

    #[test]
    fn a_lost_key_says_a_runner_is_re_added_and_a_sandbox_needs_its_key_back() {
        let key = Path::new("/keys/k");
        let runner = lost_key_message("runner-omen", key);
        assert!(runner.starts_with("runner-omen cannot start: the at-rest key"));
        assert!(runner.contains("ic runner remove omen"));
        let sandbox = lost_key_message("work", key);
        assert!(sandbox.contains("put the original key file back"));
        assert!(!sandbox.contains("ic runner remove"));
    }

    fn facts<'a>(own: &'a Path) -> Facts<'a> {
        Facts {
            given: None,
            mounted: None,
            mounted_gone: false,
            named: false,
            off: false,
            compose: false,
            own,
            own_made: false,
        }
    }

    #[test]
    fn the_key_is_kept_in_this_homes_keys_folder_and_nowhere_the_container_sees() {
        let home = Path::new("/home/ada/.intentic");
        assert_eq!(
            own_key_in(home, "sandbox-abc", None),
            Path::new("/home/ada/.intentic/keys/at-rest-sandbox-abc.key")
        );
        // Every sandbox sharing a logins volume reads one key, in a folder no slug can name.
        let shared = own_key_in(home, "sandbox-abc", Some("intentic-dev-agent-auth"));
        assert_eq!(
            shared,
            Path::new("/home/ada/.intentic/keys/at-rest-shared/intentic-dev-agent-auth.key")
        );
        assert_eq!(
            own_key_in(home, "sandbox-other", Some("intentic-dev-agent-auth")),
            shared
        );
        assert_ne!(
            own_key_in(home, "at-rest-shared", None).parent(),
            shared.parent()
        );
        // A host folder bound there is named by a digest, never by its path.
        let bound = own_key_in(home, "x", Some("/srv/auth"));
        let name = bound.file_name().unwrap().to_string_lossy().to_string();
        assert_eq!(name.len(), "0123456789abcdef.key".len());
        assert!(!name.contains('/'));
        assert_eq!(bound, own_key_in(home, "y", Some("/srv/auth")));
    }

    #[test]
    fn a_new_sandbox_gets_a_key_of_ics_own() {
        let own = Path::new("/h/keys/at-rest-a.key");
        assert_eq!(
            choose("a", &facts(own)).unwrap(),
            Source::Own(own.to_path_buf())
        );
        // One made already is the same answer: it is reused, never made again.
        let made = Facts {
            own_made: true,
            ..facts(own)
        };
        assert_eq!(choose("a", &made).unwrap(), Source::Own(own.to_path_buf()));
    }

    #[test]
    fn an_operators_own_file_wins() {
        let own = Path::new("/h/keys/at-rest-a.key");
        let given = Path::new("/srv/keys/a.key");
        for (mounted, own_made, off) in [
            (None, false, false),
            (None, true, false),
            (Some("/old/key"), true, false),
            (None, false, true),
        ] {
            let asked = Facts {
                given: Some(given),
                mounted,
                own_made,
                off,
                ..facts(own)
            };
            assert_eq!(
                choose("a", &asked).unwrap(),
                Source::Given(given.to_path_buf())
            );
        }
    }

    #[test]
    fn the_key_a_container_mounts_follows_it() {
        let own = Path::new("/h/keys/at-rest-a.key");
        let kept = Facts {
            mounted: Some("/srv/keys/a.key"),
            named: true,
            own_made: true,
            ..facts(own)
        };
        assert_eq!(
            choose("a", &kept).unwrap(),
            Source::Kept("/srv/keys/a.key".to_string())
        );
        // The opt-out does not take a key away: the stores are encrypted with it.
        let off = Facts { off: true, ..kept };
        assert_eq!(
            choose("a", &off).unwrap(),
            Source::Kept("/srv/keys/a.key".to_string())
        );
    }

    #[test]
    fn a_kept_key_that_is_gone_is_never_mounted() {
        let own = Path::new("/h/keys/at-rest-a.key");
        let gone = Facts {
            mounted: Some("/h/keys/at-rest-a.key"),
            mounted_gone: true,
            named: true,
            ..facts(own)
        };
        let refusal = choose("a", &gone).unwrap_err().0;
        assert!(refusal.contains("is gone"), "{refusal}");
        // An operator's file named on this run is theirs to answer for, and wins as ever.
        let given = Path::new("/srv/keys/a.key");
        assert_eq!(
            choose(
                "a",
                &Facts {
                    given: Some(given),
                    ..gone
                }
            )
            .unwrap(),
            Source::Given(given.to_path_buf())
        );
    }

    #[test]
    fn the_opt_out_leaves_a_sandbox_with_no_key_without_one() {
        let own = Path::new("/h/keys/at-rest-a.key");
        let off = Facts {
            off: true,
            ..facts(own)
        };
        assert_eq!(choose("a", &off).unwrap(), Source::Off);
        // But not one whose key ic already made: its kept volumes, or a shared volume's siblings, may be encrypted with it.
        let made = Facts {
            own_made: true,
            ..off
        };
        assert_eq!(choose("a", &made).unwrap(), Source::Own(own.to_path_buf()));
    }

    #[test]
    fn a_sandbox_compose_runs_gets_no_key_of_ics_making() {
        // Compose's next `up` starts it from its own file, which mounts no key ic adds: a key made now would encrypt
        // stores the next container cannot open (dyspozytornia under Komodo, 2026-10-27).
        let own = Path::new("/h/keys/at-rest-a.key");
        let compose = Facts {
            compose: true,
            ..facts(own)
        };
        assert_eq!(choose("a", &compose).unwrap(), Source::Off);
        // A key that exists already is still the stores' key: the one Compose's file mounts, ic's own, or an operator's.
        assert_eq!(
            choose(
                "a",
                &Facts {
                    mounted: Some("/srv/keys/a.key"),
                    ..compose
                }
            )
            .unwrap(),
            Source::Kept("/srv/keys/a.key".to_string())
        );
        assert_eq!(
            choose(
                "a",
                &Facts {
                    own_made: true,
                    ..compose
                }
            )
            .unwrap(),
            Source::Own(own.to_path_buf())
        );
        let given = Path::new("/srv/keys/b.key");
        assert_eq!(
            choose(
                "a",
                &Facts {
                    given: Some(given),
                    ..compose
                }
            )
            .unwrap(),
            Source::Given(given.to_path_buf())
        );
    }

    #[test]
    fn a_key_the_container_lost_is_never_replaced_by_a_new_one() {
        let own = Path::new("/h/keys/at-rest-a.key");
        let lost = Facts {
            named: true,
            ..facts(own)
        };
        let refusal = choose("a", &lost).unwrap_err().0;
        assert!(refusal.contains(HOST_FILE_ENV), "{refusal}");
        assert!(choose("a", &Facts { off: true, ..lost }).is_err());
        // ic's own key, its mount lost (a move between engines makes the container again without binds): mounted again.
        let ours = Facts {
            named: true,
            own_made: true,
            ..facts(own)
        };
        assert_eq!(choose("a", &ours).unwrap(), Source::Own(own.to_path_buf()));
    }

    #[test]
    fn off_is_said_the_ways_people_say_no() {
        for value in ["off", "OFF", " Off ", "0", "false", "no"] {
            assert!(says_off(Some(value)), "{value}");
        }
        for value in [None, Some("on"), Some("1"), Some("yes"), Some("")] {
            assert!(!says_off(value), "{value:?}");
        }
    }

    #[test]
    fn the_opt_out_rides_on_the_container_and_reads_back() {
        assert_eq!(stamp(&Source::Off), vec!["-e", "INTENTIC_AT_REST=off"]);
        assert!(stamp(&Source::Own(PathBuf::from("/k"))).is_empty());
        assert!(stamp(&Source::Kept("/k".to_string())).is_empty());
        let env = crate::util::nul_frame(&[("A", "b"), ("INTENTIC_AT_REST", "off")]);
        assert!(says_off(env_value(&env, SWITCH_ENV).as_deref()));
        // The contract's reading: the first non-empty value.
        let env = crate::util::nul_frame(&[("X", ""), ("X", "1"), ("X", "2")]);
        assert_eq!(env_value(&env, "X").as_deref(), Some("1"));
        assert_eq!(env_value(&env, "Y"), None);
    }

    #[test]
    fn a_recreate_names_the_key_once() {
        let env = crate::util::nul_frame(&[("A", "b")]);
        let named = with_key_env(&env);
        assert_eq!(
            env_value(&named, KEY_ENV).as_deref(),
            Some("/run/secrets/intentic-at-rest-key")
        );
        assert_eq!(with_key_env(&named), named);
        // An env that does not end its last pair still frames the new one.
        let unframed = with_key_env(b"A=b");
        assert_eq!(env_value(&unframed, "A").as_deref(), Some("b"));
        assert!(env_value(&unframed, KEY_ENV).is_some());
        assert!(env_value(&with_key_env(b""), KEY_ENV).is_some());
    }

    #[test]
    fn an_image_from_before_encryption_passes_no_key() {
        let argv =
            |pairs: &[&str]| -> Vec<String> { pairs.iter().map(|arg| arg.to_string()).collect() };
        assert!(passes_key(&argv(&[
            "run",
            "-e",
            "INTENTIC_AT_REST_KEY_FILE=/run/secrets/intentic-at-rest-key",
            "img"
        ])));
        assert!(!passes_key(&argv(&[
            "run",
            "-v",
            "/k:/run/secrets/intentic-at-rest-key:ro",
            "img"
        ])));
        assert!(!passes_key(&argv(&[
            "run",
            "-e",
            "INTENTIC_AT_REST_PREVIOUS_KEY_FILE=/p",
            "img"
        ])));
    }

    #[test]
    fn a_key_is_made_once_and_never_again() {
        let home = tempfile::tempdir().unwrap();
        let path = own_key_in(home.path(), "sandbox-abc", None);
        assert!(ensure(&path).unwrap());
        let key = std::fs::read(&path).unwrap();
        assert_eq!(key.len(), KEY_LEN);
        assert!(!ensure(&path).unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), key);
        // Each key its own random bytes.
        let other = own_key_in(home.path(), "sandbox-def", None);
        assert!(ensure(&other).unwrap());
        assert_ne!(std::fs::read(&other).unwrap(), key);
        // Nothing half-written is left beside them.
        let left: Vec<String> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        assert!(left.iter().all(|name| name.ends_with(".key")), "{left:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(path.parent().unwrap()), 0o700);
        }
    }

    #[test]
    fn a_shared_key_is_made_in_its_own_folder() {
        let home = tempfile::tempdir().unwrap();
        let path = own_key_in(home.path(), "sandbox-abc", Some("intentic-dev-agent-auth"));
        assert!(ensure(&path).unwrap());
        assert_eq!(std::fs::read(&path).unwrap().len(), KEY_LEN);
    }

    #[test]
    fn a_key_id_matches_the_daemons_fingerprint_in_every_spelling_it_reads() {
        let raw = [7u8; KEY_LEN];
        let id = sha256_hex(&raw)[..16].to_string();
        assert_eq!(key_id_of(&raw).as_deref(), Some(id.as_str()));
        let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            key_id_of(format!("{hex}\n").as_bytes()).as_deref(),
            Some(id.as_str())
        );
        // base64 of 32 bytes of 7: "BwcH" repeated, 43 characters and one '='.
        let b64 = format!("{}Bwc=", "BwcH".repeat(10));
        assert_eq!(key_id_of(b64.as_bytes()).as_deref(), Some(id.as_str()));
        assert_eq!(key_id_of(b"not a key"), None);
        assert_eq!(key_id_of(&[1u8; 31]), None);
    }

    #[test]
    fn a_carried_key_is_placed_only_where_none_is_and_a_previous_one_is_replaced() {
        let home = tempfile::tempdir().unwrap();
        let path = sandbox_key_in(home.path(), "sandbox-abc");
        assert!(place(&path, &[1u8; KEY_LEN]).unwrap());
        assert!(!place(&path, &[2u8; KEY_LEN]).unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), vec![1u8; KEY_LEN]);
        assert_eq!(
            previous_key_in(home.path(), "sandbox-abc"),
            home.path().join("keys/at-rest-previous-sandbox-abc.key")
        );
        let env = with_previous_key_env(b"A=b\0");
        assert_eq!(
            env_value(&env, PREVIOUS_KEY_ENV).as_deref(),
            Some(PREVIOUS_KEY_MOUNT)
        );
        assert_eq!(with_previous_key_env(&env), env);
    }

    #[test]
    fn what_is_not_a_key_file_is_refused_rather_than_mounted() {
        let home = tempfile::tempdir().unwrap();
        let path = own_key_in(home.path(), "sandbox-abc", None);
        std::fs::create_dir_all(&path).unwrap();
        assert!(ensure(&path).is_err());
        assert!(path.is_dir());
    }
}
