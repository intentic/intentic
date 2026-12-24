use std::io::Read;
use std::path::{Path, PathBuf};

use aws_lc_rs::aead;
use serde_json::{json, Value};

use crate::logfile::intentic_home;
use crate::sandbox::at_rest::{self, base64_decode};
use crate::util::{bail, base64, Fail, Result};

/* THE RECOVERY KIT (2026-12-15).

Every key a backup needs lives in `~/.intentic/keys` and nowhere else: each sandbox's backup key (restic's password,
backup.rs) and at-rest key (at_rest.rs), and the shared at-rest keys. A backup on a drive carries the at-rest key and
the sandbox's definition sealed under its backup key, so the backup key is the one thing that cannot ride with it, and
an OS reinstall takes it with the disk. `ic sandbox backup-kit` puts every one of them into one file, `ickit/1`, sealed
under a passphrase the person types, to be kept off the computer being wiped and apart from the drive;
`backup-kit-open` writes them back on the new one, never over a different key that is already there.

Sealing: Argon2id (m = 64 MiB, t = 3, p = 1, a fresh 16-byte
salt) stretches the passphrase into an AES-256-GCM key; a fresh 96-bit nonce; the header (format, KDF and its
parameters, salt, nonce) is the additional data, so a kit whose parameters were edited does not open. A passphrase
shorter than 12 characters is refused. The plaintext is JSON naming each key file, its kind and its sandbox, and each
sandbox's name and saved repository; no key is ever written anywhere but `~/.intentic/keys`. */

pub const FORMAT: &str = "ickit/1";
const M_COST: u32 = 65_536;
const T_COST: u32 = 3;
const P_COST: u32 = 1;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
pub const MIN_PASSPHRASE: usize = 12;

/// One key the kit carries: its file under the keys folder, its kind, its sandbox when it is one's, its bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct KitKey {
    pub file: String,
    pub kind: &'static str,
    pub slug: Option<String>,
    pub content: Vec<u8>,
}

/// The kind and sandbox a key file under the keys folder is, None for a file that is no key. Pure.
pub fn kind_of(file: &str) -> Option<(&'static str, Option<String>)> {
    if let Some(name) = file.strip_prefix("at-rest-shared/") {
        return (!name.is_empty() && !name.contains('/')).then_some(("at-rest-shared", None));
    }
    if let Some(slug) = file
        .strip_prefix("backup-")
        .and_then(|rest| rest.strip_suffix(".key"))
    {
        return Some(("backup", Some(slug.to_string())));
    }
    if let Some(slug) = file
        .strip_prefix("at-rest-")
        .and_then(|rest| rest.strip_suffix(".key"))
    {
        return Some(("at-rest", Some(slug.to_string())));
    }
    None
}

fn keys_dir() -> PathBuf {
    intentic_home().join("keys")
}

/// Every key this machine holds, in a stable order. One that cannot be read stops the kit: a kit that lacks it says so
/// only on the new computer, when the old one is gone.
fn collect(dir: &Path) -> Result<Vec<KitKey>> {
    let mut files: Vec<String> = Vec::new();
    for name in listed(dir)? {
        let path = dir.join(&name);
        if path.is_file() {
            files.push(name);
        } else if name == "at-rest-shared" && path.is_dir() {
            for shared in listed(&path)? {
                if path.join(&shared).is_file() {
                    files.push(format!("at-rest-shared/{shared}"));
                }
            }
        }
    }
    files.sort();
    let mut keys = Vec::new();
    for file in files {
        let Some((kind, slug)) = kind_of(&file) else {
            continue;
        };
        let path = dir.join(&file);
        let content = std::fs::read(&path).map_err(|err| {
            Fail(format!(
                "the key {} could not be read ({err}), so the kit would lack it. No kit was made.",
                path.display()
            ))
        })?;
        keys.push(KitKey {
            file,
            kind,
            slug,
            content,
        });
    }
    Ok(keys)
}

/// The names in a folder: none when it is not there.
fn listed(dir: &Path) -> Result<Vec<String>> {
    let names = std::fs::read_dir(dir).and_then(|entries| {
        entries
            .map(|entry| Ok(entry?.file_name().to_string_lossy().to_string()))
            .collect::<std::io::Result<Vec<String>>>()
    });
    match names {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => bail!(
            "{} could not be read ({err}). No kit was made.",
            dir.display()
        ),
        names => Ok(names.unwrap_or_default()),
    }
}

/// The kit's plaintext. Pure over what it is given.
pub fn payload(keys: &[KitKey], sandboxes: &[Value], machine: &str, made: u64) -> Value {
    json!({
        "v": 1,
        "made": made,
        "machine": machine,
        "keys": keys.iter().map(|key| json!({
            "file": key.file,
            "kind": key.kind,
            "slug": key.slug,
            "content": base64(&key.content),
        })).collect::<Vec<_>>(),
        "sandboxes": sandboxes,
    })
}

fn stretch(passphrase: &[u8], salt: &[u8], m: u32, t: u32, p: u32) -> Result<aead::LessSafeKey> {
    let params = argon2::Params::new(m, t, p, Some(32))
        .map_err(|err| Fail(format!("the kit's key parameters are not usable ({err})")))?;
    let mut key = [0u8; 32];
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(passphrase, salt, &mut key)
        .map_err(|err| Fail(format!("the passphrase could not be stretched ({err})")))?;
    let unbound = aead::UnboundKey::new(&aead::AES_256_GCM, &key)
        .map_err(|_| Fail("the kit's key could not be made".to_string()))?;
    Ok(aead::LessSafeKey::new(unbound))
}

/// What the AEAD binds: every header field, in one spelling. Pure.
fn header(m: u32, t: u32, p: u32, salt: &str, nonce: &str) -> String {
    format!("{FORMAT}|argon2id|{m}|{t}|{p}|{salt}|{nonce}")
}

/// The plaintext sealed under the passphrase, as the kit's one JSON line.
pub fn seal(passphrase: &str, plaintext: &[u8]) -> Result<Value> {
    if passphrase.chars().count() < MIN_PASSPHRASE {
        bail!("the passphrase must be at least {MIN_PASSPHRASE} characters long.");
    }
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut salt)
        .and_then(|()| getrandom::fill(&mut nonce))
        .map_err(|err| Fail(format!("the operating system gave no random bytes ({err})")))?;
    let (salt_b64, nonce_b64) = (base64(&salt), base64(&nonce));
    let aad = header(M_COST, T_COST, P_COST, &salt_b64, &nonce_b64);
    let mut sealed = plaintext.to_vec();
    stretch(passphrase.as_bytes(), &salt, M_COST, T_COST, P_COST)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad.as_bytes()),
            &mut sealed,
        )
        .map_err(|_| Fail("the kit could not be sealed".to_string()))?;
    Ok(json!({
        "format": FORMAT,
        "kdf": { "alg": "argon2id", "m": M_COST, "t": T_COST, "p": P_COST, "salt": salt_b64 },
        "nonce": nonce_b64,
        "sealed": base64(&sealed),
    }))
}

/// The plaintext out of a kit. One sentence for a wrong passphrase or an edited kit, which cannot be told apart.
pub fn open(passphrase: &str, kit: &Value) -> Result<Vec<u8>> {
    if kit["format"] != FORMAT || kit["kdf"]["alg"] != "argon2id" {
        bail!("this is not an Intentic recovery kit this ic reads.");
    }
    let number = |field: &str| {
        kit["kdf"][field]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
    };
    let (Some(m), Some(t), Some(p), Some(salt_b64), Some(nonce_b64), Some(sealed_b64)) = (
        number("m"),
        number("t"),
        number("p"),
        kit["kdf"]["salt"].as_str(),
        kit["nonce"].as_str(),
        kit["sealed"].as_str(),
    ) else {
        bail!("the recovery kit is not whole.");
    };
    // Parameters past what ic makes are refused rather than run: an edited kit must not make this machine stretch for hours.
    if m > 4 * M_COST || t > 4 * T_COST || p > 4 {
        bail!("the recovery kit asks for more work than any kit ic makes; it was not opened.");
    }
    let (Some(salt), Some(nonce), Some(mut data)) = (
        base64_decode(salt_b64),
        base64_decode(nonce_b64),
        base64_decode(sealed_b64),
    ) else {
        bail!("the recovery kit is not whole.");
    };
    let Ok(nonce) = <[u8; NONCE_LEN]>::try_from(nonce.as_slice()) else {
        bail!("the recovery kit is not whole.");
    };
    let aad = header(m, t, p, salt_b64, nonce_b64);
    let plain = stretch(passphrase.as_bytes(), &salt, m, t, p)?
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad.as_bytes()),
            &mut data,
        )
        .map_err(|_| {
            Fail(
                "the passphrase does not open this recovery kit (or the kit was changed)."
                    .to_string(),
            )
        })?;
    Ok(plain.to_vec())
}

/// What writing a kit's keys did: each written, already there the same, or left for a different key there.
#[derive(Debug, Default, PartialEq)]
pub struct Opened {
    pub imported: Vec<String>,
    pub same: Vec<String>,
    pub conflicts: Vec<String>,
}

fn label_of(key: &KitKey) -> String {
    match &key.slug {
        Some(slug) => slug.clone(),
        None => format!("shared:{}", key.file.trim_start_matches("at-rest-shared/")),
    }
}

fn push_once(list: &mut Vec<String>, label: String) {
    if !list.contains(&label) {
        list.push(label);
    }
}

/// The kit's keys out of its plaintext; a file name that is no key, or one that climbs out of the folder, is refused.
pub fn keys_of(plain: &Value) -> Result<Vec<KitKey>> {
    let mut keys = Vec::new();
    for entry in plain["keys"].as_array().into_iter().flatten() {
        let file = entry["file"].as_str().unwrap_or_default();
        let (Some((kind, slug)), Some(content)) = (
            kind_of(file),
            entry["content"].as_str().and_then(base64_decode),
        ) else {
            bail!(
                "the recovery kit holds an entry ic does not read ({file}); nothing was written."
            );
        };
        if slug
            .as_deref()
            .is_some_and(|slug| !crate::sandbox::is_slug(slug))
        {
            bail!("the recovery kit names a key of no sandbox ({file}); nothing was written.");
        }
        if file.contains("..") || file.starts_with('/') || file.contains('\\') {
            bail!("the recovery kit names a file outside the keys folder ({file}); nothing was written.");
        }
        keys.push(KitKey {
            file: file.to_string(),
            kind,
            slug,
            content,
        });
    }
    Ok(keys)
}

/// Each key written into `dir`, never over a different one. A label lands in one list only: a sandbox whose backup key
/// was written but whose at-rest key conflicts is a conflict.
pub fn write_keys(dir: &Path, keys: &[KitKey]) -> Result<Opened> {
    let mut opened = Opened::default();
    for key in keys {
        let path = dir.join(&key.file);
        let label = label_of(key);
        if at_rest::place(&path, &key.content)? {
            push_once(&mut opened.imported, label);
            continue;
        }
        let here = std::fs::read(&path).map_err(|err| {
            Fail(format!(
                "{} could not be read to compare it with the kit's: {err}",
                path.display()
            ))
        })?;
        if here == key.content {
            push_once(&mut opened.same, label);
        } else {
            push_once(&mut opened.conflicts, label);
        }
    }
    opened
        .imported
        .retain(|label| !opened.conflicts.contains(label));
    opened
        .same
        .retain(|label| !opened.conflicts.contains(label) && !opened.imported.contains(label));
    Ok(opened)
}

/// The passphrase off stdin's first line (its line ending dropped) and the rest of stdin.
fn read_stdin() -> Result<(String, String)> {
    let mut all = String::new();
    std::io::stdin()
        .read_to_string(&mut all)
        .map_err(|err| Fail(format!("could not read stdin ({err})")))?;
    let (first, rest) = all.split_once('\n').unwrap_or((all.as_str(), ""));
    Ok((first.trim_end_matches('\r').to_string(), rest.to_string()))
}

/// `ic sandbox backup-kit --out <path|-> --passphrase-stdin [--json]`.
pub fn make(out: String, as_json: bool) -> Result<()> {
    let (passphrase, _) = read_stdin()?;
    let keys = collect(&keys_dir())?;
    if keys.is_empty() {
        bail!("this machine holds no backup or at-rest keys, so there is no kit to make.");
    }
    let mut slugs: Vec<String> = keys.iter().filter_map(|key| key.slug.clone()).collect();
    slugs.sort();
    slugs.dedup();
    let names = crate::sandbox::loopback::display_names(&slugs);
    let sandboxes: Vec<Value> = slugs
        .iter()
        .map(|slug| {
            let name = names
                .iter()
                .find(|(s, _)| s == slug)
                .and_then(|(_, name)| name.clone());
            json!({
                "slug": slug,
                "name": name,
                "repo": crate::sandbox::backup::location_of(slug).spelled(),
            })
        })
        .collect();
    let plain = payload(
        &keys,
        &sandboxes,
        &crate::sandbox::connect::machine_label(),
        crate::sandbox::now_ms(),
    );
    let kit = seal(&passphrase, plain.to_string().as_bytes())?;
    if out == "-" {
        // allow(terminal-output): the kit itself, one line, which the machine agent hands to the browser to save.
        println!("{kit}");
        return Ok(());
    }
    let path = std::path::absolute(PathBuf::from(&out))?;
    crate::util::write_whole(&path, format!("{kit}\n").as_bytes(), 0o600)?;
    if as_json {
        // allow(terminal-output): the --json answer.
        println!(
            "{}",
            json!({ "written": path.to_string_lossy(), "keys": keys.len(), "sandboxes": slugs })
        );
    } else {
        crate::ui::done(&format!(
            "The recovery kit is in {}: {} keys of {} sandboxes. Keep it off this computer, and its passphrase apart from it.",
            path.display(),
            keys.len(),
            slugs.len()
        ));
    }
    Ok(())
}

/// `ic sandbox backup-kit-open <path|-> --passphrase-stdin [--json]`.
pub fn open_into_keys(from: String, as_json: bool) -> Result<()> {
    let (passphrase, rest) = read_stdin()?;
    let text = if from == "-" {
        rest
    } else {
        std::fs::read_to_string(&from)
            .map_err(|err| Fail(format!("could not read {from} ({err})")))?
    };
    let kit: Value = serde_json::from_str(text.trim())
        .map_err(|_| Fail("this is not an Intentic recovery kit this ic reads.".to_string()))?;
    let plain: Value = serde_json::from_slice(&open(&passphrase, &kit)?)
        .map_err(|_| Fail("the recovery kit opened but does not read.".to_string()))?;
    let opened = write_keys(&keys_dir(), &keys_of(&plain)?)?;
    if as_json {
        // allow(terminal-output): the --json answer.
        println!(
            "{}",
            json!({ "imported": opened.imported, "same": opened.same, "conflicts": opened.conflicts, "sandboxes": plain["sandboxes"] })
        );
    } else {
        crate::ui::done(&format!(
            "Opened the recovery kit: {} written, {} already here.",
            opened.imported.len(),
            opened.same.len()
        ));
        if !opened.conflicts.is_empty() {
            crate::ui::warn(&format!(
                "left as they are, since this machine holds different keys for them: {}",
                opened.conflicts.join(", ")
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_that_cannot_be_read_stops_the_kit() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(collect(&dir.path().join("none")).unwrap(), []);
        std::fs::write(dir.path().join("backup-a.key"), "k").unwrap();
        std::fs::create_dir(dir.path().join("at-rest-shared")).unwrap();
        std::fs::write(dir.path().join("at-rest-shared/logins.key"), "s").unwrap();
        let files: Vec<String> = collect(dir.path())
            .unwrap()
            .into_iter()
            .map(|key| key.file)
            .collect();
        assert_eq!(files, ["at-rest-shared/logins.key", "backup-a.key"]);
        // A file where the folder of keys should be: it is there and does not read.
        let Fail(why) = collect(&dir.path().join("backup-a.key")).unwrap_err();
        assert!(why.ends_with("No kit was made."), "{why}");
    }

    fn key(file: &str, content: &[u8]) -> KitKey {
        let (kind, slug) = kind_of(file).unwrap();
        KitKey {
            file: file.into(),
            kind,
            slug,
            content: content.to_vec(),
        }
    }

    #[test]
    fn key_files_are_told_apart_by_name() {
        assert_eq!(
            kind_of("backup-sandbox-a.key"),
            Some(("backup", Some("sandbox-a".into())))
        );
        assert_eq!(
            kind_of("at-rest-sandbox-a.key"),
            Some(("at-rest", Some("sandbox-a".into())))
        );
        assert_eq!(kind_of("at-rest-shared/k1"), Some(("at-rest-shared", None)));
        assert_eq!(kind_of("notes.txt"), None);
        assert_eq!(kind_of("at-rest-shared/a/b"), None);
    }

    #[test]
    fn a_kit_opens_with_its_passphrase_only() {
        let kit = seal("correct horse battery", b"{\"v\":1}").unwrap();
        assert_eq!(kit["format"], FORMAT);
        assert_eq!(
            open("correct horse battery", &kit).unwrap(),
            b"{\"v\":1}".to_vec()
        );
        let wrong = open("correct horse batterz", &kit).unwrap_err();
        assert!(wrong.0.contains("does not open"), "{}", wrong.0);
    }

    #[test]
    fn a_short_passphrase_is_refused() {
        assert!(seal("short", b"x").is_err());
    }

    #[test]
    fn an_edited_header_does_not_open() {
        let mut kit = seal("correct horse battery", b"x").unwrap();
        kit["kdf"]["t"] = json!(4);
        assert!(open("correct horse battery", &kit).is_err());
        let mut greedy = seal("correct horse battery", b"x").unwrap();
        greedy["kdf"]["m"] = json!(M_COST * 64);
        assert!(open("correct horse battery", &greedy)
            .unwrap_err()
            .0
            .contains("more work"));
    }

    #[test]
    fn opening_writes_new_keys_keeps_same_ones_and_never_overwrites_a_different_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("backup-same.key"), b"s").unwrap();
        std::fs::write(dir.path().join("backup-clash.key"), b"mine").unwrap();
        let keys = [
            key("backup-new.key", b"n"),
            key("at-rest-shared/k1", b"shared"),
            key("backup-same.key", b"s"),
            key("backup-clash.key", b"theirs"),
            key("at-rest-clash.key", b"r"),
        ];
        let opened = write_keys(dir.path(), &keys).unwrap();
        assert_eq!(
            opened.imported,
            vec!["new".to_string(), "shared:k1".to_string()]
        );
        assert_eq!(opened.same, vec!["same".to_string()]);
        assert_eq!(opened.conflicts, vec!["clash".to_string()]);
        assert_eq!(
            std::fs::read(dir.path().join("backup-clash.key")).unwrap(),
            b"mine"
        );
        assert_eq!(
            std::fs::read(dir.path().join("at-rest-shared/k1")).unwrap(),
            b"shared"
        );
    }

    #[test]
    fn a_kit_naming_a_file_outside_the_keys_folder_is_refused() {
        let plain = json!({ "keys": [{ "file": "at-rest-../../x.key", "content": base64(b"x") }] });
        assert!(keys_of(&plain).is_err());
        let fine = json!({ "keys": [{ "file": "backup-a.key", "content": base64(b"x") }] });
        assert_eq!(keys_of(&fine).unwrap().len(), 1);
    }

    #[test]
    fn the_plaintext_carries_every_key_and_each_sandboxs_repository() {
        let plain = payload(
            &[key("backup-a.key", b"x")],
            &[json!({ "slug": "a", "repo": "/r" })],
            "rog",
            7,
        );
        assert_eq!(plain["keys"][0]["content"], base64(b"x"));
        assert_eq!(plain["sandboxes"][0]["repo"], "/r");
    }
}
