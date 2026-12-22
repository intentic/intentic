/* `ic runner` starts sandbox-image containers for a parent sandbox. */

use intentic_ic_client::SetupPhase;

use crate::contract::{self, RunRequest};
use crate::docker;
use crate::health;
use crate::logfile::Log;
use crate::sandbox::{self, connect::env_or, recreate, CONTAINER_PREFIX};
use crate::ui;
use crate::util::{bail, base64, nul_frame, sha256_hex, Result};

/// Every runner slug wears this prefix inside the ordinary sandbox namespace, so every existing flow
/// (list, update, remove, cleanup.sh) already recognises a runner as a sandbox container — which it is.
const SLUG_PREFIX: &str = "runner-";

/// Whether a slug names a runner rather than a person's sandbox. Pure.
pub fn is_runner(slug: &str) -> bool {
    slug.starts_with(SLUG_PREFIX)
}

/// A generated name when the caller supplies none: short, unique enough for one machine, and obviously
/// machine-minted so nobody mistakes it for something they chose.
fn generated_name() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:x}").chars().rev().take(6).collect()
}

fn slug_of(name: &str) -> Result<String> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        bail!("runner names are lowercase letters, digits and dashes — '{name}' is not.");
    }
    Ok(format!("{SLUG_PREFIX}{name}"))
}

/// The engine a runner runs on, its own slug (how it finds itself in the host's reserve file) and, on Windows, the
/// read-only mount of the host-disk hints (engine/host_disk.rs), as `docker run` options.
fn engine_stamp(slug: &str) -> Vec<String> {
    crate::engine::run_stamps(slug)
}

/// Everything `runner up` takes. A struct (connect::Args' shape) because the optional shape files pushed the
/// positional form past what reads at a call site.
pub struct Up {
    pub parent_url: String,
    pub pair_token: String,
    pub name: Option<String>,
    /// A settings-only sandbox.toml the daemon seeds itself from on first boot (SANDBOX_DEFINITION_SEED).
    pub definition_file: Option<String>,
    /// The parent's approved overlay, built here before boot — only beside the hash that pins it.
    pub overlay_file: Option<String>,
    pub environment_hash: Option<String>,
}

/// A parent-shipped overlay, checked and named: the byte-exact hash check `ic sandbox rebuild` runs (only
/// content that still hashes to what the parent's owner approved is ever built), the same base rule, and the
/// same target-tag derivation. Pure, so every refusal is assertable without docker.
pub(crate) struct VerifiedOverlay {
    pub base: String,
    pub target: String,
    pub runtime_lines: String,
}

pub(crate) fn verified_overlay(
    content: &str,
    hash: &str,
    image: &str,
    slug: &str,
) -> Result<VerifiedOverlay> {
    let have = sha256_hex(content.as_bytes());
    if have != hash {
        bail!("the shipped overlay does not hash to what the parent's owner approved (expected {hash}, found {have}).\n       Re-create the runner from the parent sandbox, which ships the pair together.");
    }
    let Some(base) = recreate::overlay_base(content) else {
        bail!("the shipped overlay has no FROM instruction.");
    };
    // The recreate flow's belt-and-braces, held here too: official images, the dev tag, or the exact image
    // this invocation was explicitly pointed at (SANDBOX_IMAGE) — never a base of the overlay's own choosing.
    if !recreate::base_is_allowed(&base, Some(image), None) {
        bail!(
            "the shipped overlay must start with FROM {}:<tag> (or FROM this runner's own image, {image}); found {base}.",
            recreate::DEFAULT_REGISTRY
        );
    }
    let runtime_lines: String = content
        .lines()
        .filter(|line| line.starts_with("# intentic:runtime "))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(VerifiedOverlay {
        base,
        // sha256_hex is 64 chars and `have == hash` above, so the slice cannot be short.
        target: format!("intentic-sandbox-env-{slug}:{}", &hash[..12]),
        runtime_lines,
    })
}

/// The run contract's extra mounts for a fresh runner: the at-rest key when there is one, and the runner's own Nix store
/// at /nix (sandbox/nix_store.rs), which connect.rs and every recreate already mount. A runner made without it had no
/// /nix until its first update, so it could not build the parent's Nix profile and a child needing a Nix-only toolchain
/// failed there with "command not found" (2026-12-14, three children on omen-runner). Pure.
fn run_mounts(key: Option<String>, slug: &str) -> String {
    key.into_iter()
        .chain(std::iter::once(sandbox::nix_store::mount(slug)))
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn up(args: Up) -> Result<()> {
    let Up {
        parent_url,
        pair_token,
        name,
        definition_file,
        overlay_file,
        environment_hash,
    } = args;
    docker::require_daemon()?;
    if !parent_url.starts_with("http://") && !parent_url.starts_with("https://") {
        bail!("the parent URL must be the sandbox's web address (https://…) — got '{parent_url}'.");
    }
    if pair_token.trim().is_empty() {
        bail!("the pairing token is empty — mint one in the parent sandbox (POST /system/runners/pair) and pass it with --pair.");
    }
    if overlay_file.is_some() != environment_hash.is_some() {
        bail!("--overlay-file and --environment-hash travel together — the hash is what pins the overlay to the bytes the parent's owner approved.");
    }
    let name = name.unwrap_or_else(generated_name);
    let slug = slug_of(&name)?;
    let container = format!("{CONTAINER_PREFIX}{slug}");
    if docker::container_exists(&container) {
        bail!(
            "{}",
            ui::explain(
                &format!("A runner named {name} already exists on this device."),
                None,
                Some(&format!("ic runner remove {name}")),
            )
        );
    }
    // A runner's stores are encrypted at rest like any sandbox's (sandbox/at_rest.rs): the operator's key, else ic's own.
    let given = sandbox::at_rest::host_file(sandbox::at_rest::HOST_FILE_ENV)?;
    let key = sandbox::at_rest::decide(&slug, None, None, given.as_deref())?;
    let image = env_or("SANDBOX_IMAGE", "ghcr.io/intentic/sandbox:stable");
    let log = Log::create("runner-up")?;

    ui::act(&format!("Starting runner {name}"));
    // Its phases go out as `intentic: [<phase>]` markers (ui::step), in the setup's own vocabulary: the web draws a
    // runner being added from them, step by step, as it draws a sandbox being set up (the web's runnerStages.ts).

    // Read both shape files up front, so a missing path is a sentence naming it rather than a mid-flow stop.
    let overlay = overlay_file
        .map(|path| {
            std::fs::read_to_string(&path).map_err(|err| {
                crate::util::Fail(format!("could not read the overlay file {path}: {err}"))
            })
        })
        .transpose()?;
    let definition = definition_file
        .map(|path| {
            std::fs::read_to_string(&path).map_err(|err| {
                crate::util::Fail(format!("could not read the definition file {path}: {err}"))
            })
        })
        .transpose()?;

    /* The parent's overlay, built BEFORE anything boots (the recreate flow's ordering: a failed build leaves this machine with nothing to clean up). */
    let (run_image, base_image, env_hash, runtime_lines) = match (&overlay, &environment_hash) {
        (Some(content), Some(hash)) => {
            let verified = verified_overlay(content, hash, &image, &slug)?;
            sandbox::connect::ensure_image(&verified.base, &log)?;
            let workdir = tempfile::tempdir()?;
            let overlay_path = workdir.path().join("overlay.Dockerfile");
            std::fs::write(&overlay_path, content)?;
            crate::util::step(
                SetupPhase::BuildingEnvironment,
                &format!(
                    "building {} from the parent's approved overlay…",
                    verified.target
                ),
            );
            recreate::build_overlay(
                &verified.target,
                &slug,
                &overlay_path,
                false,
                &verified.base,
                &log,
            )
            .map_err(|_| {
                crate::util::Fail(format!(
                    "the overlay build failed — nothing was started. Log: {}",
                    log.path.display()
                ))
            })?;
            (
                verified.target,
                verified.base,
                Some(hash.clone()),
                verified.runtime_lines,
            )
        }
        _ => {
            sandbox::connect::ensure_image(&image, &log)?;
            (image.clone(), image.clone(), None, String::new())
        }
    };

    // Which of the overlay's optional asks THIS machine cannot honour — probed exactly as a recreate probes,
    // so a runner built from a GPU overlay starts (without the GPU, said out loud) instead of failing launch.
    let probes = if runtime_lines.is_empty() {
        Vec::new()
    } else {
        // A runner is a fresh container with no owner asks of its own: only the overlay's directives to probe.
        contract::host_probes(&run_image, &runtime_lines, "", &log)
    };
    let unsupported = contract::unsupported_on_this_host(&probes, &run_image);

    // The whole difference from a person's sandbox is these two values — and the absences around them: no
    // setup code, no tunnel grant, no Google client, so the daemon boots loopback and only ever dials OUT.
    let mut pairs = vec![
        ("RUNNER_PARENT_URL", parent_url.as_str()),
        ("RUNNER_PAIR_TOKEN", pair_token.as_str()),
    ];
    if key.is_on() {
        pairs.push((sandbox::at_rest::KEY_ENV, sandbox::at_rest::KEY_MOUNT));
    }
    let env_pairs = nul_frame(&pairs);
    sandbox::at_rest::prepare(&key, &slug, None, true)?;
    let mounts = run_mounts(key.mount()?, &slug);
    let definition_b64 = definition
        .as_deref()
        .map(|content| base64(content.as_bytes()));
    let request = RunRequest {
        image: &run_image,
        slug: &slug,
        base_image: &base_image,
        channel: None,
        previous_image: None,
        environment_hash: env_hash.as_deref(),
        runtime: (!runtime_lines.is_empty()).then_some(runtime_lines.as_str()),
        mounts: Some(mounts.as_str()),
        dns: None,
        definition_b64: definition_b64.as_deref(),
    };
    // no_local_publish unconditionally: the loopback shortcut exists for a browser on this machine, and
    // nobody browses to a runner — claiming a port here could only collide with the sandbox someone uses.
    // ic's labels on the runner too (labels.rs): what made it, for which parent, from which side of this computer.
    // A runner is a sandbox container too: on Intentic OS the host policy may put it in a microVM (os/policy.rs).
    let mut stamped = sandbox::labels::here(&slug, sandbox::labels::Kind::Runner);
    stamped.extend(sandbox::at_rest::stamp(&key));
    // The engine it runs on and the Windows drive under that engine's disk, as a sandbox's own run carries them
    // (connect.rs stamped_run, recreate.rs): a runner's free disk is read through them (machine-facts.ts), since inside
    // Docker Desktop's growing disk a statfs reads hundreds of gigabytes free while the drive under it is at 0
    // (2026-11-24, omen, its runner taking ten subagents as C: filled). A recreate stamped these already; a fresh
    // `runner up` did not. Its slug too, which the host's reserve file names it by (HOST_SANDBOX_SLUG).
    stamped.extend(engine_stamp(&slug));
    crate::engine::host_disk::refresh_hints();
    let argv = crate::os::policy::sandbox_run(sandbox::labels::into_run(
        &contract::run_command(&request, &env_pairs, true, &unsupported, &[], &log)?,
        &stamped,
    ))?;
    // Nothing else creates it on this machine: a runner's slug never goes through the connect flow.
    sandbox::ensure_network(&slug)?;
    // Its volumes too, labelled like a sandbox's; a launch that never starts leaves none of the ones it made.
    let mut made = sandbox::connect::make_volumes(&slug);
    made.extend(sandbox::nix_store::make(&slug));
    crate::util::step(
        SetupPhase::StartingSandbox,
        &format!("starting runner {name}…"),
    );
    log.section(&format!("docker run {run_image}"));
    match docker::run_argv(&argv, &log) {
        Err(refusal) => {
            docker::quiet(&["rm", "-f", &container]);
            let left = sandbox::connect::remove_made(&made);
            bail!(
                "starting the runner failed — the full docker output is saved to {}.\n{refusal}{left}",
                log.path.display()
            );
        }
        // A runner is a sandbox container too, with the same bound the engine may have dropped (containment.rs).
        Ok(said) => sandbox::containment::after_launch(&slug, &argv, &said),
    }
    crate::util::step(
        SetupPhase::WaitingHealth,
        "waiting for the runner daemon to come up…",
    );
    health::wait_answering(&container, &log, "")?;
    ui::done(&format!(
        "Runner {name} is up and enrolling with {parent_url}."
    ));
    ui::later(&[
        ("watch".to_string(), format!("{parent_url}/system/runners")),
        ("logs".to_string(), format!("docker logs {container}")),
        ("remove".to_string(), format!("ic runner remove {name}")),
    ]);
    Ok(())
}

pub fn list() -> Result<()> {
    docker::require_daemon()?;
    let runners: Vec<String> = sandbox::list_slugs()
        .into_iter()
        .filter_map(|slug| slug.strip_prefix(SLUG_PREFIX).map(str::to_string))
        .collect();
    ui::report("intentic · runners on this device", None);
    if runners.is_empty() {
        ui::quiet("No runners on this device.");
        return Ok(());
    }
    let mut items = Vec::new();
    for name in &runners {
        let status = sandbox::container_status(&format!("{SLUG_PREFIX}{name}"));
        let tone = match status.as_str() {
            "running" => ui::Tone::Ok,
            _ => ui::Tone::Skip,
        };
        items.push(ui::Item::new(tone, name, status));
    }
    ui::items(&items);
    Ok(())
}

/// Removal IS sandbox removal — a runner is a sandbox container, and the flow that removes those already
/// handles containers, named volumes and networks, with the confirmation this one inherits. Its work lives
/// in the parent's git, so nothing user-owned dies with it — which is also why it skips the week of recovery
/// a sandbox gets: there is nothing here to recover, only disk to hold.
///
/// A runner this device no longer has at all (no container, no volumes, nothing in the trash) is already removed, and
/// says so with exit 0 rather than "Nothing was removed": the parent forgets a runner only once its removal succeeds,
/// so refusing here left a runner deleted by hand listed on its parent forever, offline, with a Remove that always failed.
pub fn remove(name: String, yes: bool) -> Result<()> {
    let slug = slug_of(&name)?;
    let live = sandbox::live_slugs();
    if already_gone(&slug, live.as_deref(), || {
        sandbox::trash::list()
            .iter()
            .any(|entry| entry.slug == slug)
            || docker::ok(&["volume", "inspect", &format!("intentic-workspace-{slug}")])
    }) {
        ui::note(&format!("Runner {name} is already gone from this device: there is nothing left of it to remove."));
        return Ok(());
    }
    sandbox::remove::run(sandbox::remove::Args {
        slugs: vec![slug],
        all: false,
        yes,
        agent_auth: false,
        now: true,
    })
}

/// Whether a runner's slug names nothing on this device. `live` is None when docker could not list its containers,
/// which is never read as "gone": the ordinary removal then says what is wrong with docker. `leftovers` (the trash,
/// a named volume) is asked only when no container answers. Pure but for `leftovers`.
fn already_gone(slug: &str, live: Option<&[String]>, leftovers: impl FnOnce() -> bool) -> bool {
    match live {
        None => false,
        Some(live) => !live.iter().any(|s| s == slug) && !leftovers(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_runner_mounts_its_own_nix_store_beside_the_key() {
        let nix = sandbox::nix_store::mount("runner-omen");
        assert_eq!(run_mounts(None, "runner-omen"), nix);
        assert_eq!(
            run_mounts(Some("/keys/k:/run/key:ro".to_string()), "runner-omen"),
            format!("/keys/k:/run/key:ro\n{nix}")
        );
    }

    // Without these a runner reads its free disk off the engine's growing disk, never the drive under it.
    #[test]
    fn a_runner_run_carries_its_engine_its_slug_and_the_host_disk_hints() {
        let stamp = engine_stamp("runner-omen");
        assert!(stamp
            .windows(2)
            .any(|pair| pair == ["-e", &format!("HOST_ENGINE={}", crate::engine::stamp())]));
        // How it finds itself in the host's reserve file (`rejected[].slug`).
        assert!(stamp
            .windows(2)
            .any(|pair| pair == ["-e", "HOST_SANDBOX_SLUG=runner-omen"]));
        #[cfg(windows)]
        assert!(stamp
            .windows(2)
            .any(|pair| pair[0] == "-v" && pair[1].ends_with(":/run/intentic/host:ro")));
    }

    #[test]
    fn a_runner_with_no_container_and_no_leftovers_is_already_gone() {
        let live = vec!["runner-rog".to_string()];
        assert!(already_gone("runner-omen", Some(&live), || false));
        assert!(!already_gone("runner-omen", Some(&live), || true));
        assert!(!already_gone("runner-rog", Some(&live), || panic!(
            "not asked when a container answers"
        )));
        // Docker that could not answer is never read as "nothing here".
        assert!(!already_gone("runner-omen", None, || false));
    }

    const OVERLAY: &str = "FROM ghcr.io/intentic/sandbox:stable\n\nRUN apt-get install -y ffmpeg\n";

    fn hash_of(content: &str) -> String {
        sha256_hex(content.as_bytes())
    }

    // Fail carries its sentence as a field, not a Display impl, so the refusal tests read it directly.
    fn refusal(result: Result<VerifiedOverlay>) -> String {
        match result {
            Ok(_) => panic!("expected a refusal"),
            Err(err) => err.0,
        }
    }

    /// The trust anchor: only content that still hashes to what the parent's owner approved is ever built —
    /// the exact property `ic sandbox rebuild` holds, restated for an overlay that arrived over the wire.
    #[test]
    fn a_shipped_overlay_that_does_not_hash_to_its_pin_is_refused() {
        let err = refusal(verified_overlay(
            OVERLAY,
            &"a".repeat(64),
            "img",
            "runner-x",
        ));
        assert!(err.contains("does not hash"));
    }

    #[test]
    fn a_verified_overlay_names_its_base_target_and_runtime_asks() {
        let with_runtime = format!("# intentic:runtime --gpus=all\n{OVERLAY}");
        let hash = hash_of(&with_runtime);
        let Ok(verified) = verified_overlay(&with_runtime, &hash, "img", "runner-x") else {
            panic!("a pinned official overlay must verify");
        };
        assert_eq!(verified.base, "ghcr.io/intentic/sandbox:stable");
        // Same derivation as the rebuild flow: the first 12 hash chars tag the built image, per slug.
        assert_eq!(
            verified.target,
            format!("intentic-sandbox-env-runner-x:{}", &hash[..12])
        );
        assert_eq!(verified.runtime_lines, "# intentic:runtime --gpus=all");
    }

    /// The base rule survives the wire: an overlay whose FROM is neither official, the dev tag, nor the image
    /// this invocation was explicitly pointed at must not build, or a crafted overlay picks its own base.
    #[test]
    fn a_foreign_base_is_refused_and_an_explicit_image_match_is_allowed() {
        let foreign = "FROM evil.example/whatever:latest\nRUN true\n";
        let err = refusal(verified_overlay(
            foreign,
            &hash_of(foreign),
            "img",
            "runner-x",
        ));
        assert!(err.contains("must start with FROM"));

        let pinned = "FROM my-registry/custom:1\nRUN true\n";
        assert!(
            verified_overlay(pinned, &hash_of(pinned), "my-registry/custom:1", "runner-x").is_ok()
        );
    }

    #[test]
    fn an_overlay_with_no_from_is_refused() {
        let bare = "RUN true\n";
        let err = refusal(verified_overlay(bare, &hash_of(bare), "img", "runner-x"));
        assert!(err.contains("no FROM"));
    }
}
