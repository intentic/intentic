//! WHAT PAGES ARE TRANSLATED WITH, ON THIS COMPUTER: each file fetched once, from Mozilla, and kept only where it is what was
//! named (models.rs). What a private window was the first to need is kept apart, until the last of them closes: which
//! languages somebody has here says something of what they read.

use super::super::fetching::{brought, hash};
use super::models::{is_named, Part};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};

const PRIVATE: &str = "private";

#[derive(Debug, Default)]
pub struct Files {
    folder: PathBuf,
    /// What is there, and how large each is.
    kept: BTreeMap<String, u64>,
    private: BTreeMap<String, u64>,
}

impl Files {
    /// What the last run left, but for what is of no use any more: of a version of the app before this one, or half come.
    pub fn load(folder: PathBuf) -> Self {
        let _ = fs::remove_dir_all(folder.join(PRIVATE));
        let mut kept = BTreeMap::new();
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_named(&name) {
                kept.insert(name, entry.metadata().map_or(0, |file| file.len()));
            } else {
                let _ = fs::remove_file(entry.path());
            }
        }
        Files {
            folder,
            kept,
            private: BTreeMap::new(),
        }
    }

    fn has(&self, name: &str, private: bool) -> bool {
        self.kept.contains_key(name) || (private && self.private.contains_key(name))
    }

    /// Those of `parts` that are not here.
    pub fn missing(&self, parts: Vec<Part>, private: bool) -> Vec<Part> {
        let is_missing = |part: &Part| !self.has(part.name, private);
        parts.into_iter().filter(is_missing).collect()
    }

    /// How much of the disk is theirs, past any private window.
    pub fn size(&self) -> u64 {
        self.kept.values().sum()
    }

    /// Where `name` is, for a window of this kind.
    pub fn path(&self, name: &str, private: bool) -> Option<PathBuf> {
        let is_kept = self.kept.contains_key(name);
        self.has(name, private)
            .then(|| self.folder_of(private && !is_kept).join(name))
    }

    pub fn folder_of(&self, private: bool) -> PathBuf {
        if private {
            self.folder.join(PRIVATE)
        } else {
            self.folder.clone()
        }
    }

    pub fn came(&mut self, name: &str, size: u64, private: bool) {
        let here = if private {
            &mut self.private
        } else {
            &mut self.kept
        };
        here.insert(name.to_string(), size);
    }

    pub fn forget(&mut self) {
        for name in std::mem::take(&mut self.kept).into_keys() {
            let _ = fs::remove_file(self.folder.join(name));
        }
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private.clear();
        let _ = fs::remove_dir_all(self.folder.join(PRIVATE));
    }
}

/// Has `part` in `folder`, whole or not at all, and says how large it is there. `goes_on` as `brought` has it.
pub async fn fetched(
    part: &Part,
    folder: &Path,
    goes_on: impl FnMut(u64) -> bool,
) -> Result<u64, String> {
    fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let packed = folder.join(format!("{}.part", part.name));
    brought(&part.url, part.size, &packed, goes_on).await?;
    let (part, folder) = (part.clone(), folder.to_path_buf());
    tauri::async_runtime::spawn_blocking(move || unpacked(&part, &packed, &folder))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

fn unpacked(part: &Part, packed: &Path, folder: &Path) -> io::Result<u64> {
    let new = folder.join(format!("{}.new", part.name));
    let made = unpack(&part.url, packed, &new).and_then(|()| hash(&new));
    // What came is of no more use either way: going on from what is not it would come to the same.
    fs::remove_file(packed)?;
    if made.as_ref().is_ok_and(|made| made == part.name) {
        let size = fs::metadata(&new)?.len();
        fs::rename(&new, folder.join(part.name))?;
        return Ok(size);
    }
    let _ = fs::remove_file(&new);
    Err(made
        .err()
        .unwrap_or_else(|| io::Error::other("what came is not it")))
}

/// By the end of its address: the models are gzip's, the engine zstd's, and its script as it is.
fn unpack(url: &str, packed: &Path, new: &Path) -> io::Result<()> {
    let from = BufReader::new(File::open(packed)?);
    let mut to = File::create(new)?;
    let ending = Path::new(url).extension().and_then(|end| end.to_str());
    match ending {
        Some("gz") => io::copy(&mut flate2::bufread::GzDecoder::new(from), &mut to),
        Some("zst") => {
            let mut from =
                ruzstd::decoding::StreamingDecoder::new(from).map_err(io::Error::other)?;
            io::copy(&mut from, &mut to)
        }
        _ => io::copy(&mut { from }, &mut to),
    }?;
    to.sync_all()
}

#[cfg(test)]
mod tests {
    use super::super::models::parts;
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::Write;

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("translate-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn named(content: &[u8]) -> &'static str {
        let digest = Sha256::digest(content);
        let name: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        name.leak()
    }

    #[test]
    fn what_came_is_kept_only_where_it_is_what_was_named() {
        let at = folder("unpacked");
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(b"a model").unwrap();
        let level = ruzstd::encoding::CompressionLevel::Fastest;
        for (ending, packed) in [
            ("bin.gz", gz.finish().unwrap()),
            (
                "wasm.zst",
                ruzstd::encoding::compress_to_vec(&b"a model"[..], level),
            ),
            ("js", b"a model".to_vec()),
        ] {
            let from = at.join("came");
            let mut part = Part {
                name: named(b"another"),
                url: format!("https://a.test/a.{ending}"),
                size: 7,
            };
            fs::write(&from, &packed).unwrap();
            assert!(unpacked(&part, &from, &at).is_err());
            assert_eq!(fs::read_dir(&at).unwrap().count(), 0, "nothing is left");

            part.name = named(b"a model");
            fs::write(&from, &packed).unwrap();
            assert_eq!(unpacked(&part, &from, &at).unwrap(), 7);
            assert_eq!(fs::read(at.join(part.name)).unwrap(), b"a model");
            fs::remove_file(at.join(part.name)).unwrap();
        }
        fs::remove_dir_all(at).unwrap();
    }

    #[test]
    fn a_restart_finds_what_was_fetched_and_nothing_else() {
        let at = folder("load");
        let part = parts("de", "en").remove(0);
        fs::write(at.join(part.name), "script").unwrap();
        fs::write(at.join("0".repeat(64)), "of an app before").unwrap();
        fs::write(at.join(format!("{}.part", part.name)), "half").unwrap();
        fs::create_dir_all(at.join(PRIVATE)).unwrap();
        let mut files = Files::load(at.clone());
        assert_eq!(files.size(), 6);
        assert_eq!(fs::read_dir(&at).unwrap().count(), 1);
        assert_eq!(files.path(part.name, false), Some(at.join(part.name)));
        assert_eq!(files.path("history.json", true), None);
        files.forget();
        assert_eq!((files.size(), files.path(part.name, false)), (0, None));
        assert_eq!(fs::read_dir(&at).unwrap().count(), 0);
        fs::remove_dir_all(at).unwrap();
    }

    #[test]
    fn what_a_private_window_fetched_is_that_ones_alone_and_goes_with_it() {
        let at = folder("private");
        let mut files = Files::load(at.clone());
        let all = || parts("de", "en");
        let private = files.folder_of(true);
        fs::create_dir_all(&private).unwrap();
        for part in all() {
            fs::write(private.join(part.name), "").unwrap();
            files.came(part.name, 9, true);
        }
        assert!(files.missing(all(), true).is_empty());
        assert_eq!(files.missing(all(), false), all());
        assert_eq!(files.size(), 0);
        files.private_gone();
        assert_eq!(files.missing(all(), true), all());
        assert!(!private.exists());
        fs::remove_dir_all(at).unwrap();
    }
}
