//! AN EXTENSION AS A STORE SENDS IT: a CRX3 file, which is a zip with a signed header before it. Its id is the hash of the
//! key it was signed with, so a file that carries the id that was asked for and a good signature by that key is the one
//! that extension's maker uploaded, whatever carried it here. Pure, but for writing it out.

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAGIC: &[u8] = b"Cr24";
const SIGNED: &[u8] = b"CRX3 SignedData\x00";
/// More than any extension a store takes, unpacked.
const SIZE_MAX: u64 = 512 * 1024 * 1024;

const BROKEN: &str = "The store sent something that is not an extension.";

/// The next field of a protobuf message: its number and its bytes. None at the end, or where it is none of the kinds a
/// CRX header has.
fn field<'a>(message: &mut &'a [u8]) -> Option<(u64, &'a [u8])> {
    let tag = varint(message)?;
    // Kind 2, bytes with their length before them, is all a CRX header holds.
    if tag & 7 != 2 {
        return None;
    }
    let length = usize::try_from(varint(message)?).ok()?;
    let (bytes, rest) = message.split_at_checked(length)?;
    *message = rest;
    Some((tag >> 3, bytes))
}

fn varint(message: &mut &[u8]) -> Option<u64> {
    let mut value = 0u64;
    for at in 0..10 {
        let (byte, rest) = message.split_first()?;
        *message = rest;
        value |= u64::from(byte & 0x7f) << (7 * at);
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn number(bytes: &[u8]) -> Option<usize> {
    let four: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    usize::try_from(u32::from_le_bytes(four)).ok()
}

/// The id a key gives an extension: the first half of its hash, each hex digit as a letter from `a`.
pub fn id_of(key: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    letters(&Sha256::digest(key)[..16])
}

fn letters(id: &[u8]) -> String {
    id.iter()
        .flat_map(|byte| [byte >> 4, byte & 15])
        .map(|digit| char::from(b'a' + digit))
        .collect()
}

/// Whether `id` is written as an extension's is.
pub fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|letter| (b'a'..=b'p').contains(&letter))
}

pub struct Signed<'a> {
    /// The maker's public key: what a manifest carries to have this id when it is loaded from a folder.
    pub key: &'a [u8],
    pub zip: &'a [u8],
}

/// The zip of a CRX that is `id`'s and signed by its maker.
pub fn verified<'a>(crx: &'a [u8], id: &str) -> Result<Signed<'a>, String> {
    let broken = || BROKEN.to_string();
    if !crx.starts_with(MAGIC) || number(&crx[4..]) != Some(3) {
        return Err(broken());
    }
    let length = number(&crx[8..]).ok_or_else(broken)?;
    let header = crx.get(12..).and_then(|rest| rest.split_at_checked(length));
    let (header, zip) = header.ok_or_else(broken)?;
    let mut proofs = Vec::new();
    let mut data: &[u8] = &[];
    let mut rest = header;
    while let Some((number, bytes)) = field(&mut rest) {
        match number {
            2 => proofs.push(bytes),
            10_000 => data = bytes,
            _ => {}
        }
    }
    let mut said = data;
    let named = field(&mut said)
        .filter(|(number, _)| *number == 1)
        .map(|(_, id)| letters(id));
    if named.as_deref() != Some(id) {
        return Err("The store sent another extension than the one asked for.".into());
    }
    let mut signed = SIGNED.to_vec();
    signed.extend(u32::try_from(data.len()).unwrap_or(0).to_le_bytes());
    signed.extend_from_slice(data);
    signed.extend_from_slice(zip);
    for mut proof in proofs {
        let (mut key, mut signature): (&[u8], &[u8]) = (&[], &[]);
        while let Some((number, bytes)) = field(&mut proof) {
            match number {
                1 => key = bytes,
                2 => signature = bytes,
                _ => {}
            }
        }
        if id_of(key) != id {
            continue;
        }
        // allow(crypto-primitives): CRX3 fixes the algorithm, and the stores sign: we only check what they send.
        use aws_lc_rs::signature::{UnparsedPublicKey, RSA_PKCS1_2048_8192_SHA256};
        return UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, key)
            .verify(&signed, signature)
            .map(|()| Signed { key, zip })
            .map_err(|_| "This extension's signature is not its maker's.".to_string());
    }
    Err("This extension is not signed by its maker.".into())
}

struct Entry {
    path: PathBuf,
    folder: bool,
    deflated: bool,
    packed: std::ops::Range<usize>,
    size: u64,
}

fn half(bytes: &[u8], at: usize) -> Option<usize> {
    let two: [u8; 2] = bytes.get(at..at + 2)?.try_into().ok()?;
    Some(usize::from(u16::from_le_bytes(two)))
}

fn word(bytes: &[u8], at: usize) -> Option<usize> {
    number(bytes.get(at..)?)
}

/// What a zip holds, by the list at its end. A name that would land outside the folder it is written to refuses it all.
fn entries(zip: &[u8]) -> Option<Vec<Entry>> {
    const END: &[u8] = b"PK\x05\x06";
    const LISTED: &[u8] = b"PK\x01\x02";
    const LOCAL: &[u8] = b"PK\x03\x04";
    // Before a comment of any length a zip may end with.
    let from = zip.len().saturating_sub(22 + 0xffff);
    let end = from + zip[from..].windows(4).rposition(|four| four == END)?;
    let count = half(zip, end + 10)?;
    let mut at = word(zip, end + 16)?;
    let mut found = Vec::with_capacity(count);
    for _ in 0..count {
        if !zip.get(at..)?.starts_with(LISTED) {
            return None;
        }
        let (method, packed, size) = (
            half(zip, at + 10)?,
            word(zip, at + 20)?,
            word(zip, at + 24)?,
        );
        let (named, extra, comment) = (
            half(zip, at + 28)?,
            half(zip, at + 30)?,
            half(zip, at + 32)?,
        );
        let local = word(zip, at + 42)?;
        let name = std::str::from_utf8(zip.get(at + 46..at + 46 + named)?).ok()?;
        if !zip.get(local..)?.starts_with(LOCAL) || !matches!(method, 0 | 8) {
            return None;
        }
        let data = local + 30 + half(zip, local + 26)? + half(zip, local + 28)?;
        zip.get(data..data + packed)?;
        let path = PathBuf::from(name.replace('\\', "/"));
        if !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return None;
        }
        found.push(Entry {
            folder: name.ends_with('/'),
            path,
            deflated: method == 8,
            packed: data..data + packed,
            size: u64::try_from(size).ok()?,
        });
        at += 46 + named + extra + comment;
    }
    Some(found)
}

fn unpacked(zip: &[u8], entry: &Entry) -> Option<Vec<u8>> {
    let packed = &zip[entry.packed.clone()];
    if !entry.deflated {
        return Some(packed.to_vec());
    }
    let mut bytes = Vec::new();
    flate2::read::DeflateDecoder::new(packed)
        .take(entry.size + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 == entry.size).then_some(bytes)
}

/// Writes the extension into `folder`, new, its key in its manifest so that it is loaded under the id it has in its store.
pub fn unpack(signed: &Signed<'_>, folder: &Path) -> Result<(), String> {
    let said = |error: std::io::Error| format!("The extension could not be written: {error}");
    let held = entries(signed.zip).ok_or(BROKEN)?;
    if held.iter().map(|entry| entry.size).sum::<u64>() > SIZE_MAX {
        return Err("This extension is too large.".into());
    }
    let mut manifest = None;
    for entry in &held {
        let path = folder.join(&entry.path);
        // Written by the store beside what the maker signed, and refused by an engine that loads a folder.
        if entry.path.starts_with("_metadata") {
            continue;
        }
        if entry.folder {
            std::fs::create_dir_all(&path).map_err(said)?;
            continue;
        }
        let bytes = unpacked(signed.zip, entry).ok_or(BROKEN)?;
        if entry.path == Path::new("manifest.json") {
            manifest = Some(bytes);
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(said)?;
        }
        std::fs::write(&path, bytes).map_err(said)?;
    }
    let mut manifest = manifest
        .as_deref()
        .and_then(read_json)
        .filter(Value::is_object)
        .ok_or(BROKEN)?;
    manifest["key"] = Value::String(base64::engine::general_purpose::STANDARD.encode(signed.key));
    std::fs::write(folder.join("manifest.json"), manifest.to_string()).map_err(said)
}

/// JSON as Chromium reads a manifest: a byte order mark and whole-line comments are let be.
fn read_json(bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_start_matches('\u{feff}');
    serde_json::from_str(text).ok().or_else(|| {
        let plain: Vec<&str> = text
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect();
        serde_json::from_str(&plain.join("\n")).ok()
    })
}

/// What an extension may do that a person would want to know before adding it: which sites it reads and changes, and what
/// else of the browser and the computer it reaches, each by the name its manifest gives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reach {
    pub every_site: bool,
    pub sites: Vec<String>,
    pub uses: Vec<String>,
}

impl Reach {
    /// Whether this is more than `before` was allowed.
    pub fn beyond(&self, before: &Reach) -> bool {
        (self.every_site && !before.every_site)
            || (!before.every_site && self.sites.iter().any(|site| !before.sites.contains(site)))
            || self.uses.iter().any(|one| !before.uses.contains(one))
    }
}

/// What is said of an extension, read from the folder it was written to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct About {
    pub name: String,
    pub version: String,
    /// Its picture, as a `data:` URL.
    pub icon: Option<String>,
    /// The page its button opens, and its settings, in its own folder.
    pub popup: Option<String>,
    pub options: Option<String>,
    pub reach: Reach,
}

/// The permissions worth a line. The rest reach nothing a person has (a timer, its own storage), or are said by the sites.
const TOLD: [&str; 10] = [
    "bookmarks",
    "clipboardRead",
    "debugger",
    "downloads",
    "geolocation",
    "history",
    "management",
    "nativeMessaging",
    "proxy",
    "tabs",
];

pub fn about(folder: &Path) -> Option<About> {
    let manifest = std::fs::read(folder.join("manifest.json"))
        .ok()
        .and_then(|bytes| read_json(&bytes))?;
    let text = |value: &Value| value.as_str().map(str::to_string);
    let action = ["action", "browser_action", "page_action"]
        .iter()
        .find_map(|name| manifest.get(name))
        .cloned()
        .unwrap_or_default();
    let options = text(&manifest["options_ui"]["page"]).or_else(|| text(&manifest["options_page"]));
    Some(About {
        name: worded(folder, &manifest, &text(&manifest["name"])?),
        version: text(&manifest["version"])?,
        icon: icon(folder, &manifest["icons"]).or_else(|| icon(folder, &action["default_icon"])),
        popup: text(&action["default_popup"]).filter(|page| !page.is_empty()),
        options,
        reach: reach(&manifest),
    })
}

/// A name as an extension writes it: itself, or `__MSG_x__` for a line of its translations.
fn worded(folder: &Path, manifest: &Value, name: &str) -> String {
    let translated = || {
        let key = name.strip_prefix("__MSG_")?.strip_suffix("__")?;
        let locale = manifest["default_locale"].as_str()?;
        let lines = std::fs::read(folder.join("_locales").join(locale).join("messages.json"))
            .ok()
            .and_then(|bytes| read_json(&bytes))?;
        lines
            .as_object()?
            .iter()
            .find(|(line, _)| line.eq_ignore_ascii_case(key))
            .and_then(|(_, line)| line["message"].as_str().map(str::to_string))
    };
    translated().unwrap_or_else(|| name.to_string())
}

/// The smallest picture that is sharp in a menu, or the largest there is.
fn icon(folder: &Path, icons: &Value) -> Option<String> {
    const SHARP: u32 = 32;
    let named = match icons {
        Value::String(only) => Some(only.as_str()),
        Value::Object(sizes) => {
            let mut sizes: Vec<(u32, &str)> = sizes
                .iter()
                .filter_map(|(size, file)| Some((size.parse().ok()?, file.as_str()?)))
                .collect();
            sizes.sort_unstable();
            sizes
                .iter()
                .find(|(size, _)| *size >= SHARP)
                .or_else(|| sizes.last())
                .map(|(_, file)| *file)
        }
        _ => None,
    }?;
    let path = Path::new(named.trim_start_matches('/'));
    let inside = path
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let bytes = std::fs::read(folder.join(path)).ok().filter(|_| inside)?;
    let kind = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => "png",
        "jpg" | "jpeg" => "jpeg",
        "webp" => "webp",
        "svg" => "svg+xml",
        "gif" => "gif",
        _ => return None,
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/{kind};base64,{encoded}"))
}

fn reach(manifest: &Value) -> Reach {
    let list = |value: &Value| -> Vec<String> {
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|one| one.as_str().map(str::to_string))
            .collect()
    };
    // Manifest 2 lists its sites among its permissions.
    let named = list(&manifest["permissions"]);
    let scripts = manifest["content_scripts"].as_array();
    let places = list(&manifest["host_permissions"])
        .into_iter()
        .chain(named.iter().filter(|name| is_place(name)).cloned())
        .chain(
            scripts
                .into_iter()
                .flatten()
                .flat_map(|script| list(&script["matches"])),
        );
    let mut reach = Reach::default();
    for place in places {
        match site_in(&place) {
            None => reach.every_site = true,
            Some(site) => reach.sites.push(site),
        }
    }
    reach.sites.sort_unstable();
    reach.sites.dedup();
    if reach.every_site {
        reach.sites.clear();
    }
    reach.uses = TOLD
        .iter()
        .filter(|told| named.iter().any(|name| name == *told))
        .map(ToString::to_string)
        .collect();
    reach
}

fn is_place(name: &str) -> bool {
    name == "<all_urls>" || name.contains("://")
}

/// The site a match pattern is for, `*.example.com` as `example.com`; none for every site, or every one of a whole ending.
fn site_in(pattern: &str) -> Option<String> {
    let host = pattern.split_once("://")?.1.split('/').next()?;
    let host = host.strip_prefix("*.").unwrap_or(host);
    (!host.is_empty() && host != "*").then(|| host.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::encoding::{AsDer, PublicKeyX509Der};
    // allow(crypto-primitives): CRX3 fixes the algorithm, and this plays the store that signs.
    use aws_lc_rs::rsa::{KeyPair, KeySize};
    // allow(crypto-primitives): as above.
    use aws_lc_rs::signature::{KeyPair as _, RSA_PKCS1_SHA256};
    use std::io::Write;

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut zip, mut list) = (Vec::new(), Vec::new());
        for (name, bytes) in files {
            let mut packer =
                flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            packer.write_all(bytes).unwrap();
            let packed = packer.finish().unwrap();
            let at = zip.len() as u32;
            let sizes = |out: &mut Vec<u8>| {
                out.extend(0u32.to_le_bytes());
                out.extend((packed.len() as u32).to_le_bytes());
                out.extend((bytes.len() as u32).to_le_bytes());
                out.extend((name.len() as u16).to_le_bytes());
                out.extend(0u16.to_le_bytes());
            };
            zip.extend(b"PK\x03\x04\x14\x00\x00\x00\x08\x00\x00\x00\x00\x00");
            sizes(&mut zip);
            zip.extend(name.as_bytes());
            zip.extend(&packed);
            list.extend(b"PK\x01\x02\x14\x00\x14\x00\x00\x00\x08\x00\x00\x00\x00\x00");
            sizes(&mut list);
            list.extend([0u8; 10]);
            list.extend(at.to_le_bytes());
            list.extend(name.as_bytes());
        }
        let (count, at) = (files.len() as u16, zip.len() as u32);
        zip.extend(&list);
        zip.extend(b"PK\x05\x06\x00\x00\x00\x00");
        zip.extend(count.to_le_bytes());
        zip.extend(count.to_le_bytes());
        zip.extend((list.len() as u32).to_le_bytes());
        zip.extend(at.to_le_bytes());
        zip.extend(0u16.to_le_bytes());
        zip
    }

    fn bytes_field(number: u32, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for mut value in [(number << 3 | 2) as usize, bytes.len()] {
            while value > 0x7f {
                out.push(value as u8 | 0x80);
                value >>= 7;
            }
            out.push(value as u8);
        }
        out.extend(bytes);
        out
    }

    /// A CRX as a store signs one, and its id.
    fn crx(zip: &[u8]) -> (Vec<u8>, String) {
        let pair = KeyPair::generate(KeySize::Rsa2048).unwrap();
        let key: PublicKeyX509Der<'_> = pair.public_key().as_der().unwrap();
        let id = id_of(key.as_ref());
        use sha2::{Digest, Sha256};
        let data = bytes_field(1, &Sha256::digest(key.as_ref())[..16]);
        let mut signed = SIGNED.to_vec();
        signed.extend((data.len() as u32).to_le_bytes());
        signed.extend(&data);
        signed.extend(zip);
        let mut signature = vec![0; pair.public_modulus_len()];
        pair.sign(
            &RSA_PKCS1_SHA256,
            &aws_lc_rs::rand::SystemRandom::new(),
            &signed,
            &mut signature,
        )
        .unwrap();
        let proof = [bytes_field(1, key.as_ref()), bytes_field(2, &signature)].concat();
        let header = [bytes_field(2, &proof), bytes_field(10_000, &data)].concat();
        let mut out = b"Cr24\x03\x00\x00\x00".to_vec();
        out.extend((header.len() as u32).to_le_bytes());
        out.extend(header);
        out.extend(zip);
        (out, id)
    }

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("intentic-ext-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn a_signed_extension_is_written_out_under_the_id_it_has_in_its_store() {
        let manifest = br#"{"manifest_version":3,"name":"__MSG_extName__","version":"1.2","default_locale":"en",
            "icons":{"16":"i/16.png","48":"i/48.png"},"action":{"default_popup":"popup.html"},
            "permissions":["storage","tabs"],"host_permissions":["https://*.a.test/*"]}"#;
        let zip = zip_of(&[
            ("manifest.json", manifest),
            (
                "_locales/en/messages.json",
                br#"{"extname":{"message":"Quiet Pages"}}"#,
            ),
            ("_metadata/verified_contents.json", b"[]"),
            ("i/48.png", b"png"),
        ]);
        let (file, id) = crx(&zip);
        assert!(is_id(&id));
        let at = folder("whole");
        let signed = verified(&file, &id).unwrap();
        unpack(&signed, &at).unwrap();
        let about = about(&at).unwrap();
        assert_eq!(
            (about.name.as_str(), about.version.as_str()),
            ("Quiet Pages", "1.2")
        );
        assert_eq!(about.icon.as_deref(), Some("data:image/png;base64,cG5n"));
        assert_eq!(about.popup.as_deref(), Some("popup.html"));
        assert_eq!(
            about.reach,
            Reach {
                every_site: false,
                sites: vec!["a.test".into()],
                uses: vec!["tabs".into()]
            }
        );
        let written = read_json(&std::fs::read(at.join("manifest.json")).unwrap()).unwrap();
        let key = base64::engine::general_purpose::STANDARD
            .decode(written["key"].as_str().unwrap())
            .unwrap();
        assert_eq!(id_of(&key), id);
        assert!(!at.join("_metadata").exists());
        std::fs::remove_dir_all(&at).unwrap();
    }

    #[test]
    fn a_changed_file_another_extension_and_a_page_of_html_are_refused() {
        let (mut file, id) = crx(&zip_of(&[("manifest.json", b"{}")]));
        assert!(verified(&file, "aaaabbbbccccddddeeeeffffgggghhhh").is_err());
        *file.last_mut().unwrap() ^= 1;
        assert!(verified(&file, &id).is_err());
        assert!(verified(b"<!doctype html>", &id).is_err());
        assert!(verified(b"Cr24", &id).is_err());
    }

    #[test]
    fn nothing_is_written_outside_the_folder_given() {
        for name in ["../out.js", "/etc/out.js", "a/../../out.js"] {
            assert!(entries(&zip_of(&[(name, b"x")])).is_none(), "{name}");
        }
        assert!(entries(&zip_of(&[("a/b.js", b"x")])).is_some());
        assert!(entries(b"PK").is_none());
    }

    #[test]
    fn what_it_reaches_is_every_site_or_the_ones_it_names() {
        let of = |manifest: serde_json::Value| reach(&manifest);
        let everywhere = of(serde_json::json!({ "permissions": ["*://*/*", "history", "alarms"] }));
        assert_eq!(
            (everywhere.every_site, everywhere.uses.clone()),
            (true, vec!["history".to_string()])
        );
        let named = of(serde_json::json!({
            "content_scripts": [{ "matches": ["https://mail.test/*", "*://*.mail.test/*"] }]
        }));
        assert_eq!(
            (named.every_site, named.sites.clone()),
            (false, vec!["mail.test".to_string()])
        );
        assert!(everywhere.beyond(&named) && !named.beyond(&everywhere.clone()));
        assert!(!named.beyond(&named));
    }
}
