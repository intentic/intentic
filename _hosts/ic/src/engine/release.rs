//! What a file off this ic's own GitHub release is checked against before the engine runs it: the release's SHA256SUMS,
//! believed once SHA256SUMS.sig is the release key's signature over it for this version. The machine agent checks its own
//! updates, and the ic it fetches, the same way (_devices/machine/src/release/release-signature.ts).

// allow(crypto-primitives): minisign's Ed25519 is the key every release is signed with; a release's second, post-quantum signature is checked by the machine agent, which brings this ic
use aws_lc_rs::signature::{UnparsedPublicKey, ED25519};
use blake2::{Blake2b512, Digest};

use crate::sandbox::at_rest::base64_decode;

/// The desktop updater's minisign key, exactly as `plugins.updater.pubkey` in tauri.conf.json spells it (a test holds them
/// equal).
const RELEASE_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEYzODRDRTZGODg4RkY5NkEKUldScStZK0liODZFODh5UWRTdmhLaCsyK09PS3dlV25XUUdQa0hiY1lUR2NGSGI3Smxaby9zRzYK";

const TRUSTED: &str = "trusted comment: ";

/// The SHA-256 the signed `sums` of release `version` list for `name`. An error says why they are not to be believed.
pub fn digest_of(name: &str, sums: &str, signature: &str, version: &str) -> Result<String, String> {
    signed(sums, signature, RELEASE_KEY, version).map_err(|why| {
        format!("the SHA256SUMS of v{version} is not signed by the release key: {why}")
    })?;
    listed(sums, name).ok_or_else(|| format!("v{version} publishes no {name}"))
}

/// Pure: what `sums` say of `name`, in lower case.
fn listed(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let (digest, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim_start().trim_start_matches('*');
        (digest.len() == 64 && file.strip_prefix("./").unwrap_or(file) == name)
            .then(|| digest.to_ascii_lowercase())
    })
}

/// Pure: whether `signature` is `key`'s over `sums` as release `version`'s. The version in the signed comment is what stops
/// an older release's sums from answering for a newer one.
fn signed(sums: &str, signature: &str, key: &str, version: &str) -> Result<(), String> {
    let key = lines(key)
        .get(1)
        .and_then(|line| base64_decode(line))
        .filter(|raw| raw.len() == 42)
        .ok_or("the release key built into this ic does not read")?;
    let written = lines(signature);
    let [_, over_file, comment, over_comment, ..] = written.as_slice() else {
        return Err("it is not a minisign signature".to_string());
    };
    let read = |line: &str, len: usize| {
        base64_decode(line)
            .filter(|raw| raw.len() == len)
            .ok_or("it is not a minisign signature")
    };
    let over_file = read(over_file, 74)?;
    let over_comment = read(over_comment, 64)?;
    let comment = comment
        .strip_prefix(TRUSTED)
        .ok_or("it is not a minisign signature")?;
    // `ED`, over the file's BLAKE2b-512: the only one Tauri's signer, which signs every release, makes.
    if &over_file[..2] != b"ED" {
        return Err("it is not a prehashed Ed25519 signature".to_string());
    }
    if over_file[2..10] != key[2..10] {
        return Err("another key signed it".to_string());
    }
    let key = UnparsedPublicKey::new(&ED25519, &key[10..]);
    key.verify(&Blake2b512::digest(sums.as_bytes()), &over_file[10..])
        .map_err(|_| "the signature does not match the file")?;
    key.verify(
        &[&over_file[10..], comment.as_bytes()].concat(),
        &over_comment,
    )
    .map_err(|_| "the signature over its comment does not match")?;
    let field = |name: &str| {
        comment
            .split('\t')
            .find_map(|field| field.strip_prefix(name)?.strip_prefix(':'))
            .unwrap_or("nothing it names")
    };
    if field("file") != "SHA256SUMS" {
        return Err(format!("it is for {}, not SHA256SUMS", field("file")));
    }
    if field("version") != version {
        return Err(format!("it is for release {}", field("version")));
    }
    Ok(())
}

/// Pure: a minisign file's lines. Tauri keeps the whole file in base64, minisign keeps it as text.
fn lines(file: &str) -> Vec<String> {
    let file = file.trim();
    let text = base64_decode(file)
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or_else(|| file.to_string());
    text.trim()
        .lines()
        .map(|line| line.trim_end_matches('\r').to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::base64;
    // allow(crypto-primitives): as above, and this plays the release that signs
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};

    // Release 1.468.0's own, as GitHub serves them.
    const SUMS: &str = include_str!("golden/release-1.468.0/SHA256SUMS");
    const SIGNATURE: &str = include_str!("golden/release-1.468.0/SHA256SUMS.sig");

    #[test]
    fn a_release_is_believed_by_its_signature_and_for_its_own_version() {
        let name = "intentic-engine-1.2.0-x86_64.tar.gz";
        assert_eq!(
            digest_of(name, SUMS, SIGNATURE, "1.468.0").as_deref(),
            Ok("083df9ecc56499cf810e481e6cabe28472ee6b06c2c0fbc52fe9cfcc2dc7d7ad")
        );
        let not = |sums: &str, signature: &str, version: &str| {
            digest_of(name, sums, signature, version).unwrap_err()
        };
        assert!(not(SUMS, SIGNATURE, "1.469.0").contains("it is for release 1.468.0"));
        assert!(not(&SUMS.replacen('0', "1", 1), SIGNATURE, "1.468.0").contains("does not match"));
        assert!(not(SUMS, "", "1.468.0").contains("not a minisign signature"));
        assert!(not(SUMS, "<html>404</html>", "1.468.0").contains("not a minisign signature"));
        assert_eq!(
            digest_of("engined-9-x86_64.tar.gz", SUMS, SIGNATURE, "1.468.0"),
            Err("v1.468.0 publishes no engined-9-x86_64.tar.gz".to_string())
        );
    }

    /// A key of our own signs what no release did: each way a signature can be real and still not the one wanted.
    #[test]
    fn a_signature_for_something_else_is_refused() {
        let pair = Ed25519KeyPair::generate().unwrap();
        let (id, other_id) = (*b"12345678", *b"87654321");
        let key = |id: &[u8; 8]| {
            let raw = [b"Ed".as_slice(), id, pair.public_key().as_ref()].concat();
            format!("untrusted comment: a key\n{}\n", base64(&raw))
        };
        let sign = |signs: &str, comment: &str, claims: &str| {
            let over_file = pair.sign(&Blake2b512::digest(signs.as_bytes()));
            let over_comment = pair.sign(&[over_file.as_ref(), comment.as_bytes()].concat());
            format!(
                "untrusted comment: a signature\n{}\n{TRUSTED}{claims}\n{}\n",
                base64(&[b"ED".as_slice(), &id, over_file.as_ref()].concat()),
                base64(over_comment.as_ref())
            )
        };
        let comment = "timestamp:1\tfile:SHA256SUMS\tversion:2.0.0";
        let good = sign(SUMS, comment, comment);
        assert_eq!(signed(SUMS, &good, &key(&id), "2.0.0"), Ok(()));
        assert_eq!(
            signed(SUMS, &base64(good.as_bytes()), &key(&id), "2.0.0"),
            Ok(())
        );
        let why = |signature: &str, key: &str| signed(SUMS, signature, key, "2.0.0").unwrap_err();
        assert!(why(&good, &key(&other_id)).contains("another key"));
        assert!(why(&good.replacen("RUQ", "RWQ", 1), &key(&id)).contains("prehashed"));
        assert!(why(&sign("other", comment, comment), &key(&id)).contains("does not match"));
        let older = "timestamp:1\tfile:SHA256SUMS\tversion:1.0.0";
        assert!(why(&sign(SUMS, older, older), &key(&id)).contains("release 1.0.0"));
        assert!(why(&sign(SUMS, older, comment), &key(&id)).contains("its comment"));
        let installer = "timestamp:1\tfile:Intentic.exe\tversion:2.0.0";
        assert!(why(&sign(SUMS, installer, installer), &key(&id)).contains("not SHA256SUMS"));
    }

    #[test]
    fn the_sums_are_read_as_every_tool_writes_them() {
        let digest = "AB".repeat(32);
        for line in [
            format!("{digest}  ./a.tar.gz"),
            format!("{digest}  a.tar.gz\r"),
            format!("{digest} *a.tar.gz"),
        ] {
            assert_eq!(listed(&line, "a.tar.gz"), Some("ab".repeat(32)), "{line:?}");
        }
        assert_eq!(
            listed(&format!("{digest}  ./a.tar.gz.sha256"), "a.tar.gz"),
            None
        );
        assert_eq!(listed("abcd  ./a.tar.gz", "a.tar.gz"), None);
    }

    #[test]
    fn the_key_is_the_desktop_updaters() {
        let config: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../_editor/desktop-app/src-tauri/tauri.conf.json"
        ))
        .unwrap();
        assert_eq!(
            config["plugins"]["updater"]["pubkey"].as_str(),
            Some(RELEASE_KEY)
        );
    }
}
