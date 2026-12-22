use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::process::Stdio;

use intentic_ic_client::UpdateStage;
use serde_json::json;

use crate::docker;
use crate::logfile::{intentic_home, Log};
use crate::sandbox::layered;
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::recreate::{self, APPROVED_FILE};
use crate::sandbox::{container_of, now_ms};
use crate::ui;
use crate::util::{bail, sha256_hex, Fail, Result};

pub mod applied;
pub mod commit;
pub mod decide;
#[cfg(test)]
mod e2e;
pub mod export;
pub mod spool;
pub mod tarstream;
pub mod update;
pub mod update_decide;
pub mod whiteout;

use commit::{LayerPlan, STAGE_PREFIX};
use decide::{Image, Verdict};
use whiteout::{Protected, Translated};

/* `ic sandbox apply <slug> <hash>`: THE APPROVED ENVIRONMENT, PUT INTO THE RUNNING SANDBOX WITHOUT RESTARTING IT.

Rebuild builds the approved overlay and recreates the container from it, which ends every process the sandbox runs: its
agents' turns, its terminals, its desktop and browser. This builds the same image (same hash check, same tag, same
build cache, so a later recreate takes it as it is), laid out as the build the sandbox runs was (layered.rs
`running_layout`: FROM the whole base, or on its tools stage with the same steps below the replay), and then, when the
new build only adds layers on top of the one the
sandbox runs (decide.rs), puts those layers' files into the running container and nothing else, as systemd-sysext puts
an extension's files over a running system:

1. the new layers are read out of `docker save` (export.rs) and their deletions taken out on this side (whiteout.rs);
2. each is unpacked inside the container into a staging directory of its own, which changes nothing the sandbox uses,
   so a full disk or a broken layer stops here with the sandbox as it was;
3. one short script then carries out each layer's deletions and links its staged files into place (commit.rs), and
   writes, last, the marker that tells the daemon which overlay it now runs and which `ENV` values new processes get.

Nothing under a mount is touched (`/work`, `/history`, the files Docker binds in, `/proc`, `/sys`, `/dev`). What a change
cannot do in a running container is refused with the reason, and Rebuild stays the way: a step edited or removed in the
middle, a new base image, a runtime flag (`--privileged`, `--gpus`), a different start command, user or working
directory. Processes already running keep what they had open; a program started afterwards sees the new files, and the
daemon hands the new `ENV` values to what it starts from then on. */

pub(super) fn env_entries(container: &str) -> Result<Vec<String>> {
    let env = docker::container_env_nul(container)?;
    Ok(String::from_utf8_lossy(&env)
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect())
}

pub(super) fn inspect_image(reference: &str) -> Option<Image> {
    let json = docker::try_capture(&["image", "inspect", reference])?;
    let value: serde_json::Value = serde_json::from_str(json.trim()).ok()?;
    Image::from_inspect(value.as_array()?.first()?)
}

/// `docker exec` as root, for every step that writes outside what the sandbox's own user owns.
pub(super) fn exec_args<'a>(
    container: &'a str,
    interactive: bool,
    command: &[&'a str],
) -> Vec<&'a str> {
    let mut args = vec!["exec"];
    if interactive {
        args.push("-i");
    }
    args.extend_from_slice(&["-u", "0", container]);
    args.extend_from_slice(command);
    args
}

fn refuse(slug: &str, hash: &str, why: &str) -> Fail {
    Fail(ui::explain(
        "Nothing changed: this change cannot go into the running sandbox.",
        Some(&format!("{why}.")),
        Some(&format!(
            "rebuild it instead, which restarts the sandbox: ic sandbox rebuild {slug} {hash}"
        )),
    ))
}

/// The tools the switch-over runs inside the container: GNU tar and cp (for `--xattrs` and `--remove-destination`) and
/// find. Asked before anything is staged; the reason names what is missing.
pub(super) fn check_tools(container: &str) -> std::result::Result<(), String> {
    let probe = "tar --version 2>/dev/null | head -n 1; cp --version 2>/dev/null | head -n 1; command -v find >/dev/null && echo find";
    let said = docker::try_capture(&exec_args(container, false, &["sh", "-c", probe]))
        .ok_or("the sandbox did not answer a command run in it")?;
    let mut missing = Vec::new();
    if !said.lines().any(|line| line.contains("GNU tar")) {
        missing.push("GNU tar");
    }
    if !said.lines().any(|line| line.contains("GNU coreutils")) {
        missing.push("GNU cp");
    }
    if !said.lines().any(|line| line.trim() == "find") {
        missing.push("find");
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "the sandbox image lacks {} to put files in place with",
            missing.join(" and ")
        ))
    }
}

/// Unpacks one layer blob into `staged` inside the container: decompressed there (gzip or zstd, by its first bytes),
/// its whiteouts and mounted paths taken out here, the rest unpacked by GNU tar as root, owners and extended attributes
/// kept.
fn stage_layer(
    container: &str,
    blob: &Path,
    staged: &str,
    protected: &Protected,
    log: &Log,
) -> Result<Translated> {
    let mut head = [0u8; 4];
    let read = File::open(blob)?.read(&mut head)?;
    let tool = export::compression(&head[..read]);
    let extract_args = exec_args(
        container,
        true,
        &[
            "tar",
            "-x",
            "-f",
            "-",
            "-C",
            staged,
            "--numeric-owner",
            "--same-owner",
            "-p",
            "--xattrs",
            "--xattrs-include=*",
        ],
    );
    let mut extract = docker::command(&extract_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| Fail(format!("could not run docker exec: {err}")))?;
    let extract_err = export::drain(extract.stderr.take());
    let sink =
        std::io::BufWriter::with_capacity(1 << 20, extract.stdin.take().expect("piped stdin"));
    let mut decompress = None;
    let translated = match tool {
        None => whiteout::translate(
            BufReader::with_capacity(1 << 20, File::open(blob)?),
            sink,
            protected,
        ),
        Some(tool) => {
            let args = exec_args(container, true, &[tool, "-dc"]);
            let mut child = docker::command(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|err| Fail(format!("could not run docker exec: {err}")))?;
            let errors = export::drain(child.stderr.take());
            let mut feed = child.stdin.take().expect("piped stdin");
            let path = blob.to_path_buf();
            let feeder = std::thread::spawn(move || -> std::io::Result<()> {
                std::io::copy(&mut File::open(path)?, &mut feed)?;
                feed.flush()
            });
            let stdout = child.stdout.take().expect("piped stdout");
            let translated =
                whiteout::translate(BufReader::with_capacity(1 << 20, stdout), sink, protected);
            decompress = Some((tool, child, errors, feeder));
            translated
        }
    };
    // The sink is dropped by now (translate took it), so tar sees the end of its input.
    let tar_status = extract.wait()?;
    let tar_said = extract_err.join().unwrap_or_default();
    let mut problems: Vec<String> = Vec::new();
    if let Some((tool, mut child, errors, feeder)) = decompress {
        let fed = feeder
            .join()
            .unwrap_or_else(|_| Err(std::io::Error::other("the feeding thread panicked")));
        let status = child.wait()?;
        let said = errors.join().unwrap_or_default();
        if !status.success() {
            problems.push(format!(
                "{tool} -dc inside the sandbox failed: {}",
                said.trim()
            ));
        } else if let Err(err) = fed {
            problems.push(format!("the layer could not be handed to {tool}: {err}"));
        }
    }
    if !tar_said.trim().is_empty() {
        log.line(&tar_said);
    }
    let translated = match translated {
        Ok(translated) => translated,
        Err(err) => {
            problems.insert(0, err.to_string());
            bail!("{}", problems.join("; "));
        }
    };
    if !tar_status.success() {
        problems.push(format!(
            "tar inside the sandbox failed: {}",
            tar_said.trim()
        ));
    }
    if !problems.is_empty() {
        bail!("{}", problems.join("; "));
    }
    Ok(translated)
}

/// The JSON the daemon reads off the container (commit.rs MARKER_PATH, the contract's LiveEnvironmentSchema).
fn marker_json(
    hash: &str,
    from: Option<&str>,
    image: &str,
    image_id: &str,
    layers: usize,
    env: &BTreeMap<String, String>,
) -> String {
    json!({
        "format": 1,
        "hash": hash,
        "from": from,
        "image": image,
        "imageId": image_id,
        "at": now_ms(),
        "layers": layers,
        "env": env,
    })
    .to_string()
}

/// Removes a staging directory, best-effort.
fn unstage(container: &str, stage: &str) {
    docker::quiet(&exec_args(
        container,
        false,
        &["rm", "-rf", "--one-file-system", stage],
    ));
}

/// Why putting a build in place stopped, by how much of the container it changed.
#[derive(Debug)]
pub(crate) enum Failed {
    /// Something a running container cannot take (a mount below a file, a missing tool): nothing was touched.
    Refused(String),
    /// Reading or unpacking a layer failed before the switch-over: nothing the sandbox uses was touched.
    Untouched(String),
    /// The switch-over stopped: `reached` is its last mark, `said` what the container printed.
    Partway { reached: String, said: String },
}

/// What putting a build in place did.
#[derive(Debug, Default)]
pub(crate) struct Placed {
    pub placed: u64,
    pub skipped: u64,
    pub skipped_examples: Vec<String>,
}

/// Puts the layers of `new` (the image `target` names) from position `from` on into the running `container`, then
/// writes `marker` where the daemon reads it: the mounts read, the layers read out of Docker, unpacked beside the
/// sandbox, and switched in (see the top of this file). Every check that needs no change comes first.
pub(crate) fn put_in_place(
    container: &str,
    target: &str,
    new: &Image,
    from: usize,
    marker: &str,
    log: &Log,
) -> std::result::Result<Placed, Failed> {
    let mountinfo = docker::try_capture(&exec_args(
        container,
        false,
        &["cat", "/proc/self/mountinfo"],
    ))
    .ok_or_else(|| Failed::Refused("the sandbox's mounts could not be read".to_string()))?;
    let protected = Protected::new(
        whiteout::mount_points(&mountinfo)
            .iter()
            .map(String::as_str),
    );
    log.section("paths left alone (mounted)");
    log.line(&protected.paths().join(" "));
    check_tools(container).map_err(Failed::Refused)?;

    let untouched = |why: String| Failed::Untouched(why);
    std::fs::create_dir_all(intentic_home()).map_err(|err| untouched(err.to_string()))?;
    let spool = spool::Spool::new_in(&intentic_home()).map_err(|err| untouched(err.to_string()))?;
    let count = new.layers.len().saturating_sub(from);
    let blobs = if count == 0 {
        Vec::new()
    } else {
        ui::note(&format!(
            "reading the {count} new layer{} out of {target}…",
            if count == 1 { "" } else { "s" }
        ));
        export::new_layers(target, &new.layers, from, spool.path(), log)
            .map_err(|Fail(why)| untouched(why))?
    };

    // ——— Staging: nothing the sandbox uses changes until every layer is unpacked beside it. ———
    let stage = format!("{STAGE_PREFIX}{}", now_ms());
    // A stage an interrupted apply left behind is only ever its own leftovers.
    docker::quiet(&exec_args(
        container,
        false,
        &[
            "sh",
            "-c",
            &format!("rm -rf --one-file-system {STAGE_PREFIX}*"),
        ],
    ));
    let mut plans: Vec<LayerPlan> = Vec::new();
    let mut done = Placed::default();
    for (index, blob) in blobs.iter().enumerate() {
        let staged = format!("{stage}/{}", index + 1);
        ui::note(&format!(
            "unpacking layer {} of {} beside the running sandbox…",
            index + 1,
            blobs.len()
        ));
        let outcome = if docker::ok(&exec_args(container, false, &["mkdir", "-p", &staged])) {
            stage_layer(container, blob, &staged, &protected, log)
        } else {
            Err(Fail(format!("could not make {staged} inside the sandbox")))
        };
        match outcome {
            Ok(translated) => {
                done.placed += translated.placed;
                done.skipped += translated.skipped;
                done.skipped_examples.extend(translated.skipped_examples);
                plans.push(LayerPlan {
                    deletes: translated.deletes,
                });
            }
            Err(Fail(why)) => {
                unstage(container, &stage);
                let refused =
                    why.contains("only a recreate can take") || why.contains("opaque root");
                let why = format!("layer {} of {}: {why}", index + 1, blobs.len());
                return Err(if refused {
                    Failed::Refused(why)
                } else {
                    untouched(why)
                });
            }
        }
    }
    drop(spool);

    // ——— The switch-over: deletions, then each layer's files linked into place, then the daemon's marker. ———
    let script = commit::commit_script(&stage, &plans, &protected, marker);
    log.section("switch-over script");
    log.line(&script);
    ui::note("putting the new files in place…");
    let args = exec_args(container, true, &["sh", "-s"]);
    let mut child = docker::command(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| {
            unstage(container, &stage);
            untouched(format!("could not run docker exec: {err}"))
        })?;
    let errors = export::drain(child.stderr.take());
    let output = export::drain(child.stdout.take());
    let fed = child
        .stdin
        .take()
        .map(|mut stdin| stdin.write_all(script.as_bytes()))
        .unwrap_or(Ok(()));
    let status = child.wait();
    let said = output.join().unwrap_or_default();
    let complaint = errors.join().unwrap_or_default();
    log.line(&said);
    log.line(&complaint);
    let finished = commit::last_mark(&said).as_deref() == Some("done");
    if fed.is_err() || !status.is_ok_and(|status| status.success()) || !finished {
        return Err(Failed::Partway {
            reached: commit::last_mark(&said)
                .unwrap_or_else(|| "before the first step".to_string()),
            said: complaint,
        });
    }
    Ok(done)
}

pub fn run(slug: String, hash: String) -> Result<()> {
    if !docker::cli_present() {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed.",
                Some("Docker is not installed on this device."),
                Some("run this on the device that runs the sandbox."),
            )
        );
    }
    let Some(_held) = lock::hold(&slug, Wait::Block)? else {
        bail!("{slug} is busy with another ic run.");
    };
    let container = container_of(&slug);
    if let Some(why) = docker::container_presence(&container).unknown() {
        bail!("docker did not answer about {container} ({why}), so nothing was changed. Run it again once docker answers.");
    }
    if !docker::container_exists(&container) {
        bail!("{}", crate::sandbox::missing(&slug));
    }
    if docker::inspect(&container, "{{.State.Running}}")
        .as_deref()
        .map(str::trim)
        != Some("true")
    {
        bail!(
            "{}",
            ui::explain(
                &format!("Nothing changed: {slug} is not running, so there is nothing to apply a change to without a restart."),
                None,
                Some(&format!("start it and apply again, or rebuild it: ic sandbox rebuild {slug} {hash}")),
            )
        );
    }
    if docker::container_env_value(&container, "SANDBOX_VM").as_deref() == Some("1") {
        return Err(refuse(
            &slug,
            &hash,
            "a hosted sandbox's image is the platform's to change",
        ));
    }
    if hash.len() < 12 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("the hash must be the sha256 of the approved overlay, as the Environment card shows it.");
    }

    let log = Log::create_named("recreate", "recreate-apply")?;
    let workdir = tempfile::tempdir()?;
    let overlay_path = workdir.path().join("overlay.Dockerfile");
    // Copied out ONCE and the same copy hashed and built, exactly as `rebuild` does: only content that still hashes to
    // what the owner approved is ever built.
    if let Some(reason) = docker::cp_out(&container, APPROVED_FILE, &overlay_path) {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed: no approved environment could be read from the sandbox.",
                Some(&format!("Docker said: {reason}")),
                Some("approve the proposal on the Environment card first, or fix what Docker reported."),
            )
        );
    }
    let have = sha256_hex(&std::fs::read(&overlay_path)?);
    if have != hash {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed: the approved environment changed since it was reviewed.",
                Some(&format!("expected {hash}, found {have}.")),
                Some("review and approve it again on the Environment card, then run the new command it shows."),
            )
        );
    }
    let overlay = std::fs::read_to_string(&overlay_path)?;
    let Some(base) = recreate::overlay_base(&overlay).filter(|base| !base.is_empty()) else {
        bail!("the approved overlay has no FROM instruction.");
    };
    let current_base = docker::container_env_value(&container, "SANDBOX_BASE_IMAGE");
    if !recreate::base_is_allowed(&base, current_base.as_deref(), None) {
        bail!(
            "the approved overlay must start with FROM {}:<tag>\n       (or FROM this sandbox's own base, {}); found {base}.",
            recreate::DEFAULT_REGISTRY,
            current_base.as_deref().unwrap_or("<none>")
        );
    }
    if current_base
        .as_deref()
        .is_some_and(|running| running != base)
    {
        return Err(refuse(
            &slug,
            &hash,
            &format!(
                "it is built on {base}, and this sandbox runs on {}",
                current_base.unwrap_or_default()
            ),
        ));
    }
    // Asked before building, since it needs nothing built: the flags a container is created with.
    let running_runtime: Vec<String> =
        docker::container_env_value(&container, "SANDBOX_OVERLAY_RUNTIME")
            .unwrap_or_default()
            .split_whitespace()
            .map(str::to_string)
            .collect();
    let new_runtime = decide::runtime_tokens(&recreate::runtime_lines(&overlay));

    let before = applied::of_container(&slug, &container);
    let Some(created_id) =
        docker::inspect(&container, "{{.Image}}").map(|id| id.trim().to_string())
    else {
        bail!("docker did not say which image {container} runs, so nothing was changed.");
    };
    let running_id = before
        .as_ref()
        .map_or(created_id.clone(), |applied| applied.image_id.clone());

    // The same tag and the same build cache as `ic sandbox rebuild` (recreate.rs, Mode::Rebuild), so a later recreate
    // runs exactly the image applied here. Laid out as the running build was, not as the recipe's weight would decide
    // now: only then are the new build's lower layers the running build's own (layered.rs).
    let target = format!("intentic-sandbox-env-{slug}:{}", &hash[..12]);
    let layout = layered::running_layout(&overlay, &base, &running_id, &log);
    ui::stage(
        UpdateStage::Download,
        &format!("building {target} from the approved overlay…"),
    );
    recreate::build_overlay_laid_out(&target, &slug, &overlay_path, false, &base, &log, layout)?;

    let Some(running) = inspect_image(&running_id) else {
        return Err(refuse(
            &slug,
            &hash,
            "the build this sandbox runs is no longer on this machine to compare with",
        ));
    };
    let Some(new) = inspect_image(&target) else {
        bail!(
            "{target} was built but cannot be inspected, so nothing was changed. Log: {}",
            log.path.display()
        );
    };
    let layers = match decide::decide(&running, &new, &running_runtime, &new_runtime) {
        Verdict::Refuse(why) => return Err(refuse(&slug, &hash, &why)),
        Verdict::Apply { layers } => layers,
    };
    let created = if created_id == running.id {
        Some(running.clone())
    } else {
        inspect_image(&created_id)
    };
    let env = decide::env_changes(
        created.as_ref().map(|image| image.env()).as_deref(),
        &env_entries(&container)?,
        &new.env(),
    );
    let from_hash = docker::container_env_value(&container, "SANDBOX_ENVIRONMENT_HASH");

    let marker = marker_json(
        &hash,
        from_hash.as_deref(),
        &target,
        &new.id,
        layers.len(),
        &env,
    );
    let done = match put_in_place(&container, &target, &new, running.layers.len(), &marker, &log) {
        Ok(done) => done,
        Err(Failed::Refused(why)) => return Err(refuse(&slug, &hash, &why)),
        Err(Failed::Untouched(why)) => bail!(
            "{}",
            ui::explain(
                "Nothing changed in the sandbox: the new layers could not be unpacked beside it.",
                Some(&why),
                Some(&format!(
                    "free space in the sandbox and apply again, or rebuild it: ic sandbox rebuild {slug} {hash}. Log: {}",
                    log.path.display()
                )),
            )
        ),
        Err(Failed::Partway { reached, said }) => bail!(
            "{}",
            ui::explain(
                &format!("The apply stopped partway, and {slug} now holds part of the new environment."),
                Some(&format!(
                    "it got as far as \"{reached}\": the layers before that one are in place whole, that one partly. Inside the sandbox: {}",
                    said.trim()
                )),
                Some(&format!(
                    "recreate it from the new build, which is ready and puts every file right: ic sandbox rebuild {slug} {hash}. Log: {}",
                    log.path.display()
                )),
            )
        ),
    };

    let record = applied::Applied {
        container: docker::inspect(&container, "{{.Id}}")
            .map(|id| id.trim().to_string())
            .unwrap_or_default(),
        image: target.clone(),
        image_id: new.id.clone(),
        hash: Some(hash.clone()),
        from_image: Some(created_id),
        // An environment applied over a release a live update put in stays on that release's base.
        base_id: before.as_ref().and_then(|applied| applied.base_id.clone()),
        at: now_ms(),
    };
    if let Err(err) = applied::write(&slug, &record) {
        ui::warn(&format!(
            "the new environment is in place, but ic could not note it ({err}): until the sandbox is next rebuilt, a restart that recreates it goes back to its earlier build."
        ));
    }
    if done.skipped > 0 {
        ui::note(&format!(
            "left {} path{} alone because something is mounted there ({}).",
            done.skipped,
            if done.skipped == 1 { "" } else { "s" },
            done.skipped_examples.join(", ")
        ));
    }
    if !env.is_empty() {
        ui::note(&format!(
            "new environment variables for what starts from now on: {}. Terminals already open keep their old values.",
            env.keys().cloned().collect::<Vec<_>>().join(", ")
        ));
    }
    ui::done(&format!(
        "Applied the approved environment to {slug} without a restart: {} layer{}, {} entr{} placed.",
        layers.len(),
        if layers.len() == 1 { "" } else { "s" },
        done.placed,
        if done.placed == 1 { "y" } else { "ies" }
    ));
    Ok(())
}
