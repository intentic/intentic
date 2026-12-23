use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

use super::{base, Paths};
use crate::util::{bail, Fail, Result};

/* THE DISK'S RECOVERY KEY AND THE BOOT MENU'S PASSWORD. An encrypted install's first boot enrolls a recovery key for the
day the TPM cannot unlock the disk (a new board, changed Secure Boot settings) and keeps it in
/var/lib/intentic-os-recovery/disk-recovery-key.json, root's alone, until the owner says it is written down
(intentic-tpm-enroll). The boot menu's password, which a person needs only to edit a boot entry, is kept beside it
(intentic-boot-password) for good. `ic os recovery show` reads both, `acknowledge` deletes the key and leaves
`acknowledged` in its place, so the boot unit does not mint another.

Only root reads or deletes these files. The console helper redirects all output to tty1.

Intentic OS's own system (base.rs) keeps the key itself and has no boot menu. It gives the key to root, and for anyone
else it writes it on the machine's own screen, so there `show` as the owner answers where to look. */

impl Paths {
    fn recovery_dir(&self) -> PathBuf {
        self.at("/var/lib/intentic-os-recovery")
    }

    /// `{"createdAt", "keys": [{"volume", "uuid", "key"}]}`, until the owner acknowledges it.
    pub fn recovery_key(&self) -> PathBuf {
        self.recovery_dir().join("disk-recovery-key.json")
    }

    /// Left by `acknowledge`: the owner has the key, and none is kept here.
    pub fn recovery_acknowledged(&self) -> PathBuf {
        self.recovery_dir().join("acknowledged")
    }

    /// `{"user", "password", "setAt"}`: the boot menu's superuser, kept for good.
    pub fn boot_menu(&self) -> PathBuf {
        self.recovery_dir().join("boot-menu.json")
    }
}

fn require_owner() -> Result<()> {
    #[cfg(target_os = "linux")]
    if super::screen::from_an_agent() {
        bail!("Disk recovery is available only to the owner at the machine.");
    }
    // A test tree gives no additional privileges.
    if !crate::docker::is_root()
        && std::env::var_os(super::ROOT_VAR).is_none_or(|root| root.is_empty())
    {
        bail!("Disk recovery requires root or the local recovery console.");
    }
    Ok(())
}

/// What the base keeps, in the same shape. None when it put the key on the machine's screen instead of answering it.
fn ask_base() -> Result<Option<Value>> {
    if base::question("Status")?["guard"] == "nothing" {
        return Ok(Some(answer(None, false, None)));
    }
    let said = base::told(&json!("RecoveryKey"), Duration::from_secs(10))?;
    Ok(said["RecoveryKey"]["key"].as_str().map(|key| {
        answer(
            Some(&json!({ "keys": [{ "volume": "intentic-data", "key": key }] })),
            false,
            None,
        )
    }))
}

/// `ic os recovery show [--json]`.
pub fn show(json: bool) -> Result<()> {
    if base::here() {
        #[cfg(target_os = "linux")]
        if super::screen::from_an_agent() {
            bail!("Disk recovery is available only to the owner at the machine.");
        }
    } else {
        require_owner()?;
    }
    if json {
        crate::ui::send_human_to_stderr();
    }
    let answer = if base::here() {
        match ask_base()? {
            Some(answer) => answer,
            None => {
                crate::ui::done("The disk's recovery key is on this machine's own screen now.");
                return Ok(());
            }
        }
    } else {
        read(&Paths::here())?
    };
    if json {
        super::emit_json(&answer);
    } else {
        let reading = human(&answer);
        crate::ui::report("Disk recovery", None);
        crate::ui::note(&reading.lead);
        crate::ui::fields(&reading.fields);
        for note in &reading.notes {
            crate::ui::note(note);
        }
    }
    Ok(())
}

/// `{recoveryKeys, createdAt, acknowledged, bootMenu}` from the files under `paths`.
pub fn read(paths: &Paths) -> Result<Value> {
    let key = read_private(&paths.recovery_key())?;
    let menu = read_private(&paths.boot_menu())?;
    Ok(answer(
        key.as_ref(),
        paths.recovery_acknowledged().exists(),
        menu.as_ref(),
    ))
}

/// A root-only JSON file: None when it is missing, an error when it is there and cannot be read, since a key file
/// that reads as absent would tell the owner there is nothing to write down.
fn read_private(path: &std::path::Path) -> Result<Option<Value>> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|err| Fail(format!("{} is not JSON: {err}", path.display()))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => bail!("could not read {}: {err}", path.display()),
    }
}

/// The answer, from what the files hold. Pure. `recoveryKeys` is empty once acknowledged, and on a machine whose disk
/// is not encrypted, where `bootMenu` is null too.
pub fn answer(key: Option<&Value>, acknowledged: bool, menu: Option<&Value>) -> Value {
    let keys: Vec<Value> = key
        .and_then(|key| key["keys"].as_array())
        .map(|keys| {
            keys.iter()
                .filter(|entry| entry["key"].is_string())
                .map(|entry| {
                    json!({
                        "volume": entry["volume"].as_str(),
                        "uuid": entry["uuid"].as_str(),
                        "key": entry["key"].as_str(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let created = if keys.is_empty() {
        None
    } else {
        key.and_then(|key| key["createdAt"].as_str())
    };
    let menu = menu
        .filter(|menu| menu["password"].is_string())
        .map(|menu| {
            json!({
                "user": menu["user"].as_str().unwrap_or("root"),
                "password": menu["password"].as_str(),
            })
        });
    json!({
        "recoveryKeys": keys,
        "createdAt": created,
        "acknowledged": acknowledged && keys.is_empty(),
        "bootMenu": menu,
    })
}

/// What a person reads, in the renderer's pieces: a lead sentence, the keys and the boot menu as facts (each key
/// whole on its own line, to copy), then the sentences after them. Pure.
pub struct Reading {
    pub lead: String,
    pub fields: Vec<(String, String)>,
    pub notes: Vec<String>,
}

impl Reading {
    /// Every word of it, for a test to search.
    #[cfg(test)]
    fn text(&self) -> String {
        let mut out = self.lead.clone();
        for (name, value) in &self.fields {
            out.push_str(&format!("\n{name}: {value}"));
        }
        for note in &self.notes {
            out.push_str(&format!("\n{note}"));
        }
        out
    }
}

pub fn human(answer: &Value) -> Reading {
    let keys = answer["recoveryKeys"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut notes = Vec::new();
    let mut fields = Vec::new();
    let lead = if keys.is_empty() {
        if answer["acknowledged"] == true {
            "The disk's recovery key was handed over and is no longer kept on this machine."
        } else {
            "This machine has no saved disk recovery key."
        }
    } else {
        for entry in &keys {
            fields.push((
                format!("Recovery key ({})", entry["volume"].as_str().unwrap_or("?")),
                entry["key"].as_str().unwrap_or("?").to_string(),
            ));
        }
        notes.push(
            "Write it down and keep it away from the machine. This machine keeps it until you run \
             `ic os recovery acknowledge`."
                .to_string(),
        );
        "The disk's recovery key, for the day this machine's TPM cannot unlock it:"
    };
    if let Some(password) = answer["bootMenu"]["password"].as_str() {
        fields.push((
            "Boot menu".to_string(),
            format!(
                "user {}, password {password}",
                answer["bootMenu"]["user"].as_str().unwrap_or("root")
            ),
        ));
        notes.push(
            "The boot menu asks for its password only to edit a boot entry or open its command line.".to_string(),
        );
    }
    Reading {
        lead: lead.to_string(),
        fields,
        notes,
    }
}

/// `ic os recovery acknowledge`: the owner has written the key down, so this machine forgets it.
pub fn acknowledge() -> Result<()> {
    if base::here() {
        bail!("This machine keeps its recovery key, for its own screen to show again when the paper is lost.");
    }
    require_owner()?;
    let paths = Paths::here();
    if forget(&paths)? {
        crate::ui::done("The disk's recovery key is no longer kept on this machine; keep the copy you wrote down safe.");
    } else if paths.recovery_acknowledged().exists() {
        crate::ui::done("The disk's recovery key was handed over already; nothing is kept here.");
    } else {
        crate::ui::done(
            "This machine keeps no disk recovery key; there was nothing to acknowledge.",
        );
    }
    Ok(())
}

/// Leave `acknowledged`, then overwrite and delete the key: true when there was one. The mark goes first, so a power
/// cut between the two leaves a key that is still shown rather than none and no mark, which the boot unit would answer
/// with a new key.
pub fn forget(paths: &Paths) -> Result<bool> {
    use std::io::Write as _;
    let key = paths.recovery_key();
    let Ok(file) = std::fs::OpenOptions::new().write(true).open(&key) else {
        if key.exists() {
            bail!("could not open {} to remove it", key.display());
        }
        return Ok(false);
    };
    let stamp = json!({ "acknowledgedAt": crate::sandbox::now_ms() });
    super::write_atomic_mode(
        &paths.recovery_acknowledged(),
        format!("{stamp}\n").as_bytes(),
        0o600,
    )?;
    let fail = |err: std::io::Error| Fail(format!("could not remove {}: {err}", key.display()));
    let length = file.metadata().map_err(fail)?.len();
    let mut file = file;
    file.write_all(&vec![0u8; usize::try_from(length).unwrap_or(0)])
        .map_err(fail)?;
    file.sync_all().map_err(fail)?;
    drop(file);
    std::fs::remove_file(&key).map_err(fail)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "fhcdcbtb-ldtfnkbl-vrtnnubh-ihgthrgl-dukcretr-lkuvnbvg-kfgtbrdb-dnhjiudn";

    fn kept() -> Value {
        json!({
            "createdAt": "2026-12-07T10:00:00Z",
            "keys": [{ "volume": "/dev/nvme0n1p3", "uuid": "0b7c5f0e-1d5e-4a8e-9c47-1c1f2b3a4d5e", "key": KEY }]
        })
    }

    fn menu() -> Value {
        json!({ "user": "root", "password": "abcd-efgh-ijkm-npqr-stuv-wxyz", "setAt": "2026-12-07T10:00:01Z" })
    }

    #[test]
    fn a_kept_key_is_shown_with_the_boot_menu_password() {
        assert_eq!(
            answer(Some(&kept()), false, Some(&menu())),
            json!({
                "recoveryKeys": [{ "volume": "/dev/nvme0n1p3", "uuid": "0b7c5f0e-1d5e-4a8e-9c47-1c1f2b3a4d5e", "key": KEY }],
                "createdAt": "2026-12-07T10:00:00Z",
                "acknowledged": false,
                "bootMenu": { "user": "root", "password": "abcd-efgh-ijkm-npqr-stuv-wxyz" }
            })
        );
        let said = human(&answer(Some(&kept()), false, Some(&menu()))).text();
        assert!(said.contains(KEY) && said.contains("ic os recovery acknowledge"));
        assert!(said.contains("password abcd-efgh-ijkm-npqr-stuv-wxyz"));
    }

    #[test]
    fn nothing_kept_says_whether_it_was_handed_over() {
        let handed = answer(None, true, Some(&menu()));
        assert_eq!(handed["recoveryKeys"], json!([]));
        assert_eq!(handed["acknowledged"], true);
        assert_eq!(handed["createdAt"], Value::Null);
        assert!(human(&handed).text().contains("handed over"));
        let plain = answer(None, false, None);
        assert_eq!(
            plain,
            json!({ "recoveryKeys": [], "createdAt": null, "acknowledged": false, "bootMenu": null })
        );
        assert!(human(&plain).text().contains("no saved disk recovery key"));
    }

    #[test]
    fn a_key_left_beside_the_mark_is_still_shown() {
        // The mark is written before the key is removed: a cut between them shows the key again, not nothing.
        let both = answer(Some(&kept()), true, None);
        assert_eq!(both["acknowledged"], false);
        assert_eq!(both["recoveryKeys"][0]["key"], KEY);
    }

    #[cfg(unix)]
    #[test]
    fn acknowledging_marks_first_then_overwrites_and_deletes_the_key() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(dir.path());
        assert!(!forget(&paths).expect("nothing to forget"));
        assert!(!paths.recovery_acknowledged().exists());

        std::fs::create_dir_all(paths.recovery_dir()).expect("dir");
        std::fs::write(paths.recovery_key(), format!("{}\n", kept())).expect("key");
        std::fs::write(paths.boot_menu(), format!("{}\n", menu())).expect("menu");
        assert_eq!(read(&paths).expect("read")["recoveryKeys"][0]["key"], KEY);

        assert!(forget(&paths).expect("forgotten"));
        assert!(!paths.recovery_key().exists());
        let mark = std::fs::metadata(paths.recovery_acknowledged()).expect("marked");
        assert_eq!(mark.permissions().mode() & 0o777, 0o600);
        let after = read(&paths).expect("read");
        assert_eq!(after["recoveryKeys"], json!([]));
        assert_eq!(after["acknowledged"], true);
        assert_eq!(
            after["bootMenu"]["password"],
            "abcd-efgh-ijkm-npqr-stuv-wxyz"
        );
        assert!(!forget(&paths).expect("again"));
    }

    #[test]
    fn a_key_file_that_is_not_json_is_an_error_not_an_absent_key() {
        let dir = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(dir.path());
        std::fs::create_dir_all(paths.recovery_dir()).expect("dir");
        std::fs::write(paths.recovery_key(), "half a fi").expect("key");
        assert!(read(&paths).is_err());
    }

    #[test]
    fn every_contract_example_is_the_shape_made_here() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        for example in golden["recovery"].as_array().expect("recovery examples") {
            let keys = example["recoveryKeys"].as_array().expect("recoveryKeys");
            let kept = (!keys.is_empty())
                .then(|| json!({ "createdAt": example["createdAt"], "keys": keys }));
            let menu = (!example["bootMenu"].is_null()).then(|| {
                json!({ "user": example["bootMenu"]["user"], "password": example["bootMenu"]["password"], "setAt": "2026-12-07T10:00:01Z" })
            });
            let acknowledged = example["acknowledged"] == true;
            assert_eq!(&answer(kept.as_ref(), acknowledged, menu.as_ref()), example);
        }
    }
}
