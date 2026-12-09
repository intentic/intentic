use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::Value;

use super::tarstream::{Entry, Reader};
use crate::docker;
use crate::logfile::Log;
use crate::util::{bail, Fail, Result};

/* THE NEW LAYERS' OWN BYTES, out of `docker save`.

Docker hands an image's layers out only whole, as `docker save`'s archive of every blob the image is made of, so the
archive is read as it streams and only the new layers' blobs are kept, on disk beside ic's home rather than in a /tmp
that may be memory. Which blob is which layer is said by the archive's `manifest.json` (the image's layers, in order)
and the image config it names (their content digests, Docker's diff ids), and both come after the blobs: Docker's
containerd image store writes the blobs in digest order, compressed, then the metadata. So the archive is read twice
there, once for the metadata and once for the blobs it names; it costs reading the image twice through Docker, minutes
on a large sandbox image, during which nothing in the sandbox stops. Docker's older image store writes each layer
uncompressed under its own diff id, and those are kept the first time round. */

/// Small blobs held in memory on the first pass: the image config and the manifests, never a layer worth keeping.
const SMALL: u64 = 8 << 20;

/// One read of `docker save <image>`: blobs whose archive path is in `keep` (or, by diff id, in `keep_ids`) are written
/// under `dir`, the small ones held, the rest passed over.
struct Pass {
    spooled: HashMap<String, PathBuf>,
    small: HashMap<String, Vec<u8>>,
}

fn archive_path(entry: &Entry) -> String {
    super::whiteout::normalize(&entry.path)
}

fn read_save(
    image: &str,
    dir: &Path,
    keep: &HashSet<String>,
    keep_ids: &HashSet<String>,
    log: &Log,
) -> Result<Pass> {
    log.section(&format!("docker save {image}"));
    let mut child = docker::command(&["save", image])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| Fail(format!("could not run docker save: {err}")))?;
    let stderr = drain(child.stderr.take());
    let stdout = child.stdout.take().expect("piped stdout");
    let mut reader = Reader::new(BufReader::with_capacity(1 << 20, stdout));
    let mut pass = Pass {
        spooled: HashMap::new(),
        small: HashMap::new(),
    };
    let outcome: io::Result<()> = (|| {
        while let Some(entry) = reader.next()? {
            let path = archive_path(&entry);
            if !entry.is_file() {
                reader.skip_data(&entry)?;
                continue;
            }
            let by_id = path
                .strip_prefix("blobs/sha256/")
                .is_some_and(|hex| keep_ids.contains(&format!("sha256:{hex}")));
            if keep.contains(&path) || by_id {
                let file = dir.join(format!("blob-{}", pass.spooled.len()));
                let mut out = BufWriter::new(File::create(&file)?);
                reader.copy_data(&entry, &mut out)?;
                out.flush()?;
                pass.spooled.insert(path, file);
            } else if entry.size <= SMALL {
                let data = reader.data(&entry)?;
                pass.small.insert(path, data);
            } else {
                reader.skip_data(&entry)?;
            }
        }
        Ok(())
    })();
    // Read to the end either way, so docker save is never left blocked on a full pipe.
    let _ = io::copy(&mut reader.into_inner(), &mut io::sink());
    let status = child.wait()?;
    let said = stderr.join().unwrap_or_default();
    if !status.success() {
        log.line(&said);
        bail!("docker save {image} failed: {}", said.trim());
    }
    outcome.map_err(|err| {
        Fail(format!(
            "the archive docker save made of {image} could not be read: {err}"
        ))
    })?;
    Ok(pass)
}

/// Reads a child's stderr to the end on its own thread, so a chatty child never blocks on it.
pub(super) fn drain<R: Read + Send + 'static>(
    stream: Option<R>,
) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut stream) = stream {
            let mut bytes = Vec::new();
            let _ = stream.read_to_end(&mut bytes);
            text = String::from_utf8_lossy(&bytes).into_owned();
        }
        text
    })
}

/// Which archive paths hold the layers at `positions` of the image, from the archive's `manifest.json` and the config it
/// names, checked against the diff ids Docker gave for the image (`diff_ids`). Pure over the archive's small files.
pub fn layer_paths(
    small: &HashMap<String, Vec<u8>>,
    diff_ids: &[String],
    from: usize,
) -> std::result::Result<Vec<String>, String> {
    let manifest: Value = small
        .get("manifest.json")
        .and_then(|bytes| serde_json::from_slice(bytes).ok())
        .ok_or("the archive has no manifest.json")?;
    let entry = manifest
        .as_array()
        .and_then(|images| images.first())
        .ok_or("the archive's manifest.json names no image")?;
    let layers: Vec<String> = entry["Layers"]
        .as_array()
        .ok_or("the archive's manifest names no layers")?
        .iter()
        .filter_map(|layer| layer.as_str().map(super::whiteout::normalize))
        .collect();
    let config_path = entry["Config"]
        .as_str()
        .map(super::whiteout::normalize)
        .ok_or("the archive's manifest names no config")?;
    let config: Value = small
        .get(&config_path)
        .and_then(|bytes| serde_json::from_slice(bytes).ok())
        .ok_or("the archive's image config could not be read")?;
    let saved_ids: Vec<String> = config["rootfs"]["diff_ids"]
        .as_array()
        .ok_or("the archive's image config lists no layers")?
        .iter()
        .filter_map(|id| id.as_str().map(str::to_string))
        .collect();
    if saved_ids != diff_ids {
        return Err(
            "the archive is not of the image that was inspected (its layers differ)".to_string(),
        );
    }
    if layers.len() != diff_ids.len() {
        return Err(format!(
            "the archive names {} layer blobs for an image of {} layers",
            layers.len(),
            diff_ids.len()
        ));
    }
    Ok(layers[from..].to_vec())
}

/// The blobs of `image`'s layers from position `from` on, written under `dir`, in layer order. `diff_ids` is the image's
/// whole chain as `docker image inspect` gave it.
pub fn new_layers(
    image: &str,
    diff_ids: &[String],
    from: usize,
    dir: &Path,
    log: &Log,
) -> Result<Vec<PathBuf>> {
    let wanted_ids: HashSet<String> = diff_ids[from..].iter().cloned().collect();
    let first = read_save(image, dir, &HashSet::new(), &wanted_ids, log)?;
    let paths = layer_paths(&first.small, diff_ids, from)
        .map_err(|why| Fail(format!("docker save {image}: {why}")))?;
    let mut spooled: BTreeMap<String, PathBuf> = first.spooled.into_iter().collect();
    let missing: HashSet<String> = paths
        .iter()
        .filter(|path| !spooled.contains_key(*path))
        .cloned()
        .collect();
    if !missing.is_empty() {
        log.line(&format!(
            "{} of the new layers are stored compressed under another name; reading the archive again for them",
            missing.len()
        ));
        let second = read_save(image, dir, &missing, &HashSet::new(), log)?;
        spooled.extend(second.spooled);
    }
    paths
        .iter()
        .map(|path| {
            spooled.get(path).cloned().ok_or_else(|| {
                Fail(format!(
                    "docker save {image} did not contain the layer {path}"
                ))
            })
        })
        .collect()
}

/// How a layer blob is compressed, by its first bytes: the tool that undoes it inside the container, or None for a
/// plain tar.
pub fn compression(head: &[u8]) -> Option<&'static str> {
    match head {
        [0x1f, 0x8b, ..] => Some("gzip"),
        [0x28, 0xb5, 0x2f, 0xfd, ..] => Some("zstd"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn small(manifest: &str, config: &str) -> HashMap<String, Vec<u8>> {
        HashMap::from([
            ("manifest.json".to_string(), manifest.as_bytes().to_vec()),
            ("blobs/sha256/cfg".to_string(), config.as_bytes().to_vec()),
        ])
    }

    #[test]
    fn the_new_layers_are_found_by_their_place_in_the_manifest() {
        let files = small(
            r#"[{"Config":"blobs/sha256/cfg","Layers":["blobs/sha256/l1","blobs/sha256/l2","blobs/sha256/l3"]}]"#,
            r#"{"rootfs":{"type":"layers","diff_ids":["sha256:a","sha256:b","sha256:c"]}}"#,
        );
        let ids = vec![
            "sha256:a".to_string(),
            "sha256:b".to_string(),
            "sha256:c".to_string(),
        ];
        assert_eq!(
            layer_paths(&files, &ids, 1).unwrap(),
            vec!["blobs/sha256/l2", "blobs/sha256/l3"]
        );
        assert_eq!(layer_paths(&files, &ids, 3).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn an_archive_of_another_image_is_refused() {
        let files = small(
            r#"[{"Config":"blobs/sha256/cfg","Layers":["blobs/sha256/l1"]}]"#,
            r#"{"rootfs":{"diff_ids":["sha256:z"]}}"#,
        );
        assert!(layer_paths(&files, &["sha256:a".to_string()], 0).is_err());
    }

    #[test]
    fn compression_is_told_by_the_first_bytes() {
        assert_eq!(compression(&[0x1f, 0x8b, 8, 0]), Some("gzip"));
        assert_eq!(compression(&[0x28, 0xb5, 0x2f, 0xfd]), Some("zstd"));
        assert_eq!(compression(b"usr/"), None);
    }
}
