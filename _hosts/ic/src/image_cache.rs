/* THE SANDBOX IMAGE, FETCHED BEFORE DOCKER EXISTS — so a fresh device's longest download overlaps its slowest waits. */

// Prefetch OCI blobs without Docker into ~/.intentic/image-cache/<image> while device setup proceeds; connect loads them, then pulls missing data.
// Anonymous-resolution or load failures fall back to docker pull. When Docker answers, pull directly, even for an existing image to refresh layers.
// state.json exposes manifest/byte progress; blobs/sha256 holds content and lock serializes prefetch with connect.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use intentic_ic_client::{Event, SetupPhase};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::engine::fetch::say_prefetch;
use crate::fetch;

/// The image a sandbox runs when nothing names another: the same default `ic sandbox connect` uses.
pub const DEFAULT_IMAGE: &str = "ghcr.io/intentic/sandbox:stable";

/// What a registry is asked to answer a tag with: an index (several platforms) or a single manifest, in either the
/// OCI or the Docker spelling.
const MANIFEST_ACCEPT: &str = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";

/// Blobs fetched at once. Docker's own pull uses three; a fourth helps a CDN that is slower per connection than the
/// line is, and more just splits the same bandwidth thinner.
const PARALLEL: usize = 4;

/// A cache nobody has touched for this long is from a setup that was given up on: swept by the next prefetch or connect.
const STALE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

/// How long a connect run waits on a prefetch that holds the cache without anything arriving before it stops trusting
/// it and pulls instead.
const STALL: Duration = Duration::from_secs(120);

/// `ghcr.io/intentic/sandbox:stable`, taken apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
    pub registry: String,
    pub repository: String,
    pub tag: String,
}

impl Reference {
    /// Only a reference that names its registry and a tag: a registry-less name is Docker Hub's or a local build's,
    /// and a digest reference is pinned on purpose — both are `docker pull`'s business, as before.
    pub fn parse(image: &str) -> Option<Reference> {
        let image = image.trim();
        if image.contains('@') {
            return None;
        }
        let (registry, rest) = image.split_once('/')?;
        if !(registry.contains('.') || registry.contains(':') || registry == "localhost") {
            return None;
        }
        let (repository, tag) = match rest.rsplit_once(':') {
            Some((repository, tag)) if !tag.contains('/') => (repository, tag),
            _ => (rest, "latest"),
        };
        if repository.is_empty() || tag.is_empty() {
            return None;
        }
        Some(Reference {
            registry: registry.to_string(),
            repository: repository.to_string(),
            tag: tag.to_string(),
        })
    }

    pub fn full(&self) -> String {
        format!("{}/{}:{}", self.registry, self.repository, self.tag)
    }

    /// A folder name that is the same reference every time and a path on every OS.
    fn slug(&self) -> String {
        self.full()
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect()
    }
}

/// One blob, as a manifest lists it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Descriptor {
    #[serde(rename = "mediaType")]
    pub media_type: String,
    pub digest: String,
    pub size: u64,
}

/// The image for this machine, resolved: its manifest (bytes as served, since the digest is of those bytes), and what
/// that manifest lists.
#[derive(Debug, Clone)]
pub struct Plan {
    pub manifest: Descriptor,
    pub manifest_bytes: Vec<u8>,
    pub config: Descriptor,
    pub layers: Vec<Descriptor>,
}

impl Plan {
    /// Bytes to fetch for the whole image: what a progress bar fills towards.
    pub fn total(&self) -> u64 {
        self.layers.iter().fold(self.config.size, |total, layer| {
            total.saturating_add(layer.size)
        })
    }
}

/// What `state.json` says, for a process watching another one fetch.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub reference: String,
    pub manifest_digest: String,
    pub done: u64,
    pub total: u64,
    /// `fetching` or `ready`.
    pub state: String,
}

/// The platform a sandbox runs as on this machine: Linux, on this CPU (Docker Desktop's VM matches its host's).
pub fn platform_arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        _ => "amd64",
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
}

/// Where every image's cache lives. `INTENTIC_IMAGE_CACHE` moves the root (tests, and a device whose home is the small
/// disk); `ic uninstall` deletes it whole.
pub fn cache_root() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(home) = crate::world::home() {
        return Some(home.join("image-cache"));
    }
    std::env::var_os("INTENTIC_IMAGE_CACHE")
        .filter(|root| !root.is_empty())
        .map(PathBuf::from)
        .or_else(|| home().map(|home| home.join(".intentic").join("image-cache")))
}

/// Where one image's cache lives.
pub fn dir_for(reference: &Reference) -> Option<PathBuf> {
    Some(cache_root()?.join(reference.slug()))
}

/// The 64 hex digits of a `sha256:…` digest, None for anything else. They name files in the cache and in the archive
/// docker reads, and a registry writes them: `sha256:../../x` is a path out of both. Pure.
fn digits_of(digest: &str) -> Option<&str> {
    let hex = digest.strip_prefix("sha256:")?;
    let plain = |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte);
    (hex.len() == 64 && hex.bytes().all(plain)).then_some(hex)
}

/// Where a blob is kept. A digest that is not one never gets this far: [`plan_from`] refuses it.
fn blob_path(dir: &Path, digest: &str) -> PathBuf {
    dir.join("blobs")
        .join("sha256")
        .join(digits_of(digest).unwrap_or("none"))
}

fn blob_name(digest: &str) -> String {
    format!("blobs/sha256/{}", digits_of(digest).unwrap_or("none"))
}

use crate::util::sha256_hex;

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|error| format!("could not read {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("could not read {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("sha256:{}", hex(&hasher.finalize())))
}

/* THE REGISTRY, ANONYMOUSLY — the token dance every public registry does, and nothing else. */

/// The `key="value"` pairs of a `WWW-Authenticate: Bearer ...` challenge.
pub fn bearer_challenge(header: &str) -> Option<Vec<(String, String)>> {
    let rest = header.trim().strip_prefix("Bearer ")?;
    let mut pairs = Vec::new();
    let mut remaining = rest.trim();
    while !remaining.is_empty() {
        let (key, after) = remaining.split_once('=')?;
        let after = after.trim_start();
        let (value, next) = if let Some(quoted) = after.strip_prefix('"') {
            let end = quoted.find('"')?;
            (&quoted[..end], &quoted[end + 1..])
        } else {
            match after.find(',') {
                Some(end) => (&after[..end], &after[end..]),
                None => (after, ""),
            }
        };
        pairs.push((key.trim().to_string(), value.to_string()));
        remaining = next.trim_start().trim_start_matches(',').trim_start();
    }
    Some(pairs)
}

/// A manifest as the registry served it: its bytes, and what the response's headers said about them.
struct Document {
    bytes: Vec<u8>,
    media_type: Option<String>,
    digest: Option<String>,
}

/// One registry, asked anonymously: the pull token a 401 pointed at is fetched once and reused for every blob.
struct Registry {
    agent: ureq::Agent,
    reference: Reference,
    token: Mutex<Option<String>>,
}

impl Registry {
    fn new(reference: &Reference) -> Registry {
        Registry {
            agent: fetch::agent(),
            reference: reference.clone(),
            token: Mutex::new(None),
        }
    }

    fn url(&self, kind: &str, name: &str) -> String {
        let registry = &self.reference.registry;
        let here = registry == "localhost" || registry.starts_with("localhost:");
        let scheme = if here { "http" } else { "https" };
        format!(
            "{scheme}://{registry}/v2/{}/{kind}/{name}",
            self.reference.repository
        )
    }

    fn auth_headers(&self) -> Vec<(&'static str, String)> {
        match self.token.lock().unwrap_or_else(|p| p.into_inner()).clone() {
            Some(token) => vec![("Authorization", format!("Bearer {token}"))],
            None => Vec::new(),
        }
    }

    /// Ask the challenge's realm for a pull token.
    fn authenticate(&self, challenge: &str) -> Result<(), String> {
        let pairs = bearer_challenge(challenge).ok_or_else(|| {
            format!("the registry asked for credentials this cannot give ({challenge})")
        })?;
        let get = |key: &str| {
            pairs
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(key))
                .map(|(_, value)| value.clone())
        };
        let realm = get("realm").ok_or("the registry's challenge names no realm")?;
        let scope = get("scope")
            .unwrap_or_else(|| format!("repository:{}:pull", self.reference.repository));
        let mut request = self.agent.get(&realm).query("scope", &scope);
        if let Some(service) = get("service") {
            request = request.query("service", &service);
        }
        let mut response = request
            .call()
            .map_err(|error| format!("could not get a pull token from {realm}: {error}"))?;
        let body: serde_json::Value = serde_json::from_slice(
            &response
                .body_mut()
                .read_to_vec()
                .map_err(|error| format!("could not read the pull token: {error}"))?,
        )
        .map_err(|error| format!("the pull token was not JSON: {error}"))?;
        let token = body["token"]
            .as_str()
            .or_else(|| body["access_token"].as_str())
            .ok_or("the registry's token answer had no token")?
            .to_string();
        *self.token.lock().unwrap_or_else(|p| p.into_inner()) = Some(token);
        Ok(())
    }

    /// GET a small document (a manifest), authenticating once when the registry asks.
    fn document(&self, url: &str) -> Result<Document, String> {
        for attempt in 0..2 {
            let mut request = self
                .agent
                .get(url)
                .header("Accept", MANIFEST_ACCEPT)
                .config()
                .http_status_as_error(false)
                .build();
            for (name, value) in self.auth_headers() {
                request = request.header(name, value);
            }
            let mut response = request.call().map_err(|error| format!("{url}: {error}"))?;
            let status = response.status().as_u16();
            let header = |name: &str| {
                response
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string)
            };
            if status == 401 && attempt == 0 {
                let challenge = header("www-authenticate").unwrap_or_default();
                self.authenticate(&challenge)?;
                continue;
            }
            if status != 200 {
                return Err(format!("{url} answered {status}"));
            }
            let media_type = header("content-type");
            let digest = header("docker-content-digest");
            let bytes = response
                .body_mut()
                .read_to_vec()
                .map_err(|error| format!("could not read {url}: {error}"))?;
            return Ok(Document {
                bytes,
                media_type,
                digest,
            });
        }
        Err(format!("{url} refused the pull token it issued"))
    }

    /// Whether the repository holds a manifest or a config of the digest `id`, believed only when its bytes match it.
    fn serves(&self, id: &str) -> Result<bool, String> {
        // An id is part of an address here.
        if digits_of(id).is_none() {
            return Ok(false);
        }
        for kind in ["manifests", "blobs"] {
            match self.document(&self.url(kind, id)) {
                Ok(document) => return Ok(format!("sha256:{}", sha256_hex(&document.bytes)) == id),
                Err(error) if error.ends_with("answered 404") => {}
                Err(error) => return Err(error),
            }
        }
        Ok(false)
    }

    /// The manifest of this machine's platform under the reference's tag.
    fn resolve(&self) -> Result<Plan, String> {
        let Document {
            bytes,
            media_type,
            digest,
        } = self.document(&self.url("manifests", &self.reference.tag))?;
        let document: serde_json::Value = serde_json::from_slice(&bytes)
            .map_err(|error| format!("the manifest was not JSON: {error}"))?;
        let media_type = document["mediaType"]
            .as_str()
            .map(str::to_string)
            .or(media_type)
            .unwrap_or_default();
        if document["manifests"].is_array() {
            let arch = platform_arch();
            let chosen = document["manifests"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|entry| {
                    entry["platform"]["os"] == "linux" && entry["platform"]["architecture"] == arch
                })
                .ok_or_else(|| format!("the image has no linux/{arch} build"))?;
            let digest = chosen["digest"]
                .as_str()
                .ok_or("the index lists a manifest without a digest")?;
            if digits_of(digest).is_none() {
                return Err(format!(
                    "the index lists a manifest by {digest}, which is no digest"
                ));
            }
            let Document {
                bytes,
                media_type: served_type,
                ..
            } = self.document(&self.url("manifests", digest))?;
            let media_type = chosen["mediaType"]
                .as_str()
                .map(str::to_string)
                .or(served_type)
                .unwrap_or_default();
            return plan_from(&bytes, &media_type, digest);
        }
        let digest = digest.unwrap_or_else(|| format!("sha256:{}", sha256_hex(&bytes)));
        plan_from(&bytes, &media_type, &digest)
    }

    /// One blob into the cache, resumed if a part is there, checked against its digest before it counts.
    fn blob(&self, dir: &Path, blob: &Descriptor, read: &AtomicU64) -> Result<(), String> {
        let path = blob_path(dir, &blob.digest);
        if let Ok(held) = std::fs::metadata(&path) {
            if held.len() == blob.size {
                read.store(blob.size, Ordering::Relaxed);
                return Ok(());
            }
            // Whatever this is, no fetch ends with it: docker would refuse the image over it every time.
            let _ = std::fs::remove_file(&path);
        }
        let url = self.url("blobs", &blob.digest);
        let mut attempt = 0;
        // allow(product-polling): retry backoff after a layer download that broke, three tries.
        loop {
            attempt += 1;
            let result = fetch::resumable(
                &self.agent,
                &url,
                &self.auth_headers(),
                &path,
                true,
                &mut |have, _| read.store(have, Ordering::Relaxed),
            );
            match result {
                Ok(()) => break,
                // A long fetch outlives an anonymous token (they last minutes): one fresh token, then the blob again.
                Err(error) if error.contains("401") && attempt == 1 => {
                    self.document(&self.url("manifests", &self.reference.tag))?;
                }
                Err(error) if attempt < 3 => {
                    crate::ui::note(&format!("a layer download broke ({error}); retrying"));
                    std::thread::sleep(Duration::from_secs(3 * attempt));
                }
                Err(error) => return Err(error),
            }
        }
        let actual = file_sha256(&path)?;
        if actual != blob.digest {
            let _ = std::fs::remove_file(&path);
            return Err(format!(
                "a layer arrived damaged ({} came back as {actual}); trying again starts it over",
                blob.digest
            ));
        }
        Ok(())
    }
}

/// How long the registry's word on one id may take: a manifest or a config, a few kilobytes.
const WORD_LIMIT: Duration = Duration::from_secs(20);

/// Whether the registry serves the image docker knows as `id` (`sha256:…`) in the sandbox's repository, whatever its
/// tags name now: it is then a release, and a pull brings it back. Docker's id is the manifest's digest in the containerd
/// store and the config's in the classic one, so both are asked for. An `Err` is no answer.
pub fn published(id: &str) -> Result<bool, String> {
    let reference = Reference::parse(DEFAULT_IMAGE).ok_or("the default image names no registry")?;
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(WORD_LIMIT))
        .build()
        .new_agent();
    Registry {
        agent,
        ..Registry::new(&reference)
    }
    .serves(id)
}

/// A manifest's own bytes, read for what it lists.
pub fn plan_from(bytes: &[u8], media_type: &str, digest: &str) -> Result<Plan, String> {
    let actual = format!("sha256:{}", sha256_hex(bytes));
    if actual != digest {
        return Err(format!(
            "the manifest does not match its digest ({digest}, got {actual})"
        ));
    }
    #[derive(Deserialize)]
    struct Manifest {
        config: Descriptor,
        layers: Vec<Descriptor>,
    }
    let manifest: Manifest = serde_json::from_slice(bytes)
        .map_err(|error| format!("the manifest could not be read: {error}"))?;
    for blob in std::iter::once(&manifest.config).chain(&manifest.layers) {
        if digits_of(&blob.digest).is_none() {
            return Err(format!(
                "the manifest lists a layer by {}, which is no sha256 digest",
                blob.digest
            ));
        }
    }
    Ok(Plan {
        manifest: Descriptor {
            media_type: if media_type.is_empty() {
                "application/vnd.oci.image.manifest.v1+json".to_string()
            } else {
                media_type.to_string()
            },
            digest: digest.to_string(),
            size: bytes.len() as u64,
        },
        manifest_bytes: bytes.to_vec(),
        config: manifest.config,
        layers: manifest.layers,
    })
}

fn write_state(dir: &Path, state: &State) {
    if let Ok(text) = serde_json::to_string(state) {
        let temporary = dir.join("state.json.tmp");
        if std::fs::write(&temporary, text).is_ok() {
            let _ = std::fs::rename(&temporary, dir.join("state.json"));
        }
    }
}

pub fn read_state(dir: &Path) -> Option<State> {
    serde_json::from_str(&std::fs::read_to_string(dir.join("state.json")).ok()?).ok()
}

/// The lock a fetching process holds. Released when the file is dropped, by the OS itself if the process dies.
fn lock_file(dir: &Path) -> Result<File, String> {
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("could not create {}: {error}", dir.display()))?;
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("lock"))
        .map_err(|error| format!("could not open the cache's lock: {error}"))
}

fn try_lock(dir: &Path) -> Result<Option<File>, String> {
    let file = lock_file(dir)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => {
            Err(format!("could not lock the cache: {error}"))
        }
    }
}

/// Fetch everything `plan` lists that the cache does not hold yet, `PARALLEL` at a time, calling `progress(done, total)`
/// about once a second from this thread. The caller holds the lock.
fn fetch_all(
    registry: &Arc<Registry>,
    dir: &Path,
    plan: &Plan,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    std::fs::create_dir_all(dir.join("blobs").join("sha256"))
        .map_err(|error| format!("could not create the cache: {error}"))?;
    std::fs::write(blob_path(dir, &plan.manifest.digest), &plan.manifest_bytes)
        .map_err(|error| format!("could not write the manifest: {error}"))?;
    let mut blobs = vec![plan.config.clone()];
    blobs.extend(plan.layers.iter().cloned());
    // Largest first, so the long poles start early and the last minute is not one 400 MB layer on one connection.
    blobs.sort_by_key(|blob| std::cmp::Reverse(blob.size));
    let counters: Arc<Vec<AtomicU64>> = Arc::new(
        blobs
            .iter()
            .map(|blob| {
                AtomicU64::new(fetch::on_disk(&blob_path(dir, &blob.digest)).min(blob.size))
            })
            .collect(),
    );
    let queue = Arc::new(Mutex::new((0..blobs.len()).collect::<Vec<usize>>()));
    let failure: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let blobs = Arc::new(blobs);
    let total = plan.total();
    let mut workers = Vec::new();
    // Each worker holds a clone until it ends, so the last one's end is the channel's disconnection.
    let (alive, all_ended) = std::sync::mpsc::channel::<()>();
    for _ in 0..PARALLEL {
        let (registry, queue, failure, blobs, counters, dir, alive) = (
            registry.clone(),
            queue.clone(),
            failure.clone(),
            blobs.clone(),
            counters.clone(),
            dir.to_path_buf(),
            alive.clone(),
        );
        workers.push(std::thread::spawn(move || {
            let _alive = alive;
            loop {
                if failure.lock().unwrap_or_else(|p| p.into_inner()).is_some() {
                    return;
                }
                let next = {
                    let mut queue = queue.lock().unwrap_or_else(|p| p.into_inner());
                    if queue.is_empty() {
                        return;
                    }
                    queue.remove(0)
                };
                if let Err(error) = registry.blob(&dir, &blobs[next], &counters[next]) {
                    *failure.lock().unwrap_or_else(|p| p.into_inner()) = Some(error);
                    return;
                }
            }
        }));
    }
    drop(alive);
    let done = || {
        counters
            .iter()
            .map(|counter| counter.load(Ordering::Relaxed))
            .fold(0u64, u64::saturating_add)
    };
    // allow(product-polling): the download's progress, drawn once a second while layers arrive; the last worker's end wakes it at once.
    loop {
        progress(done().min(total), total);
        if !matches!(
            all_ended.recv_timeout(Duration::from_secs(1)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ) {
            break;
        }
    }
    for worker in workers {
        let _ = worker.join();
    }
    if let Some(error) = failure.lock().unwrap_or_else(|p| p.into_inner()).take() {
        return Err(error);
    }
    progress(total, total);
    Ok(())
}

/// Whether every blob `plan` lists is in the cache.
fn complete(dir: &Path, plan: &Plan) -> bool {
    std::iter::once(&plan.config)
        .chain(plan.layers.iter())
        .all(|blob| blob_path(dir, &blob.digest).exists())
}

/// The plan the cache already holds, from its own state and manifest blob: what a load uses when the registry cannot
/// be reached any more (the device is offline now, the fetch was finished before).
fn cached_plan(dir: &Path) -> Option<Plan> {
    let state = read_state(dir)?;
    let bytes = std::fs::read(blob_path(dir, &state.manifest_digest)).ok()?;
    plan_from(&bytes, "", &state.manifest_digest).ok()
}

/// Remove every blob, whole or part way, that `plan` does not list: the tag moved after they were fetched, `state.json`
/// names the new manifest by now, and nothing reads them again. A layer both releases share stays. The caller holds the
/// lock.
fn drop_unlisted(dir: &Path, plan: &Plan) {
    let listed: Vec<PathBuf> = [&plan.manifest, &plan.config]
        .into_iter()
        .chain(plan.layers.iter())
        .map(|blob| blob_path(dir, &blob.digest))
        .collect();
    let Ok(entries) = std::fs::read_dir(dir.join("blobs").join("sha256")) else {
        return;
    };
    for entry in entries.flatten() {
        if !listed.contains(&fetch::whole_of(&entry.path())) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Resolve and fetch, with the lock held, keeping `state.json` current.
fn fetch_locked(
    reference: &Reference,
    dir: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Plan, String> {
    let registry = Arc::new(Registry::new(reference));
    let plan = match registry.resolve() {
        Ok(plan) => plan,
        Err(error) => match cached_plan(dir).filter(|plan| complete(dir, plan)) {
            Some(plan) => return Ok(plan),
            None => return Err(error),
        },
    };
    let mut state = State {
        reference: reference.full(),
        manifest_digest: plan.manifest.digest.clone(),
        done: 0,
        total: plan.total(),
        state: "fetching".to_string(),
    };
    write_state(dir, &state);
    drop_unlisted(dir, &plan);
    let mut last_written = Instant::now() - Duration::from_secs(10);
    fetch_all(&registry, dir, &plan, &mut |done, total| {
        progress(done, total);
        if last_written.elapsed() >= Duration::from_secs(1) {
            last_written = Instant::now();
            state.done = done;
            write_state(dir, &state);
        }
    })?;
    state.done = state.total;
    state.state = "ready".to_string();
    write_state(dir, &state);
    Ok(plan)
}

/* `ic image prefetch` */

/// Whether Docker Desktop (or a docker CLI) is installed here, engine running or not. On a device that has it, the image
/// goes into Docker by Docker's own pull (now, when its engine answers: [`pull_ahead`]), and fetching 1.8 GB into a cache
/// of our own beside it is waste.
fn docker_installed() -> bool {
    #[cfg(windows)]
    {
        use intentic_docker_host::desktop_app;
        let desktop = desktop_app::default_installs_here()
            .into_iter()
            .any(|path| std::path::Path::new(&path).exists());
        if crate::engine::choose(desktop) == crate::engine::Kind::Intentic {
            return crate::engine::status().running;
        }
        crate::docker::program_folder("").is_some() || crate::docker::cli_present()
    }
    #[cfg(not(windows))]
    {
        crate::docker::cli_present()
    }
}

/// [`sweep_stale`] over the whole cache, for the daily tidy: a computer whose setup never came is not asked for an image
/// again, and no other command looks here.
pub fn sweep(dry_run: bool) -> u64 {
    cache_root().map_or(0, |root| sweep_stale(&root, None, dry_run))
}

/// Remove a cache whose lock is held, letting go of it. What it holds goes while nobody else can start to fill it; the
/// folder follows once it is empty, since Windows removes no folder with an open file in it.
fn remove_held(lock: File, dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.file_name() == "lock" {
            continue;
        }
        let path = entry.path();
        let _ = match entry.file_type() {
            Ok(kind) if kind.is_dir() => std::fs::remove_dir_all(path),
            _ => std::fs::remove_file(path),
        };
    }
    drop(lock);
    let _ = std::fs::remove_file(dir.join("lock"));
    let _ = std::fs::remove_dir(dir);
}

/// Remove every cache of ours under `root` that nobody has written for [`STALE`] and nobody holds: a setup that stopped,
/// was moved elsewhere, or pulled instead. Best effort, and never one that is locked. Answers the bytes given back, or in a
/// dry run about to be.
fn sweep_stale(root: &Path, except: Option<&Path>, dry_run: bool) -> u64 {
    let Ok(entries) = std::fs::read_dir(root) else {
        return 0;
    };
    let mut freed = 0;
    for entry in entries.flatten() {
        let dir = entry.path();
        if Some(dir.as_path()) == except || !dir.is_dir() {
            continue;
        }
        // `INTENTIC_IMAGE_CACHE` may name a folder that holds somebody else's too: those are neither locked nor removed.
        if !dir.join("state.json").exists() && !dir.join("lock").exists() {
            continue;
        }
        let touched = std::fs::metadata(dir.join("state.json"))
            .or_else(|_| std::fs::metadata(&dir))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok());
        if touched.is_some_and(|age| age > STALE) {
            if let Ok(Some(lock)) = try_lock(&dir) {
                let bytes = crate::util::reclaim(&dir, true);
                if !dry_run {
                    remove_held(lock, &dir);
                }
                if dry_run || !dir.exists() {
                    freed = bytes.saturating_add(freed);
                }
            }
        }
    }
    freed
}

/// [`sweep_stale`] for the caches beside `dir`, the one in use.
fn sweep_around(dir: &Path) {
    if let Some(root) = dir.parent() {
        sweep_stale(root, Some(dir), false);
    }
}

/// Drop what was fetched ahead for `image` once Docker has the image by another way (a pull, or a copy it already
/// held): 1.8 GB that nothing will read again. Left alone while a prefetch holds it.
pub fn discard(image: &str) {
    let Some(dir) = Reference::parse(image).and_then(|reference| dir_for(&reference)) else {
        return;
    };
    if !dir.exists() {
        return;
    }
    if let Ok(Some(lock)) = try_lock(&dir) {
        remove_held(lock, &dir);
    }
}

pub fn prefetch(image: &str) -> crate::util::Result<()> {
    let say = say_prefetch;
    let Some(reference) = Reference::parse(image) else {
        crate::util::bail!("{image} is not an image this can fetch ahead (it needs a registry and a tag); the setup will pull it instead.");
    };
    // A copy Docker already holds is asked about rather than taken as current (2026-10-25): one an earlier install left
    // can be releases behind, and the setup ahead would start a sandbox on it. Docker's pull is the registry's answer,
    // a no-op when the copy is current, and only the new layers when the tag moved.
    if crate::docker::daemon_refusal().is_none() {
        if let Some(held) = crate::docker::image_id(image) {
            return pull_ahead(&reference, image, &say, Some(&held));
        }
    }
    let Some(dir) = dir_for(&reference) else {
        crate::util::bail!("could not find this account's home folder to keep the image in.");
    };
    sweep_around(&dir);
    // The cache is worth it only where Docker is still to come. A device whose engine answers gets the image by Docker's
    // own pull, now rather than in front of the first setup; one with Docker installed but its engine down is left to
    // pull when it is up. A fetch an earlier run started (before the restart that installed Docker) is still carried on.
    if read_state(&dir).is_none() && docker_installed() {
        if crate::docker::daemon_refusal().is_none() {
            return pull_ahead(&reference, image, &say, None);
        }
        say("skipped", 0, 0);
        return Ok(());
    }
    let Some(_lock) = try_lock(&dir).map_err(crate::util::Fail)? else {
        // Another prefetch (or a connect run finishing one) holds it: that one is doing this work already.
        say("elsewhere", 0, 0);
        return Ok(());
    };
    let started = Instant::now();
    let mut told = Instant::now() - Duration::from_secs(10);
    let mut attempt = 0;
    // allow(product-polling): retry backoff after a prefetch that stopped on the network, four tries.
    loop {
        attempt += 1;
        let result = fetch_locked(&reference, &dir, &mut |done, total| {
            if told.elapsed() >= Duration::from_secs(2) {
                told = Instant::now();
                say("fetching", done, total);
            }
        });
        match result {
            Ok(plan) => {
                say("ready", plan.total(), plan.total());
                crate::ui::note(&format!(
                    "fetched {} MB of {} in {}s",
                    plan.total() / (1024 * 1024),
                    reference.full(),
                    started.elapsed().as_secs()
                ));
                return Ok(());
            }
            Err(error) if attempt < 4 => {
                crate::ui::note(&format!("the prefetch stopped ({error}); trying again"));
                std::thread::sleep(Duration::from_secs(10 * attempt));
            }
            Err(error) => {
                say("failed", 0, 0);
                crate::util::bail!("could not fetch {} ahead: {error}", reference.full());
            }
        }
    }
}

/// A pull ahead of the first setup, as its markers count it: each layer's bytes as the registry lists them, and how far
/// through each docker's own lines say it is.
#[derive(Debug, Default)]
pub struct Pulling {
    /// Each layer's bytes, by the short id docker's lines name it by (the digest's first twelve hex digits).
    sizes: std::collections::HashMap<String, u64>,
    /// How far through each layer it is, 0..1, never going back.
    done: std::collections::HashMap<String, f32>,
    total: u64,
}

impl Pulling {
    /// From the image's plan; with none (a registry that would not say), the pull still runs and counts nothing.
    pub fn of(plan: Option<&Plan>) -> Pulling {
        let Some(plan) = plan else {
            return Pulling::default();
        };
        Pulling {
            sizes: plan
                .layers
                .iter()
                .filter_map(|layer| {
                    let hex = layer.digest.strip_prefix("sha256:")?;
                    Some((hex.get(..12)?.to_string(), layer.size))
                })
                .collect(),
            done: std::collections::HashMap::new(),
            total: plan.total(),
        }
    }

    /// One line of docker's pull. A layer it names that the plan does not list counts nothing. Pure.
    pub fn observe(&mut self, line: &str) {
        let Some(Event::Layer { id, share, .. }) = Event::layer(line) else {
            return;
        };
        let short: String = id.chars().take(12).collect();
        if !self.sizes.contains_key(&short) {
            return;
        }
        let at = self.done.entry(short).or_insert(0.0);
        *at = at.max(share);
    }

    /// Bytes in, as far as the layers' states say. Pure.
    pub fn bytes(&self) -> u64 {
        let layers: f64 = self
            .done
            .iter()
            .map(|(id, fraction)| {
                self.sizes.get(id).copied().unwrap_or(0) as f64 * f64::from(*fraction)
            })
            .sum();
        (layers as u64).min(self.total)
    }
}

/// The pull ahead being counted, for docker's output pump to feed ([`observe_pull`]); none outside `pull_ahead`.
static PULLING: Mutex<Option<(Pulling, Instant)>> = Mutex::new(None);

/// One line of any pull this process runs, counted for the prefetch's markers while [`pull_ahead`] runs one: every two
/// seconds, how many bytes are in.
pub fn observe_pull(line: &str) {
    let Ok(mut pulling) = PULLING.lock() else {
        return;
    };
    let Some((pulling, told)) = pulling.as_mut() else {
        return;
    };
    pulling.observe(line);
    if told.elapsed() >= Duration::from_secs(2) {
        *told = Instant::now();
        say_prefetch("fetching", pulling.bytes(), pulling.total);
    }
}

/// The image into Docker by Docker's own pull, ahead of the first setup, where its engine already answers: the setup's
/// own pull (connect.rs) then finds it current instead of downloading it in front of the person. Its bytes are read off docker's
/// layer lines against the registry's sizes, so the app's bar fills as the cache's would; a registry that will not say
/// leaves the pull running with nothing counted. Docker shares one pull of an image between everyone asking for it, so
/// a setup that starts meanwhile joins this one rather than starting over.
///
/// `held`: the id of the copy Docker held before, for a pull that refreshes it. Such a pull says nothing until a layer
/// moves, and ends `ready` with nothing counted when the copy was current (or the registry was out of reach and the
/// copy stays): the same answer an image already in Docker always gave, so the app shows no download that never was.
fn pull_ahead(
    reference: &Reference,
    image: &str,
    say: &dyn Fn(&str, u64, u64),
    held: Option<&str>,
) -> crate::util::Result<()> {
    let plan = Registry::new(reference).resolve().ok();
    let pulling = Pulling::of(plan.as_ref());
    let total = pulling.total;
    if held.is_none() {
        say("fetching", 0, total);
    }
    if let Ok(mut slot) = PULLING.lock() {
        *slot = Some((pulling, Instant::now()));
    }
    let log = crate::logfile::Log::create("image-prefetch")?;
    let started = Instant::now();
    let pulled = crate::docker::pull(image, &log);
    if let Ok(mut slot) = PULLING.lock() {
        *slot = None;
    }
    if pulled.is_ok() {
        discard(image);
    }
    match pulled {
        Ok(_) if refreshed_nothing(held, crate::docker::image_id(image).as_deref()) => {
            say("ready", 0, 0);
            Ok(())
        }
        Ok(_) => {
            say("ready", total, total);
            crate::ui::note(&format!(
                "pulled {image} into Docker in {}s, ahead of the first setup",
                started.elapsed().as_secs()
            ));
            Ok(())
        }
        Err(stop) => {
            say("failed", 0, 0);
            crate::util::bail!("could not pull {image} ahead: {stop}")
        }
    }
}

/// Whether a pull that refreshed the copy `held` (its id before the pull) left Docker holding that same copy, `now`:
/// nothing was fetched. A pull of an image nobody held always fetched it. Pure.
fn refreshed_nothing(held: Option<&str>, now: Option<&str>) -> bool {
    held.is_some() && held == now
}

/// `ic image load`: the cache into Docker now, with a verdict a person can read. Support's way to finish a prefetch by
/// hand, and the way a test proves the archive loads without standing a whole sandbox up.
pub fn load_now(image: &str) -> crate::util::Result<()> {
    if let Some(refusal) = crate::docker::daemon_refusal() {
        crate::util::bail!(
            "Docker's engine is not answering ({refusal}); start Docker and try again."
        );
    }
    let log = crate::logfile::Log::create("image-load")?;
    let started = Instant::now();
    match load_if_cached(image, &log) {
        Cached::Loaded => {
            crate::ui::note(&format!(
                "{image} is in Docker now, loaded from the prefetched cache in {}s.",
                started.elapsed().as_secs()
            ));
            Ok(())
        }
        Cached::Nothing => {
            crate::util::bail!("nothing was prefetched for {image}; run `ic image prefetch` first.")
        }
        Cached::Failed(why) => {
            crate::util::bail!("the prefetched {image} could not be loaded: {why}")
        }
    }
}

/* `ic sandbox connect`, AT THE PULL */

/// What the cache did for a connect run's pull.
pub enum Cached {
    /// The image is in Docker now, from the cache.
    Loaded,
    /// Nothing was fetched ahead for this image: pull as always.
    Nothing,
    /// Something was, and it did not work out: pull, saying why.
    Failed(String),
}

/// If a prefetch ran for `image`, finish it (waiting for one still running) and load the result into Docker.
pub fn load_if_cached(image: &str, log: &crate::logfile::Log) -> Cached {
    let Some(reference) = Reference::parse(image) else {
        return Cached::Nothing;
    };
    let Some(dir) = dir_for(&reference) else {
        return Cached::Nothing;
    };
    sweep_around(&dir);
    if read_state(&dir).is_none() {
        return Cached::Nothing;
    }
    crate::util::step(
        SetupPhase::PullingImage,
        &format!("using the sandbox image downloaded ahead of time ({image})..."),
    );
    match finish_and_load(&reference, &dir, image, log) {
        Ok(lock) => {
            // The image is Docker's now; its 1.8 GB here would only be a second copy.
            remove_held(lock, &dir);
            Cached::Loaded
        }
        Err(error) => Cached::Failed(error),
    }
}

fn mb(bytes: u64) -> u64 {
    bytes / (1024 * 1024)
}

/// Answers the cache's lock, still held.
fn finish_and_load(
    reference: &Reference,
    dir: &Path,
    image: &str,
    log: &crate::logfile::Log,
) -> Result<File, String> {
    // A prefetch still running holds the lock: watch it rather than race it, and stop trusting it if it stalls. Its end
    // (the lock let go) lets this one through at once; the look every two seconds draws its progress and judges a stall.
    let file = lock_file(dir)?;
    let lock = match file.try_lock() {
        Ok(()) => file,
        Err(std::fs::TryLockError::Error(error)) => {
            return Err(format!("could not lock the cache: {error}"))
        }
        Err(std::fs::TryLockError::WouldBlock) => {
            let mut watched = (0u64, Instant::now());
            let mut look = || {
                let state = read_state(dir).unwrap_or_default();
                if state.done > watched.0 {
                    watched = (state.done, Instant::now());
                } else if watched.1.elapsed() > STALL {
                    return false;
                }
                if state.total > 0 {
                    crate::ui::bytes(
                        state.done,
                        state.total,
                        &format!(
                            "downloading the sandbox image: {} of {} MB",
                            mb(state.done),
                            mb(state.total)
                        ),
                    );
                }
                true
            };
            look();
            match crate::util::lock_waiting(&file, Duration::from_secs(2), &mut look)
                .map_err(|error| format!("could not lock the cache: {error}"))?
            {
                Some(held) => held,
                None => {
                    return Err(
                        "the image download running in the background stopped making progress"
                            .to_string(),
                    )
                }
            }
        }
    };
    let started = Instant::now();
    let mut told = Instant::now() - Duration::from_secs(10);
    let plan = fetch_locked(reference, dir, &mut |done, total| {
        if told.elapsed() >= Duration::from_secs(2) {
            told = Instant::now();
            let rate = done as f64 / started.elapsed().as_secs_f64().max(1.0);
            crate::ui::bytes(
                done,
                total,
                &format!(
                    "downloading the sandbox image: {} of {} MB ({:.1} MB/s)",
                    mb(done),
                    mb(total),
                    rate / (1024.0 * 1024.0)
                ),
            );
        }
    })?;
    crate::ui::progress("loading the downloaded image into Docker…");
    load(dir, &plan, reference, image, log)?;
    Ok(lock)
}

/* INTO DOCKER — an archive both of Docker's image stores read, streamed rather than written out a second time. */

/// The archive's three small documents: `oci-layout`, `index.json` (what the containerd image store reads, naming the
/// image by annotation) and `manifest.json` (what the classic store reads, naming it by RepoTags).
pub fn archive_documents(plan: &Plan, reference: &Reference) -> Vec<(String, Vec<u8>)> {
    let index = serde_json::json!({
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [{
            "mediaType": plan.manifest.media_type,
            "digest": plan.manifest.digest,
            "size": plan.manifest.size,
            "annotations": {
                "io.containerd.image.name": reference.full(),
                "org.opencontainers.image.ref.name": reference.tag,
            },
        }],
    });
    let legacy = serde_json::json!([{
        "Config": blob_name(&plan.config.digest),
        "RepoTags": [reference.full()],
        "Layers": plan.layers.iter().map(|layer| blob_name(&layer.digest)).collect::<Vec<_>>(),
    }]);
    vec![
        (
            "oci-layout".to_string(),
            br#"{"imageLayoutVersion":"1.0.0"}"#.to_vec(),
        ),
        ("index.json".to_string(), index.to_string().into_bytes()),
        ("manifest.json".to_string(), legacy.to_string().into_bytes()),
    ]
}

/// One ustar header. Names here are at most `blobs/sha256/<64 hex>`, well inside ustar's 100 bytes, and sizes inside
/// its 8 GiB; anything else is refused rather than written wrong.
pub fn tar_header(name: &str, size: u64, directory: bool) -> Result<[u8; 512], String> {
    if name.len() > 100 {
        return Err(format!("{name} is too long for the archive"));
    }
    if size >= 8 * 1024 * 1024 * 1024 {
        return Err(format!("{name} is too large for the archive"));
    }
    let mut header = [0u8; 512];
    let mut put = |at: usize, bytes: &[u8]| header[at..at + bytes.len()].copy_from_slice(bytes);
    put(0, name.as_bytes());
    put(
        100,
        if directory {
            b"0000755\0"
        } else {
            b"0000644\0"
        },
    );
    put(108, b"0000000\0");
    put(116, b"0000000\0");
    put(124, format!("{size:011o}\0").as_bytes());
    put(136, b"00000000000\0");
    put(148, b"        ");
    put(156, if directory { b"5" } else { b"0" });
    put(257, b"ustar\0");
    put(263, b"00");
    let sum: u32 = header.iter().map(|byte| *byte as u32).sum();
    header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    Ok(header)
}

fn write_entry(
    out: &mut dyn Write,
    name: &str,
    size: u64,
    body: &mut dyn Read,
) -> Result<(), String> {
    let io = |error: std::io::Error| format!("could not hand the image to Docker: {error}");
    out.write_all(&tar_header(name, size, false)?).map_err(io)?;
    let copied = std::io::copy(body, out).map_err(io)?;
    if copied != size {
        return Err(format!("{name} changed size while it was being loaded"));
    }
    let pad = (512 - (size % 512) as usize) % 512;
    out.write_all(&vec![0u8; pad]).map_err(io)
}

/// The whole archive, into `out`.
pub fn write_archive(
    out: &mut dyn Write,
    dir: &Path,
    plan: &Plan,
    reference: &Reference,
) -> Result<(), String> {
    let io = |error: std::io::Error| format!("could not hand the image to Docker: {error}");
    for (name, bytes) in archive_documents(plan, reference) {
        write_entry(out, &name, bytes.len() as u64, &mut bytes.as_slice())?;
    }
    for directory in ["blobs/", "blobs/sha256/"] {
        out.write_all(&tar_header(directory, 0, true)?)
            .map_err(io)?;
    }
    write_entry(
        out,
        &blob_name(&plan.manifest.digest),
        plan.manifest_bytes.len() as u64,
        &mut plan.manifest_bytes.as_slice(),
    )?;
    for blob in std::iter::once(&plan.config).chain(plan.layers.iter()) {
        let path = blob_path(dir, &blob.digest);
        let mut file = File::open(&path)
            .map_err(|error| format!("could not read {}: {error}", path.display()))?;
        write_entry(out, &blob_name(&blob.digest), blob.size, &mut file)?;
    }
    out.write_all(&[0u8; 1024]).map_err(io)
}

/// Everything a child says on one stream, read on a thread of its own.
fn heard(stream: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut said = Vec::new();
        if let Some(mut stream) = stream {
            let _ = stream.read_to_end(&mut said);
        }
        said
    })
}

/// `docker load`, fed the archive, then the tag made certain: a store that loaded the image without the name it was
/// given (`Loaded image ID: sha256:...`) gets it from `docker tag`.
fn load(
    dir: &Path,
    plan: &Plan,
    reference: &Reference,
    image: &str,
    log: &crate::logfile::Log,
) -> Result<(), String> {
    use std::process::Stdio;
    log.section(&format!(
        "docker load ({} from the prefetched cache)",
        reference.full()
    ));
    let mut child = crate::docker::command(&["load"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not run docker load: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("docker load took no input")?;
    // What it says is read while it is fed: a docker that waits for its words to be read takes no more bytes.
    let (hears_out, hears_err) = (heard(child.stdout.take()), heard(child.stderr.take()));
    let written = {
        let mut buffered = std::io::BufWriter::with_capacity(1024 * 1024, &mut stdin);
        write_archive(&mut buffered, dir, plan, reference).and_then(|()| {
            buffered
                .flush()
                .map_err(|error| format!("could not hand the image to Docker: {error}"))
        })
    };
    drop(stdin);
    let status = child
        .wait()
        .map_err(|error| format!("docker load did not finish: {error}"))?;
    let [out, err] = [hears_out, hears_err].map(|heard| heard.join().unwrap_or_default());
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&out),
        String::from_utf8_lossy(&err)
    );
    log.write(said.as_bytes());
    // A Docker that went away (before the load, or during it, which breaks the pipe first) is answered with its own words
    // alone: they say which engine it was, and connect's `docker::engine_gone` quotes them as docker's, where a broken
    // pipe says neither.
    if !status.success() && intentic_docker_host::refusal::unreachable(&said) {
        return Err(said.trim().to_string());
    }
    written?;
    if !status.success() {
        return Err(format!(
            "docker load refused the downloaded image: {}",
            said.trim()
        ));
    }
    if !crate::docker::image_exists(image) {
        let id = said
            .lines()
            .find_map(|line| line.trim().strip_prefix("Loaded image ID: "))
            .map(str::trim)
            .ok_or_else(|| format!("docker load did not say what it loaded: {}", said.trim()))?;
        let tagged = crate::docker::command(&["tag", id, image])
            .output()
            .map_err(|error| format!("could not run docker tag: {error}"))?;
        if !tagged.status.success() || !crate::docker::image_exists(image) {
            return Err(format!(
                "docker loaded the image but would not name it {image}: {}",
                String::from_utf8_lossy(&tagged.stderr).trim()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reference_is_taken_apart_only_when_it_names_a_registry_and_a_tag() {
        assert_eq!(
            Reference::parse("ghcr.io/intentic/sandbox:stable"),
            Some(Reference {
                registry: "ghcr.io".into(),
                repository: "intentic/sandbox".into(),
                tag: "stable".into()
            })
        );
        assert_eq!(
            Reference::parse("localhost:5000/sandbox").map(|r| (r.registry, r.tag)),
            Some(("localhost:5000".into(), "latest".into()))
        );
        // Docker Hub and local builds, and a pinned digest: docker pull's, as before.
        assert_eq!(Reference::parse("intentic-sandbox:dev"), None);
        assert_eq!(Reference::parse("library/ubuntu:24.04"), None);
        assert_eq!(
            Reference::parse("ghcr.io/intentic/sandbox@sha256:abc"),
            None
        );
        assert_eq!(
            Reference::parse("ghcr.io/intentic/sandbox:stable")
                .unwrap()
                .slug(),
            "ghcr.io_intentic_sandbox_stable"
        );
    }

    #[test]
    fn a_registry_challenge_is_read_for_its_realm_service_and_scope() {
        let pairs = bearer_challenge(
            r#"Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:intentic/sandbox:pull""#,
        )
        .unwrap();
        assert_eq!(
            pairs,
            vec![
                ("realm".to_string(), "https://ghcr.io/token".to_string()),
                ("service".to_string(), "ghcr.io".to_string()),
                (
                    "scope".to_string(),
                    "repository:intentic/sandbox:pull".to_string()
                ),
            ]
        );
        assert_eq!(bearer_challenge("Basic realm=\"x\""), None);
        assert_eq!(
            bearer_challenge("Bearer realm=https://r/t, service=s").unwrap()[1],
            ("service".to_string(), "s".to_string())
        );
    }

    fn digest(of: char) -> String {
        format!("sha256:{}", of.to_string().repeat(64))
    }

    /// The bytes of a manifest of one config and these layers, and its digest.
    fn manifest(config: &str, layers: &[(String, u64)]) -> (Vec<u8>, String) {
        let one = |digest: &str, size: u64| serde_json::json!({"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": digest, "size": size});
        let bytes = serde_json::json!({
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "config": one(config, 3),
            "layers": layers.iter().map(|(digest, size)| one(digest, *size)).collect::<Vec<_>>(),
        })
        .to_string()
        .into_bytes();
        let digest = format!("sha256:{}", sha256_hex(&bytes));
        (bytes, digest)
    }

    fn plan() -> Plan {
        let (bytes, itself) = manifest(&digest('c'), &[(digest('a'), 5), (digest('b'), 700)]);
        plan_from(
            &bytes,
            "application/vnd.oci.image.manifest.v1+json",
            &itself,
        )
        .unwrap()
    }

    #[test]
    fn a_digest_that_is_a_path_is_refused_before_it_names_a_file() {
        for bad in [
            "sha256:../../../../x".to_string(),
            "sha256:aaaa".to_string(),
            format!("sha256:{}", "A".repeat(64)),
            "a".repeat(64),
        ] {
            assert_eq!(digits_of(&bad), None, "{bad}");
            for (config, layer) in [(bad.clone(), digest('a')), (digest('c'), bad.clone())] {
                let (bytes, itself) = manifest(&config, &[(layer, 5)]);
                let why = plan_from(&bytes, "", &itself).unwrap_err();
                assert!(why.contains("no sha256 digest"), "{why}");
            }
        }
        let served = Served::default();
        let reference = registry(&served);
        served.lock().unwrap().insert(
            "manifests/stable".to_string(),
            serde_json::json!({"manifests": [{
                "digest": "sha256:../../../x",
                "platform": {"os": "linux", "architecture": platform_arch()},
            }]})
            .to_string()
            .into_bytes(),
        );
        let why = Registry::new(&reference).resolve().unwrap_err();
        assert!(why.contains("which is no digest"), "{why}");
    }

    #[test]
    fn sizes_no_registry_means_do_not_overflow() {
        let (bytes, itself) = manifest(&digest('c'), &[(digest('a'), u64::MAX)]);
        assert_eq!(plan_from(&bytes, "", &itself).unwrap().total(), u64::MAX);
    }

    #[test]
    fn only_this_computers_registry_is_asked_without_encryption() {
        let url = |image| Registry::new(&Reference::parse(image).unwrap()).url("blobs", "x");
        assert!(url("localhost:5000/a/b:c").starts_with("http://"));
        assert!(url("localhost/a/b:c").starts_with("http://"));
        assert!(url("localhost.example.com/a/b:c").starts_with("https://"));
    }

    #[test]
    fn a_blob_of_the_wrong_length_is_fetched_again() {
        let served = Served::default();
        let reference = registry(&served);
        let dir = tempfile::tempdir().unwrap();
        release(&served, b"{}", &[b"a whole layer"]);
        let plan = fetch_locked(&reference, dir.path(), &mut |_, _| {}).unwrap();
        let layer = blob_path(dir.path(), &plan.layers[0].digest);
        std::fs::write(&layer, "a whole").unwrap();
        fetch_locked(&reference, dir.path(), &mut |_, _| {}).unwrap();
        assert_eq!(std::fs::read(&layer).unwrap(), b"a whole layer");
    }

    /// Before, docker waited for its words to be read and ic for its archive to be taken.
    #[test]
    #[cfg(unix)]
    fn a_docker_that_says_a_lot_first_still_gets_the_whole_archive() {
        use crate::world::{Reply, World};
        let world = World::new();
        let served = Served::default();
        let reference = registry(&served);
        let dir = tempfile::tempdir().unwrap();
        release(&served, b"{}", &[&vec![7u8; 400_000]]);
        let plan = fetch_locked(&reference, dir.path(), &mut |_, _| {}).unwrap();
        world.docker.said("image inspect", "sha256:loaded");
        world.docker.on(
            "load",
            Reply::Runs(
                "(sleep 20; kill $$) </dev/null >/dev/null 2>&1 & head -c 300000 /dev/zero </dev/null | tr '\\0' x; cat > \"$root/archive\"; kill $!; echo loaded".into(),
            ),
        );
        load(dir.path(), &plan, &reference, "x", &crate::world::log()).expect("loaded");
        let archive = std::fs::metadata(world.docker.root().join("archive")).unwrap();
        assert!(archive.len() > 400_000);
    }

    #[test]
    fn a_cache_goes_while_it_is_held_and_a_folder_of_somebody_elses_stays() {
        let root = tempfile::tempdir().unwrap();
        let theirs = root.path().join("photos");
        let ours = root.path().join("ghcr.io_intentic_sandbox_beta");
        for dir in [&theirs, &ours] {
            std::fs::create_dir_all(dir.join("blobs")).unwrap();
        }
        std::fs::write(theirs.join("one.jpg"), "x").unwrap();
        std::fs::write(ours.join("state.json"), "{}").unwrap();
        let long_ago = std::time::SystemTime::now() - STALE - Duration::from_secs(60);
        for old in [&theirs, &ours.join("state.json")] {
            File::open(old).unwrap().set_modified(long_ago).unwrap();
        }
        sweep_stale(root.path(), None, false);
        assert!(theirs.join("one.jpg").exists() && !theirs.join("lock").exists());
        assert!(!ours.exists());
    }

    /* A pull ahead of the first setup counts its bytes off docker's own lines, against the sizes the registry lists. */
    #[test]
    fn a_pull_ahead_counts_each_layer_by_its_state_and_its_size() {
        // Docker names a layer by the first twelve digits of its digest.
        let plan = plan();
        let mut pulling = Pulling::of(Some(&plan));
        assert_eq!(pulling.total, 708);
        assert_eq!(pulling.bytes(), 0);
        pulling.observe("aaaaaaaaaaaa: Pull complete");
        pulling.observe("bbbbbbbbbbbb: Downloading [==>    ] 70MB/700MB");
        assert_eq!(pulling.bytes(), 5 + 105);
        // Never backwards: a later line about an earlier state of the same layer counts nothing.
        pulling.observe("aaaaaaaaaaaa: Waiting");
        assert_eq!(pulling.bytes(), 110);
        // A layer the plan does not list, and lines that are not a layer's, count nothing.
        pulling.observe("cccccccccccc: Pull complete");
        pulling.observe("stable: Pulling from intentic/sandbox");
        pulling.observe("Digest: sha256:1234");
        assert_eq!(pulling.bytes(), 110);
        pulling.observe("bbbbbbbbbbbb: Pull complete");
        assert_eq!(pulling.bytes(), 705);
        // No plan (a registry that would not say): the pull runs and counts nothing.
        let mut blind = Pulling::of(None);
        blind.observe("aaaaaaaaaaaa: Pull complete");
        assert_eq!((blind.bytes(), blind.total), (0, 0));
    }

    /* A copy Docker held is refreshed, and says it fetched nothing only when Docker still holds that same copy. */
    #[test]
    fn a_refresh_fetched_something_only_when_the_copy_changed() {
        // Current already, or the registry out of reach and the copy kept: nothing to show.
        assert!(refreshed_nothing(Some("sha256:old"), Some("sha256:old")));
        // The tag had moved: the new release came down.
        assert!(!refreshed_nothing(Some("sha256:old"), Some("sha256:new")));
        // Nothing was held: the pull fetched the whole image.
        assert!(!refreshed_nothing(None, Some("sha256:new")));
        assert!(!refreshed_nothing(None, None));
    }

    #[test]
    fn a_manifest_is_believed_only_when_it_matches_its_digest() {
        let plan = plan();
        assert_eq!(plan.layers.len(), 2);
        assert_eq!(plan.total(), 708);
        assert!(plan_from(&plan.manifest_bytes, "", "sha256:0000").is_err());
    }

    /* Both of Docker's stores have to find the image, and find it under its name. */
    #[test]
    fn the_archive_names_the_image_for_both_of_dockers_stores() {
        let reference = Reference::parse("ghcr.io/intentic/sandbox:stable").unwrap();
        let documents = archive_documents(&plan(), &reference);
        let get = |name: &str| -> serde_json::Value {
            serde_json::from_slice(&documents.iter().find(|(n, _)| n == name).unwrap().1).unwrap()
        };
        let index = get("index.json");
        assert_eq!(
            index["manifests"][0]["annotations"]["io.containerd.image.name"],
            "ghcr.io/intentic/sandbox:stable"
        );
        assert_eq!(
            index["manifests"][0]["digest"],
            plan().manifest.digest.as_str()
        );
        let legacy = get("manifest.json");
        assert_eq!(legacy[0]["RepoTags"][0], "ghcr.io/intentic/sandbox:stable");
        assert_eq!(legacy[0]["Config"], blob_name(&digest('c')));
        assert_eq!(legacy[0]["Layers"][1], blob_name(&digest('b')));
        assert_eq!(get("oci-layout")["imageLayoutVersion"], "1.0.0");
    }

    /* The archive is hand-written, so it is read back by a real tar to prove it is one. */
    #[test]
    fn the_archive_is_a_tar_that_tar_itself_reads() {
        let dir = tempfile::tempdir().unwrap();
        let plan = plan();
        std::fs::create_dir_all(dir.path().join("blobs/sha256")).unwrap();
        for (of, size) in [('c', 3usize), ('a', 5), ('b', 700)] {
            std::fs::write(blob_path(dir.path(), &digest(of)), vec![b'x'; size]).unwrap();
        }
        let reference = Reference::parse("ghcr.io/intentic/sandbox:stable").unwrap();
        let mut archive = Vec::new();
        write_archive(&mut archive, dir.path(), &plan, &reference).unwrap();
        assert_eq!(archive.len() % 512, 0);
        let out = tempfile::tempdir().unwrap();
        let tar_file = out.path().join("image.tar");
        std::fs::write(&tar_file, &archive).unwrap();
        let listed = std::process::Command::new("tar")
            .arg("-tvf")
            .arg(&tar_file)
            .output()
            .unwrap();
        assert!(
            listed.status.success(),
            "{}",
            String::from_utf8_lossy(&listed.stderr)
        );
        let text = String::from_utf8_lossy(&listed.stdout);
        for name in [
            "oci-layout",
            "index.json",
            "manifest.json",
            "blobs/sha256/bbbbbbbbbbbb",
        ] {
            assert!(text.contains(name), "{name} missing from:\n{text}");
        }
        let extracted = std::process::Command::new("tar")
            .arg("-xf")
            .arg(&tar_file)
            .arg("-C")
            .arg(out.path())
            .output()
            .unwrap();
        assert!(extracted.status.success());
        assert_eq!(
            std::fs::read(blob_path(out.path(), &digest('b'))).unwrap(),
            vec![b'x'; 700]
        );
        assert_eq!(
            std::fs::read(
                out.path()
                    .join("blobs/sha256")
                    .join(plan.manifest.digest.trim_start_matches("sha256:"))
            )
            .unwrap(),
            plan.manifest_bytes
        );
    }

    #[test]
    fn the_header_refuses_what_ustar_cannot_hold() {
        assert!(tar_header(&"x".repeat(101), 1, false).is_err());
        assert!(tar_header("big", 8 * 1024 * 1024 * 1024, false).is_err());
        let header = tar_header("index.json", 1234, false).unwrap();
        assert_eq!(&header[124..136], b"00000002322\0");
        assert_eq!(&header[257..263], b"ustar\0");
    }

    /// What a registry answers at each `manifests/…` and `blobs/…`.
    type Served = Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>>;

    /// A registry of one repository on this computer, and its `stable`: 404 for whatever `served` does not hold.
    fn registry(served: &Served) -> Reference {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = served.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && matches!(stream.read(&mut byte), Ok(1)) {
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).into_owned();
                let path = head.split_whitespace().nth(1).unwrap_or_default();
                let body = path
                    .strip_prefix("/v2/intentic/sandbox/")
                    .and_then(|name| served.lock().unwrap().get(name).cloned());
                let status = if body.is_some() {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let body = body.unwrap_or_default();
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/vnd.oci.image.manifest.v1+json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .as_bytes(),
                );
                let _ = stream.write_all(&body);
            }
        });
        Reference::parse(&format!("localhost:{port}/intentic/sandbox:stable")).unwrap()
    }

    /// `stable` moved onto a release of these layers, its blobs served beside those of the ones before.
    fn release(served: &Served, config: &[u8], layers: &[&[u8]]) -> String {
        let mut served = served.lock().unwrap();
        let mut blob = |bytes: &[u8]| {
            let digest = format!("sha256:{}", sha256_hex(bytes));
            served.insert(format!("blobs/{digest}"), bytes.to_vec());
            serde_json::json!({ "mediaType": "x", "digest": digest, "size": bytes.len() })
        };
        let manifest = serde_json::json!({
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "config": blob(config),
            "layers": layers.iter().map(|layer| blob(layer)).collect::<Vec<_>>(),
        })
        .to_string()
        .into_bytes();
        let digest = format!("sha256:{}", sha256_hex(&manifest));
        served.insert(format!("manifests/{digest}"), manifest.clone());
        served.insert("manifests/stable".to_string(), manifest);
        digest
    }

    /// A computer whose setup waits for weeks is asked for the image again at each new release: what the cache holds
    /// stays one release, not one per fetch.
    #[test]
    fn a_tag_that_moved_leaves_nothing_of_the_release_before_in_the_cache() {
        let served = Served::default();
        let reference = registry(&served);
        let dir = tempfile::tempdir().unwrap();
        let blobs = dir.path().join("blobs/sha256");
        let bytes = || -> u64 { crate::engine::leave::folder_bytes(&blobs).unwrap() };
        let system = vec![1u8; 50_000];
        let mut sizes = Vec::new();
        for week in 0..5u8 {
            let daemon = vec![10 + week; 200_000];
            release(&served, &[b'{', week], &[&system, &daemon]);
            let plan = fetch_locked(&reference, dir.path(), &mut |_, _| {}).unwrap();
            assert!(complete(dir.path(), &plan));
            sizes.push(bytes());
            // A fetch of this release cut short, as the next one finds it.
            let cut = blob_path(dir.path(), &plan.layers[1].digest);
            std::fs::rename(&cut, fetch::part_of(&cut)).unwrap();
            std::fs::write(
                blobs.join(format!("{}.part.validator", "e".repeat(64))),
                "x",
            )
            .unwrap();
        }
        assert!(sizes.iter().all(|size| *size < 251_000), "{sizes:?}");
        assert!(blob_path(dir.path(), &format!("sha256:{}", sha256_hex(&system))).exists());
    }

    /// Docker names an image by its manifest in one store and by its config in the other; both prove a release, and
    /// neither a 404 nor bytes of another digest does.
    #[test]
    fn a_release_is_known_by_its_manifest_or_its_config_whatever_the_tag_names_now() {
        let served = Served::default();
        let reference = registry(&served);
        let before = release(&served, b"{\"before\":1}", &[b"layer"]);
        let config = format!("sha256:{}", sha256_hex(b"{\"before\":1}"));
        release(&served, b"{\"now\":1}", &[b"layer"]);
        let registry = Registry::new(&reference);
        assert_eq!(registry.serves(&before), Ok(true));
        assert_eq!(registry.serves(&config), Ok(true));
        let own = format!("sha256:{}", "d".repeat(64));
        assert_eq!(registry.serves(&own), Ok(false));
        served
            .lock()
            .unwrap()
            .insert(format!("blobs/{own}"), b"something else".to_vec());
        assert_eq!(registry.serves(&own), Ok(false));
        let nobody =
            Registry::new(&Reference::parse("localhost:1/intentic/sandbox:stable").unwrap());
        assert!(nobody.serves(&before).is_err(), "no answer is no proof");
    }

    /// What was fetched ahead goes once Docker has the image another way, and abandoned caches go after two weeks;
    /// one a fetcher holds is never pulled from under it.
    #[test]
    fn a_cache_nobody_will_read_is_removed_and_a_held_one_is_not() {
        let root = tempfile::tempdir().unwrap();
        let fresh = root.path().join("ghcr.io_intentic_sandbox_stable");
        let old = root.path().join("ghcr.io_intentic_sandbox_beta");
        let held = root.path().join("ghcr.io_intentic_sandbox_edge");
        for dir in [&fresh, &old, &held] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("state.json"), "{}").unwrap();
        }
        let long_ago = std::time::SystemTime::now() - STALE - Duration::from_secs(60);
        for dir in [&old, &held] {
            std::fs::File::options()
                .write(true)
                .open(dir.join("state.json"))
                .unwrap()
                .set_modified(long_ago)
                .unwrap();
        }
        let holding = try_lock(&held).unwrap().expect("lock");
        assert!(
            sweep_stale(root.path(), Some(&fresh), true) > 0 && old.exists(),
            "a dry run only counts"
        );
        sweep_around(&fresh);
        // Another test's fork can inherit the dry run's lock until it execs. The next sweep, not a weaker assertion,
        // proves the abandoned cache goes once that short-lived extra descriptor is gone.
        let deadline = Instant::now() + Duration::from_secs(10);
        while old.exists() {
            assert!(Instant::now() < deadline, "an abandoned one is");
            std::thread::sleep(Duration::from_millis(20));
            sweep_around(&fresh);
        }
        assert!(fresh.exists(), "the cache in use is not swept");
        assert!(!old.exists(), "an abandoned one is");
        assert!(held.exists(), "one a fetcher holds is not, however old");
        drop(holding);
    }

    #[test]
    fn a_second_fetcher_finds_the_cache_taken() {
        let dir = tempfile::tempdir().unwrap();
        let first = try_lock(dir.path()).unwrap();
        assert!(first.is_some());
        // File locks are per open file description, so a second open in the same process stands in for a second process.
        assert!(try_lock(dir.path()).unwrap().is_none());
        drop(first);
        // A child another test forks while `first` is open carries a copy of its descriptor, and with it the lock, until
        // it execs: on a loaded runner that window is long enough to see. So the release is waited on, not looked at once.
        let deadline = Instant::now() + Duration::from_secs(10);
        while try_lock(dir.path()).unwrap().is_none() {
            assert!(
                Instant::now() < deadline,
                "the lock is released when its file is dropped"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
