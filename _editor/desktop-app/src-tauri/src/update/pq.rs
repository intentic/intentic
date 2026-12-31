/* THE RELEASE'S POST-QUANTUM SIGNATURE ON A DOWNLOADED UPDATE, checked between the download and the install.

The updater plugin checks the minisign signature (Ed25519 alone, which a quantum computer breaks). Each platform of a
release's latest.json also carries `pqSignature`, an hsig-root/1 signature (Ed25519 and SLH-DSA-SHA2-256s, which rests on
hash functions alone) by the release's post-quantum key over "<version>\n<platform>\n<sha256>\n", the installer's SHA-256
in lower-case hex, under the domain "intentic-desktop-update" (_tools/scripts/release/release-pq-sign.mjs signs it, and
the machine agent's release-pq-signature.ts spells the same bytes). A copy from before this ignores the field: the
plugin's manifest structs drop what they do not name.

The platform in what is signed is held to this computer's, not to whichever entry names the download: a manifest that
points this computer's entry at another platform's installer brings that installer's own valid signature with it.

The key and its cut-over are release-pq-key.json beside tauri.conf.json, written by release-pq-keygen.mjs and held equal
to the machine agent's by its test. Both are null until the owner makes the key, and with no key nothing is checked. With
one, a signature that is there must verify, and from the cut-over on it must be there. */

use base64::Engine;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// The suite and domain the release signs installers with.
const SUITE: &str = "hsig-root/1";
const DOMAIN: &str = "intentic-desktop-update";

/// The release's post-quantum key, as built into this copy: release-pq-key.json, which build.rs names.
const KEY_FILE: &str = include_str!(env!("RELEASE_PQ_KEY_FILE"));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleasePqKey {
    /// 96 bytes in base64url: Ed25519's 32, then SLH-DSA-SHA2-256s's 64.
    public_key: Option<String>,
    /// The first release whose installers must carry the signature.
    required_from: Option<String>,
}

/// A platform's `pqSignature` in latest.json.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PqSignature {
    suite: String,
    key_id: String,
    sig: String,
}

/// What the check found, for the log: no key built in, no signature to check (before the cut-over), or one that held.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checked {
    NoKey,
    Unsigned,
    Verified,
}

/// Checks the downloaded `bytes` of update `version`, offered at `download_url` to this computer by the release whose
/// latest.json is `manifest`. An `Err` says why the update must not be installed.
pub fn check(
    manifest: &Value,
    download_url: &str,
    version: &str,
    bytes: &[u8],
) -> Result<Checked, String> {
    check_under(KEY_FILE, manifest, download_url, version, bytes)
}

/// [`check`] under the key in `key_file`, a release-pq-key.json.
fn check_under(
    key_file: &str,
    manifest: &Value,
    download_url: &str,
    version: &str,
    bytes: &[u8],
) -> Result<Checked, String> {
    let key: ReleasePqKey = serde_json::from_str(key_file)
        .map_err(|error| format!("this copy's release-pq-key.json does not read: {error}"))?;
    check_with(
        &key,
        // The name the plugin looks its own entry up by. With none, no entry is this computer's.
        &tauri_plugin_updater::target().unwrap_or_default(),
        manifest,
        download_url,
        version,
        bytes,
        pq_suite::hsig_root::verify,
    )
}

fn check_with(
    key: &ReleasePqKey,
    here: &str,
    manifest: &Value,
    download_url: &str,
    version: &str,
    bytes: &[u8],
    verify: impl Fn(&str, &[u8], &[u8], &[u8]) -> bool,
) -> Result<Checked, String> {
    let Some(public) = key.public_key.as_deref() else {
        return Ok(Checked::NoKey);
    };
    let public = from_base64url(public)
        .filter(|bytes| bytes.len() == pq_suite::hsig_root::PUBLIC_BYTES)
        .ok_or("the post-quantum release key built into this copy is not an hsig-root/1 key")?;
    let required = key
        .required_from
        .as_deref()
        .is_some_and(|from| !older(version, from));
    let entry = platform_of(manifest, here, download_url);
    let Some((platform, field)) =
        entry.and_then(|(platform, entry)| entry.get("pqSignature").map(|field| (platform, field)))
    else {
        if required {
            return Err(format!(
                "v{version} carries no post-quantum signature for this download on {here}, and every release from v{} on does",
                key.required_from.as_deref().unwrap_or_default()
            ));
        }
        return Ok(Checked::Unsigned);
    };
    let signature = PqSignature::deserialize(field)
        .map_err(|error| format!("v{version}'s post-quantum signature does not read: {error}"))?;
    if signature.suite != SUITE {
        return Err(format!(
            "v{version}'s post-quantum signature is {}, not {SUITE}",
            signature.suite
        ));
    }
    let key_id = key_id(&public);
    if signature.key_id != key_id {
        return Err(format!(
            "v{version} is signed by post-quantum key {}, not the release's {key_id}",
            signature.key_id
        ));
    }
    let sig = from_base64url(&signature.sig).ok_or(format!(
        "v{version}'s post-quantum signature is not base64url"
    ))?;
    let digest = hex(&Sha256::digest(bytes));
    if verify(
        DOMAIN,
        message(version, platform, &digest).as_bytes(),
        &sig,
        &public,
    ) {
        Ok(Checked::Verified)
    } else {
        Err(format!(
            "the downloaded v{version} does not match its post-quantum signature (SHA-256 {digest})"
        ))
    }
}

/// What the release signs for an installer.
fn message(version: &str, platform: &str, sha256: &str) -> String {
    format!("{version}\n{platform}\n{sha256}\n")
}

/// The latest.json platform this download came from, and its entry: the one of `here`'s whose `url` the updater took.
/// Compared as parsed URLs, since the updater hands back its own parse of the string (`Update::download_url`), not the
/// string.
fn platform_of<'a>(
    manifest: &'a Value,
    here: &str,
    download_url: &str,
) -> Option<(&'a str, &'a Value)> {
    manifest
        .get("platforms")?
        .as_object()?
        .iter()
        .find(|(platform, entry)| {
            is_for(platform, here)
                && entry
                    .get("url")
                    .and_then(Value::as_str)
                    .and_then(|url| url::Url::parse(url).ok())
                    .is_some_and(|url| url.as_str() == download_url)
        })
        .map(|(platform, entry)| (platform.as_str(), entry))
}

/// Whether latest.json's `platform` is `here` (`linux-x86_64`), alone or with the kind of installer after it
/// (`linux-x86_64-appimage`): the two names the plugin looks for.
fn is_for(platform: &str, here: &str) -> bool {
    platform
        .strip_prefix(here)
        .is_some_and(|kind| !here.is_empty() && (kind.is_empty() || kind.starts_with('-')))
}

/// A key's short name: the first 16 hex digits of the SHA-256 of its bytes.
fn key_id(public: &[u8]) -> String {
    hex(&Sha256::digest(public))[..16].to_string()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Strict base64url: an alphabet the decoder would skip over is refused rather than read as fewer bytes.
fn from_base64url(text: &str) -> Option<Vec<u8>> {
    if text.is_empty()
        || !text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text.as_bytes())
        .ok()
}

/// Whether release `version` comes before `from`, both `major.minor.patch`. A version that does not read as one is
/// not older, so a cut-over that is set stays required for it.
pub(super) fn older(version: &str, from: &str) -> bool {
    let parts = |text: &str| -> Option<(u64, u64, u64)> {
        let mut numbers = text.split('-').next()?.split('.').map(str::parse::<u64>);
        let parsed = (
            numbers.next()?.ok()?,
            numbers.next()?.ok()?,
            numbers.next()?.ok()?,
        );
        numbers.next().is_none().then_some(parsed)
    };
    matches!((parts(version), parts(from)), (Some(version), Some(from)) if version < from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const URL: &str =
        "https://github.com/intentic/intentic/releases/download/v1.400.0/Intentic.AppImage";

    const HERE: &str = "linux-x86_64";

    fn key(required_from: Option<&str>) -> ReleasePqKey {
        ReleasePqKey {
            public_key: Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode([7u8; 96])),
            required_from: required_from.map(str::to_string),
        }
    }

    fn manifest(pq: Option<Value>) -> Value {
        let mut linux = serde_json::json!({ "signature": "minisign", "url": URL });
        if let Some(pq) = pq {
            linux["pqSignature"] = pq;
        }
        serde_json::json!({
            "version": "1.400.0",
            "platforms": {
                "linux-x86_64": linux,
                "windows-x86_64": { "signature": "minisign", "url": "https://example.invalid/setup.exe" }
            }
        })
    }

    fn signed() -> Value {
        serde_json::json!({ "suite": SUITE, "keyId": key_id(&[7u8; 96]), "sig": "c2ln" })
    }

    // The bytes signed, spelled out: release-pq-signature.test.ts in the machine agent pins the same literal, and the
    // release script signs what that module builds.
    #[test]
    fn signs_the_version_platform_and_installer_digest() {
        assert_eq!(
            message("1.400.0", "windows-x86_64", &"ab".repeat(32)),
            format!("1.400.0\nwindows-x86_64\n{}\n", "ab".repeat(32))
        );
        // SHA-256 of 96 zero bytes, as the agent's test names it.
        assert_eq!(key_id(&[0u8; 96]), "2ea9ab9198d16380");
    }

    #[test]
    fn verifies_the_downloads_digest_for_its_own_platform() {
        let seen = RefCell::new(Vec::new());
        let checked = check_with(
            &key(Some("1.400.0")),
            HERE,
            &manifest(Some(signed())),
            URL,
            "1.400.0",
            b"installer",
            |domain, message, sig, public| {
                seen.borrow_mut().push((
                    domain.to_string(),
                    String::from_utf8(message.to_vec()).unwrap(),
                    sig.to_vec(),
                    public.len(),
                ));
                true
            },
        );
        assert_eq!(checked, Ok(Checked::Verified));
        let digest = hex(&Sha256::digest(b"installer"));
        assert_eq!(
            seen.into_inner(),
            vec![(
                DOMAIN.to_string(),
                format!("1.400.0\nlinux-x86_64\n{digest}\n"),
                b"sig".to_vec(),
                96
            )]
        );
    }

    // Another platform's installer is signed by the same key for the same version, so its signature holds. A manifest that
    // offers it here must not have it checked as what it is.
    #[test]
    fn another_platforms_signature_does_not_answer_for_this_computer() {
        for (other, unsigned_here) in [
            ("linux-aarch64", true),
            ("linux-aarch64", false),
            ("darwin-x86_64", true),
            ("linux-x86_64_v3", true),
            ("linux-x86", true),
        ] {
            let mut offered = manifest((!unsigned_here).then(signed));
            offered["platforms"][other] =
                serde_json::json!({ "signature": "minisign", "url": URL, "pqSignature": signed() });
            let seen = RefCell::new(Vec::new());
            let checked = check_with(
                &key(Some("1.400.0")),
                HERE,
                &offered,
                URL,
                "1.400.0",
                b"installer",
                |_, message, _, _| {
                    let message = String::from_utf8(message.to_vec()).unwrap();
                    seen.borrow_mut().push(message.clone());
                    message.starts_with(&format!("1.400.0\n{other}\n"))
                },
            );
            assert!(checked.is_err(), "{other} {checked:?}");
            assert!(
                seen.into_inner()
                    .iter()
                    .all(|message| message.starts_with("1.400.0\nlinux-x86_64\n")),
                "{other}"
            );
        }
    }

    #[test]
    fn a_platform_is_this_computers_alone_or_with_its_kind_of_installer() {
        assert!(is_for("linux-x86_64", HERE));
        assert!(is_for("linux-x86_64-appimage", HERE));
        assert!(!is_for("linux-x86", HERE));
        assert!(!is_for("linux-x86_64_v3", HERE));
        assert!(!is_for("windows-x86_64", HERE));
        // Where the plugin has no name for the computer, nothing is its.
        assert!(!is_for("", ""));
        assert!(!is_for("-appimage", ""));
        // The plugin's name for a computer is the one latest.json spells (build-desktop.sh).
        if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            assert_eq!(tauri_plugin_updater::target().as_deref(), Some(HERE));
        }
    }

    #[test]
    fn a_signature_that_does_not_hold_refuses_the_update() {
        let refused = check_with(
            &key(None),
            HERE,
            &manifest(Some(signed())),
            URL,
            "1.400.0",
            b"installer",
            |_, _, _, _| false,
        );
        assert!(refused
            .unwrap_err()
            .contains("does not match its post-quantum signature"));
    }

    #[test]
    fn a_missing_signature_is_refused_from_the_cut_over_on_and_let_through_before_it() {
        let missing = check_with(
            &key(Some("1.400.0")),
            HERE,
            &manifest(None),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true,
        );
        assert!(missing
            .unwrap_err()
            .contains("carries no post-quantum signature"));
        let before = check_with(
            &key(Some("1.401.0")),
            HERE,
            &manifest(None),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true,
        );
        assert_eq!(before, Ok(Checked::Unsigned));
        let unset = check_with(
            &key(None),
            HERE,
            &manifest(None),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true,
        );
        assert_eq!(unset, Ok(Checked::Unsigned));
        // The updater's own parse of the URL is the same download as the string latest.json spells.
        let respelled = manifest(Some(signed()))
            .to_string()
            .replace("https://github.com", "HTTPS://GitHub.com:443");
        let respelled: Value = serde_json::from_str(&respelled).unwrap();
        let parsed = url::Url::parse(URL).unwrap();
        assert_eq!(
            check_with(
                &key(Some("1.400.0")),
                HERE,
                &respelled,
                parsed.as_str(),
                "1.400.0",
                b"x",
                |_, _, _, _| true
            ),
            Ok(Checked::Verified)
        );
        // A download latest.json does not name is one nothing was signed for.
        let elsewhere = check_with(
            &key(Some("1.400.0")),
            HERE,
            &manifest(Some(signed())),
            "https://example.invalid/other",
            "1.400.0",
            b"x",
            |_, _, _, _| true,
        );
        assert!(elsewhere
            .unwrap_err()
            .contains("carries no post-quantum signature"));
    }

    #[test]
    fn another_key_suite_or_garbled_signature_is_refused() {
        let other_key =
            serde_json::json!({ "suite": SUITE, "keyId": "0123456789abcdef", "sig": "c2ln" });
        let refused = check_with(
            &key(None),
            HERE,
            &manifest(Some(other_key)),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true,
        );
        assert!(refused
            .unwrap_err()
            .contains("signed by post-quantum key 0123456789abcdef"));
        let other_suite =
            serde_json::json!({ "suite": "hsig/1", "keyId": key_id(&[7u8; 96]), "sig": "c2ln" });
        assert!(check_with(
            &key(None),
            HERE,
            &manifest(Some(other_suite)),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true
        )
        .is_err());
        let garbled =
            serde_json::json!({ "suite": SUITE, "keyId": key_id(&[7u8; 96]), "sig": "c2l+" });
        assert!(check_with(
            &key(None),
            HERE,
            &manifest(Some(garbled)),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true
        )
        .is_err());
        assert!(check_with(
            &key(None),
            HERE,
            &manifest(Some(Value::from("text"))),
            URL,
            "1.400.0",
            b"x",
            |_, _, _, _| true
        )
        .is_err());
    }

    #[test]
    fn no_key_checks_nothing() {
        let none = ReleasePqKey {
            public_key: None,
            required_from: Some("1.0.0".into()),
        };
        assert_eq!(
            check_with(
                &none,
                HERE,
                &manifest(None),
                URL,
                "1.400.0",
                b"x",
                |_, _, _, _| panic!("nothing to verify with")
            ),
            Ok(Checked::NoKey)
        );
    }

    // What check() puts together, with a key built in: this computer's entry is found by the plugin's name for it, and the
    // real verifier refuses a signature the key never made.
    #[test]
    fn a_built_in_key_is_checked_with_the_real_verifier_for_this_computer() {
        assert_eq!(DOMAIN, "intentic-desktop-update");
        let here = tauri_plugin_updater::target().unwrap();
        let encoded = |bytes: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        let key_file = serde_json::json!({ "publicKey": encoded(&[7; 96]), "requiredFrom": null });
        let sig = encoded(&[0; pq_suite::hsig_root::SIG_BYTES]);
        let mut offered = serde_json::json!({ "platforms": {} });
        offered["platforms"][&here] = serde_json::json!({
            "url": URL,
            "pqSignature": { "suite": SUITE, "keyId": key_id(&[7; 96]), "sig": sig }
        });
        let refused = check_under(&key_file.to_string(), &offered, URL, "1.400.0", b"x");
        assert!(
            refused
                .as_ref()
                .is_err_and(|why| why.contains("does not match its post-quantum signature")),
            "{refused:?}"
        );
    }

    // The file shipped beside tauri.conf.json reads, and until the owner makes the key it holds none: every update is
    // installed exactly as before.
    #[test]
    fn the_built_in_key_file_reads() {
        let key: ReleasePqKey = serde_json::from_str(KEY_FILE).unwrap();
        if key.public_key.is_none() {
            assert_eq!(
                check(&manifest(None), URL, "1.400.0", b"x"),
                Ok(Checked::NoKey)
            );
        }
    }

    #[test]
    fn versions_compare_by_number() {
        assert!(older("1.399.9", "1.400.0"));
        assert!(older("1.9.0", "1.10.0"));
        assert!(!older("1.400.0", "1.400.0"));
        assert!(!older("2.0.0", "1.400.0"));
        assert!(!older("garbage", "1.400.0"));
    }

    // The real verifier over the contract's golden hsig-root/1 vector, so this copy's build of SLH-DSA is the one the
    // TypeScript signer agrees with (pq-suite's own golden test checks the same vector).
    #[test]
    fn the_real_verifier_checks_an_hsig_root_signature() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/crypto-suites.json"
        ))
        .unwrap();
        let vector = &golden["hsigRoot"][0];
        let hex_of = |name: &str| -> Vec<u8> {
            let text = vector[name].as_str().unwrap();
            (0..text.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
                .collect()
        };
        let domain = vector["domain"].as_str().unwrap();
        let (message, sig, public) = (hex_of("message"), hex_of("signature"), hex_of("public"));
        assert!(pq_suite::hsig_root::verify(domain, &message, &sig, &public));
        assert!(!pq_suite::hsig_root::verify(
            DOMAIN, &message, &sig, &public
        ));
    }
}
