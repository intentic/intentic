use std::collections::BTreeMap;
use std::path::Path;

use intentic_ic_client::UpdateStage;

use crate::checks;
use crate::contract::{self, RunRequest};
use crate::docker;
use crate::health;
use crate::logfile::Log;
use crate::record::{self, ChannelRecord, Phase, Pin, Swap};
use crate::sandbox::build_retry;
use crate::sandbox::intent::{self, Action};
use crate::sandbox::labels::{self, Kind as LabelKind};
use crate::sandbox::live_apply::update as live_update;
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::outcome::{self, Kind, Outcome};
use crate::sandbox::side::{self, Side, Unattended};
use crate::sandbox::{
    at_rest, compose, composition, copied, desired, granted, identity, is_slug, layered, mirror,
    now_ms, preparing, probation, resolve_slug, resume, staged, storage, versions,
    CONTAINER_PREFIX, PARKED_SUFFIX,
};
use crate::shape::{self, Ask, Shape, GPUS_TOKEN, PRIVILEGED_TOKEN};
use crate::ui;
use crate::util::{bail, sha256_hex, Fail, Result};

/* Swap THIS machine's sandbox container onto a different image, preserving /work, /history, the tunnel, and every setting the container carries. */

pub(crate) const APPROVED_FILE: &str = "/work/.intentic/local/environment.approved.Dockerfile";
const DEV_TAG: &str = "intentic-sandbox:dev";
// pub(crate): runner.rs names the same registry in its refusal when a shipped overlay's base is not allowed.
pub(crate) const DEFAULT_REGISTRY: &str = "ghcr.io/intentic/sandbox";

pub enum Mode {
    Rebuild {
        hash: String,
    },
    /// `force` is the owner saying they mean to leave a locally-built image behind; without it, an update
    /// aimed at a sandbox built from a checkout is refused rather than granted (see `built_from_checkout`).
    /// `recreate` is the owner's `--recreate`: swap the container even when the release could go into the running one
    /// (live_apply/update.rs).
    Update {
        channel: Option<String>,
        force: bool,
        recreate: bool,
    },
    /// `to` names an older kept build or a release version (`ic sandbox rollback --to`); None is `previous`.
    Rollback {
        to: Option<String>,
    },
    /// The image a checkout built. `recreate` is as for an update.
    Dev {
        recreate: bool,
    },
    Reshape(Ask),
}

// The owner's directive list, the one env value a reshape edits (the two tokens it edits are named in shape.rs).
const HOST_RUNTIME_ENV: &str = "SANDBOX_RUNTIME";

/* How long the cutover will wait for dockerd to hand back the loopback port the container it just stopped was publishing (see the launch in `recreate`). */
const PORT_RELEASE_TRIES: u32 = 3;
const PORT_RELEASE_WAIT: std::time::Duration =
    std::time::Duration::from_millis(if cfg!(test) { 10 } else { 2_000 });

/* THE SWAP GATE. A checkout rebuild the Sandbox page started names a file here (INTENTIC_SWAP_GATE, set by the daemon's
`dev-rebuild` line): while it exists, a dev recreate holds with its images built and its container untouched, so the
owner (or the sandbox, at a quiet moment) decides when the restart happens. The two marks are read back off the
rebuild's log by the page (dev-rebuild-log.ts in the sandbox contract): holding, and let through. Past the second the
container is being replaced, and the rebuild may no longer be cancelled. No variable, no gate: every other dev run,
`ic sandbox dev` typed by hand included, swaps exactly as before. */
const SWAP_GATE_ENV: &str = "INTENTIC_SWAP_GATE";
const SWAP_GATE_POLL: std::time::Duration = std::time::Duration::from_secs(2);
const SWAP_GATE_WAITING: &str = "@intentic-rebuild-waiting";
const SWAP_GATE_THROUGH: &str = "@intentic-rebuild-swap";

/* The gate's path as the line handed it: a `~/` that arrived quoted, and so unexpanded, is the home it means. */
fn swap_gate_path(raw: &str, home: Option<&str>) -> std::path::PathBuf {
    match (raw.strip_prefix("~/"), home) {
        (Some(rest), Some(home)) => Path::new(home).join(rest),
        _ => std::path::PathBuf::from(raw),
    }
}

/* Holds while the gate's file exists, saying so once, then says the swap is let through. Pure of the clock and the
filesystem, so the sequence is tested without either. */
fn hold_at_swap_gate(
    gate: Option<&Path>,
    exists: &dyn Fn(&Path) -> bool,
    pause: &mut dyn FnMut(),
    say: &mut dyn FnMut(&str),
) {
    let Some(gate) = gate else {
        return;
    };
    if exists(gate) {
        say(SWAP_GATE_WAITING);
        // allow(product-polling): dev-only (a checkout rebuild the Sandbox page started); the gate is a file the daemon removes, and ic has no file watch of its own, so it is looked at every SWAP_GATE_POLL.
        while exists(gate) {
            pause();
        }
    }
    say(SWAP_GATE_THROUGH);
}

/* Did a launch fail because its published port is still taken? */
fn port_still_held(refusal: &str) -> bool {
    refusal.contains("port is already allocated")
}

impl Mode {
    fn name(&self) -> &'static str {
        match self {
            Mode::Rebuild { .. } => "rebuild",
            Mode::Update { .. } => "update",
            Mode::Rollback { .. } => "rollback",
            Mode::Dev { .. } => "dev",
            Mode::Reshape(_) => "reshape",
        }
    }
}

/// How far a run goes. `Applied` is every verb that ends with the sandbox on a different image; `Staged`
/// stops at the seam — everything that BUILDS the target, and nothing that touches the container. `Checked`
/// goes one step further than that and no further: it asks the image for the run command a restart would use,
/// which is where the contract judges a shape, and stops with the container untouched and nothing recorded.
#[derive(Clone, Copy, PartialEq)]
enum Reach {
    Staged,
    Checked,
    Applied,
}

/// Whether a swap first asks the target image what its state conversions would do to this sandbox's data
/// (preflight.rs). `Skip` is the owner's `--skip-preflight`, which lifts the one refusal a pre-flight makes.
/// Every applied verb runs it, a reshape included: a reshape recreates from the tag the container was run
/// from, and a `prepare` since then may have moved that tag onto a newer build.
#[derive(Clone, Copy, PartialEq)]
pub enum Preflight {
    Run,
    Skip,
}

pub fn run(mode: Mode, slug: Option<String>, preflight: Preflight) -> Result<()> {
    run_with_previous_key(mode, slug, preflight, None)
}

/// `run`, with `previous_key` (a host file) mounted as the sandbox's PREVIOUS at-rest key in place of the one it
/// mounts now. Only a restore asks for one (backup.rs: another sandbox's stores come in with the key they are
/// encrypted with). It is a parameter, never read from the environment here: an `INTENTIC_AT_REST_PREVIOUS_KEY_HOST_FILE`
/// left set in a shell would otherwise replace the previous key on every update, and fail every update once its file
/// was gone. `connect` reads that variable itself, for an operator's rotation.
pub fn run_with_previous_key(
    mode: Mode,
    slug: Option<String>,
    preflight: Preflight,
    previous_key: Option<&Path>,
) -> Result<()> {
    let named = slug.clone();
    recreate(mode, slug, Reach::Applied, false, preflight, previous_key)?;
    // The new container's egress rules (sandbox/egress), once the swap has settled.
    crate::sandbox::egress::after_start_of(named.as_deref());
    Ok(())
}

/// `ic sandbox prepare` — the pull and the overlay rebuild, taken off the click. Runs against a live sandbox
/// that keeps serving throughout, and leaves the container untouched whether it succeeds or fails.
///
/// `auto` is the machine agent's background tick speaking (@intentic/machine runs this on a timer so the
/// update card can offer a half-minute restart without anyone clicking Download first). Same flow, three
/// softened edges, each because nobody is watching: a pinned or locally-built sandbox is skipped rather than
/// offered the channel it deliberately left, low disk is "not now" rather than a warning scrolled past, and
/// a container parked mid-recreate is left exactly where a person's interrupted command left it.
pub fn prepare(slug: Option<String>, channel: Option<String>, auto: bool) -> Result<()> {
    recreate(
        Mode::Update {
            channel,
            force: false,
            recreate: false,
        },
        slug,
        Reach::Staged,
        auto,
        // Never reached: a prepare stops at the seam, before the pre-flight and everything after it.
        Preflight::Run,
        None,
    )
    .map(|_| ())
}

/// The run line the image answered, for a `Checked` run only (`planned_run`); None for every other.
fn recreate(
    mode: Mode,
    slug: Option<String>,
    reach: Reach,
    auto: bool,
    preflight: Preflight,
    previous_key: Option<&Path>,
) -> Result<Option<Vec<String>>> {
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
    // What the user typed, for every re-run hint below: `prepare` is `update` stopped early, so the mode's own
    // name would send someone back to the command that does the whole thing.
    let verb = match reach {
        Reach::Staged => "prepare",
        Reach::Checked | Reach::Applied => mode.name(),
    };
    let slug = resolve_slug(slug, &format!("ic sandbox {verb}"))?;
    // A background run updates only the sandboxes this side created: the other side's machine agent prepares and
    // swaps its own, against its own records (side.rs), unless that side has fallen silent and this run adopts it.
    if auto {
        match side::unattended(&slug) {
            Unattended::Theirs(side) => {
                ui::note(&format!("{slug}: {}", side::sentence(&side)));
                return Ok(None);
            }
            Unattended::Adopted(adoption) => ui::note(&format!("{slug}: {}", adoption.sentence())),
            // The keeper's own round is also its heartbeat (side.rs).
            Unattended::Ours => {
                side::beat(&slug);
            }
        }
    }
    // One ic at a time on a sandbox; a background run comes back on its next tick rather than queueing behind a person.
    let Some(_held) = lock::hold(&slug, if auto { Wait::Skip } else { Wait::Block })? else {
        ui::note(&format!(
            "another ic run is working on {slug} — skipping this background run."
        ));
        return Ok(None);
    };
    let container = format!("{CONTAINER_PREFIX}{slug}");
    let parked = format!("{container}{PARKED_SUFFIX}");
    stand_up(&slug, &container, &parked, auto)?;

    /* A share saved by an ic older than the record's `desired_*` keys becomes one of them before anything reads the record. */
    desired::adopt_legacy(&slug, &container)?;

    /* Preparing holds a SECOND full copy of the image until a swap consumes it, and a machine that also carries a rollback pin can be holding three. */
    if reach == Reach::Staged {
        match checks::check_disk() {
            checks::Outcome::Fail { problem, remedy } => bail!(
                "{}",
                ui::explain(
                    "Nothing was downloaded, and your sandbox is untouched.",
                    Some(&problem),
                    Some(&remedy),
                )
            ),
            checks::Outcome::Warn { problem } => {
                ui::note(&problem);
                /* A person reading this warning can weigh it; a timer cannot, and "proceed" from a timer is how a machine that was merely getting full gets filled. */
                if auto {
                    said(
                        &format!("skipping this background download — the space above is a person's call. `ic sandbox prepare {slug}` still takes it by hand."),
                        "This background download is skipped: the space above is a person's call.",
                    );
                    ui::later(&[(
                        "download it anyway".to_string(),
                        format!("ic sandbox prepare {slug}"),
                    )]);
                    return Ok(None);
                }
            }
            _ => {}
        }
    }

    // The copy on the sandbox's own volume wins when another ic home wrote it later (mirror.rs); an unreadable home
    // record is still an error here, since writing over it would lose the rollback target it names.
    record::read(&slug)?;
    let mut saved = mirror::reconcile(&slug);
    // The probation an update leaves standing until it has something to install; `saved` is without it.
    let mut standing: Option<Swap> = None;
    if reach == Reach::Applied {
        if matches!(mode, Mode::Update { .. }) {
            saved = settled_cutover(&slug, saved)?;
            standing = saved.swap.take();
        } else {
            saved = supersede_swap(&slug, saved)?;
        }
    }
    // The tag this sandbox follows. An explicit --channel wins and is remembered; otherwise the remembered
    // one, and `stable` for a sandbox that predates the record. SANDBOX_IMAGE still overrides everything:
    // it is how a pinned or locally-built image is passed in, and a channel is a default, not a policy.
    let channel = match &mode {
        Mode::Update {
            channel: Some(chosen),
            ..
        } => chosen.clone(),
        _ => saved
            .channel
            .clone()
            .unwrap_or_else(|| "stable".to_string()),
    };
    let image_override = image_override();
    let mut registry_image = image_override
        .clone()
        .unwrap_or_else(|| format!("{DEFAULT_REGISTRY}:stable"));
    if image_override.is_none() {
        if let Mode::Update { .. } = mode {
            registry_image = format!("{DEFAULT_REGISTRY}:{channel}");
        }
    }

    /* The EXACT image the running sandbox was built from, captured before anything pulls. */
    let current_base = docker::container_env_value(&container, "SANDBOX_BASE_IMAGE");
    // A container a live apply put a newer build into runs that build, whatever its own config still names (live_apply).
    let applied = crate::sandbox::live_apply::applied::of_container(&slug, &container)?;
    let sandbox_image = applied
        .as_ref()
        .map(|applied| applied.image.clone())
        .or_else(|| docker::container_env_value(&container, "SANDBOX_IMAGE"));

    /* AN UNATTENDED PREPARE ONLY TRACKS THE OFFICIAL REGISTRY. */
    if auto
        && image_override.is_none()
        && !follows_registry(current_base.as_deref(), sandbox_image.as_deref())
    {
        ui::note(&format!("sandbox {slug} runs a pinned or locally-built image — background downloads don't apply to it."));
        return Ok(None);
    }

    /* AN UPDATE DOES NOT REFRESH AN IMAGE BUILT FROM A CHECKOUT, IT REPLACES IT. Refused unless forced, for a person's
    own sandbox: the working tree it came from would be the only way back. A runner is not refused: its image is its
    parent's to decide, and a runner left on an old checkout build is refused every turn by a parent that needs more of
    it (sandbox-contract RUNNER_CAPABILITIES), whose notice sends the owner to exactly this update (2026-12-02: omen's
    runner, built from a checkout on 11-21, refused every turn its dev parent sent from 11-24 on). */
    let leaving_checkout = matches!(mode, Mode::Update { .. })
        && image_override.is_none()
        && built_from_checkout(current_base.as_deref(), sandbox_image.as_deref());
    if leaving_checkout && !update_leaves_checkout(&mode, crate::runner::is_runner(&slug)) {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed.",
                Some(&format!("{slug} runs an image built from a checkout ({DEV_TAG}), so an update would move it onto {registry_image} rather than refresh it.")),
                Some(&format!("rebuild it from that checkout: pnpm rebuild:sandbox {slug}. To move it onto the published image anyway: ic sandbox update {slug} --force")),
            )
        );
    }

    // By identity, never through the base TAG, which a prepare or another sandbox's update may have moved (identity.rs). A
    // live update moved the container onto a base its own image does not name, and noted which (live_apply/update.rs).
    let old_base_id = applied
        .as_ref()
        .and_then(|applied| applied.base_id.clone())
        .or_else(|| {
            identity::running_base(
                &container,
                current_base.as_deref(),
                sandbox_image.as_deref(),
            )
        });

    let log = Log::create_named("recreate", &format!("recreate-{verb}"))?;
    /* A PREPARE IS DRAWN WHILE IT RUNS, not only once it is over (preparing.rs): held for the rest of this function, so every way out of it, a failed pull's `?` included, takes the marker down with it. */
    let announcing = (reach == Reach::Staged).then(|| preparing::start(&container, &channel, &log));
    // The privileges it runs with, which a recipe nobody reviewed for this run may keep and not add to (granted.rs).
    let granted = granted::of_container(&container);
    // What an image composes for this sandbox on `base`, with the privileges it has already and no others.
    let compose_on = |composer: &str, base: &str, approved: &str| {
        let answer = composition::for_target(
            &container,
            &slug,
            composer,
            base,
            approved,
            &dev_mounts(),
            &log,
        );
        let kept = granted.keep(&answer.content);
        let held = composition::Overlay {
            content: kept.recipe.clone(),
            ..answer
        };
        (held, kept)
    };

    // ——— The mode pre-step: produce target/base/env-hash and the recipe (may be empty). ———
    let overlay: String;
    let mut env_hash: Option<String> = None;
    // Whether this update is riding an image `prepare` already built. Decided in the Update arm below, read
    // again by the build block, which then has nothing left to build.
    let mut prepared = false;
    // A rollback onto a pin whose image is gone runs the release it was instead; the pin leaves the list with it.
    let mut gone_pin: Option<String> = None;
    // A rollback onto a pin with its environment build still here runs that build and its hash, and builds nothing.
    let mut kept_env: Option<(String, String)> = None;
    match &mode {
        Mode::Rebuild { hash } => {
            overlay = approved_overlay(&container, hash)?;
            env_hash = Some(hash.clone());
        }
        Mode::Update { .. } => {
            /* The running daemon's overlay comes out FIRST here, ahead of the decision below: it is what an image that
            cannot compose for itself builds, and the base it names is the one the update moves along. */
            let approved = granted.keep(&approved_recipe(&container)?).recipe;
            let base_ref = update_base(overlay_base(&approved), leaving_checkout, &registry_image);

            /* WHAT `prepare` LEFT READY, when it is still the right thing to swap onto — the whole point of preparing. It
            is, while the base it was built on still composes what it was built from (composition.rs): an owner who
            re-approved a different recipe, or a capability connected since, composes something else. */
            let could_take_staged = reach == Reach::Applied
                // SANDBOX_IMAGE names an exact image to run — a pinned build, a locally-built one. Someone
                // who passed it asked for THAT image, not for whatever was staged for the channel.
                && image_override.is_none()
                && saved
                    .staged
                    .as_deref()
                    .is_some_and(|image| is_prepared_build(&slug, image) && docker::image_exists(image));
            let mut composed = String::new();
            if could_take_staged {
                let composer = saved
                    .staged_base
                    .clone()
                    .filter(|id| docker::image_exists(id))
                    .unwrap_or_else(|| base_ref.clone());
                let (now, _) = compose_on(&composer, &base_ref, &approved);
                prepared = staged_still_fits(
                    &saved,
                    &channel,
                    now.hash().as_deref(),
                    old_base_id.as_deref(),
                );
                composed = now.content;
            }
            /* A staged entry that no longer fits is DROPPED here — from the record AND from the sandbox, in one call. */
            if !prepared && reach == Reach::Applied {
                if saved.staged.is_some() {
                    ui::stage(UpdateStage::Download, "the prepared update no longer fits this sandbox — updating the ordinary way.");
                }
                clear_staged(&slug, &container, &mut saved, &standing);
            }
            /* A DOWNLOAD IS ONLY AS CURRENT AS ITS CHANNEL: a release pulled back after this was prepared must not be applied from the cache. One manifest round trip; offline, the download stands. */
            if prepared && reach == Reach::Applied {
                if let (Ok(docker::Pulled::Fresh), Some(now)) = (
                    docker::pull(&registry_image, &log),
                    docker::image_id(&registry_image),
                ) {
                    if saved
                        .staged_base
                        .as_deref()
                        .is_some_and(|staged| staged != now)
                    {
                        ui::stage(UpdateStage::Download, &format!("{registry_image} has moved since the update was downloaded — updating the ordinary way."));
                        clear_staged(&slug, &container, &mut saved, &standing);
                        prepared = false;
                    }
                }
            }
            if prepared {
                saved = end_probation(&slug, saved, &mut standing)?;
                ui::stage(
                    UpdateStage::Download,
                    "using the update prepared earlier — nothing to download.",
                );
            } else {
                // Pull the latest base up front — a moved tag is exactly what makes an update available, and
                // `docker run` reuses a cached tag without re-pulling. A no-op is reported honestly, not
                // recreated into the same image and claimed as success.
                ui::stage(UpdateStage::Download, &format!("pulling {registry_image}…"));
                let pull = docker::pull(&registry_image, &log);
                let pulled = docker::image_id(&registry_image);
                if pulled.is_none() {
                    bail!(
                        "{}",
                        ui::explain(
                            &format!(
                                "{registry_image} is not available, and the sandbox is untouched."
                            ),
                            Some("the download failed."),
                            Some(&format!("read the log: {}", log.path.display())),
                        )
                    );
                }
                /* "Already current" means THIS CONTAINER runs the image the tag now names — not that the pull moved nothing. */
                let already_current = match (&old_base_id, &pulled) {
                    (Some(old), Some(new)) => old == new,
                    (None, Some(new)) => {
                        let running = docker::inspect(&container, "{{.Image}}");
                        let built_on = running
                            .as_deref()
                            .and_then(|running| identity::built_on(running, new));
                        unnamed_base_is_current(running.as_deref(), new, built_on)
                    }
                    _ => false,
                };
                /* A PULL THAT NEVER REACHED THE REGISTRY SAYS NOTHING ABOUT WHAT IS NEWER: the copy here is the one the sandbox already runs, so "already current" would be a guess, and a wrong one every time a release did ship (2026-12-13: a credential helper missing in WSL failed every pull since October, and each update reported "no newer image"). */
                let unasked = match &pull {
                    Ok(pulled) => pulled.unasked().cloned(),
                    Err(stop) => Some(stop.clone()),
                };
                if let (true, Some(stop)) = (already_current, unasked) {
                    let headline = format!("could not ask the registry whether a newer {registry_image} exists, so the sandbox is untouched.");
                    if auto {
                        // The background tick tries again on its own; it must not drop a staged update or claim the sandbox is current.
                        ui::note(&format!("{headline} {}", stop.problem()));
                        return Ok(None);
                    }
                    bail!(
                        "{}",
                        ui::explain(
                            &headline,
                            Some(&stop.problem()),
                            Some(&match stop.remedy() {
                                "" => format!("read the log: {}", log.path.display()),
                                remedy => format!("{remedy} The log: {}", log.path.display()),
                            }),
                        )
                    );
                }
                if already_current {
                    /* Nothing is waiting for this sandbox, whatever the record last said. */
                    clear_staged(&slug, &container, &mut saved, &standing);
                    // The plain sentence ends the run for the desktop app (deviceUpdateStages.ts FINISHED): its opening is frozen.
                    ui::done(&format!("no newer sandbox image is available yet — your sandbox is already on the latest :{channel} it can pull."));
                    ui::plain("          If the app still shows an update, the new release's image may still be publishing — try again in a few minutes.");
                    if ui::is_rich() {
                        ui::note("If the app still shows an update, the new release's image may still be publishing. Try again in a few minutes.");
                    }
                    return Ok(None);
                }
                saved = end_probation(&slug, saved, &mut standing)?;
                /* THE NEW BASE COMPOSES THE OVERLAY IT RUNS (composition.rs), from the base just pulled. */
                if base_ref != registry_image {
                    let _ = docker::pull(&base_ref, &log);
                }
                let (answer, kept) = compose_on(&base_ref, &base_ref, &approved);
                composition::say(&answer, &base_ref, &approved, &base_ref);
                kept.say(&slug);
                composed = answer.content;
            }
            overlay = composed;
        }
        Mode::Rollback { to } => {
            /* A pin is a local tag no registry has: one pruned outside ic is reached again through its version, and one that names none is no way back at all (versions.rs). */
            let ways = versions::ways_back(&saved, &|image| docker::image_exists(image));
            let versions::WayBack {
                pin, image: target, ..
            } = match to {
                Some(to) => versions::resolve_to(&ways, to)?,
                None => match ways.into_iter().next() {
                    Some(previous) => previous,
                    None => bail!("{}", no_way_back(&slug, &saved)),
                },
            };
            if target != pin.image {
                ui::stage(UpdateStage::Check, worded(
                    &format!(
                        "{} is gone from this machine — going back to the release it was, {target}.",
                        pin.image
                    ),
                    &format!(
                        "{} is gone from this device, so the release it was, {target}, is downloaded instead.",
                        pin.image
                    ),
                ));
                gone_pin = Some(pin.image.clone());
            }
            registry_image = target;
            // NO pull, and no "is there anything newer" check: the point of a rollback is to reach an image
            // already on this machine — one the registry moved the tag away from, pinned under the record's
            // protected tag. (A registry ref here is an older record; for those the pull attempt below is
            // still the only chance.)
            if !docker::image_exists(&registry_image) {
                ui::stage(
                    UpdateStage::Check,
                    worded(
                        &format!("{registry_image} is not on this machine any more — pulling it…"),
                        &format!(
                            "{registry_image} is not on this device any more, so it is downloaded…"
                        ),
                    ),
                );
                let _ = docker::pull(&registry_image, &log);
            }
            ui::stage(
                UpdateStage::Check,
                &format!("rolling back to {registry_image}…"),
            );
            let recipe = granted.keep(&approved_recipe(&container)?);
            let approved = recipe.recipe.clone();
            /* THE ENVIRONMENT BUILD THE SANDBOX RAN ON THAT BASE, kept beside its pin, runs as it is: nothing is rebuilt, so a recipe that no longer builds cannot block the way back (versions.rs). The recipe, rebased onto the target, still gives the run its runtime directives. */
            kept_env = versions::pinned_environment(
                &pin,
                &registry_image,
                !approved.is_empty(),
                &|image| docker::image_exists(image),
            );
            if let Some((image, hash)) = &kept_env {
                ui::stage(UpdateStage::Download, &format!("using {image}, the environment build this sandbox ran on that version — nothing to rebuild."));
                recipe.say(&slug);
                env_hash = Some(hash.clone());
                overlay = rewrite_from(&approved, &registry_image);
            } else {
                /* The overlay must ride the TARGET, not its own FROM (the FROM names the channel tag, which now points at the very build being rolled back from), and is the target's own composition where it can say (composition.rs). */
                let (composed, kept) = compose_on(&registry_image, &registry_image, &approved);
                composition::say(&composed, &registry_image, &approved, &registry_image);
                kept.say(&slug);
                env_hash = composed.hash();
                overlay = composed.content;
            }
        }
        Mode::Reshape(_) => {
            /* Nothing to fetch and nothing to build: the target is the image this container already runs. */
            let recipe = granted.keep(&approved_recipe(&container)?);
            recipe.say(&slug);
            overlay = recipe.recipe;
            env_hash = applied
                .as_ref()
                .and_then(|applied| applied.hash.clone())
                .or_else(|| docker::container_env_value(&container, "SANDBOX_ENVIRONMENT_HASH"));
        }
        Mode::Dev { .. } => {
            if !docker::image_exists(DEV_TAG) {
                bail!("image {DEV_TAG} not found — run 'pnpm build:sandbox' first.");
            }
            // The overlay's tooling must ride the dev image too, or the dev loop and the rebuild loop are
            // mutually exclusive: this flow would hand you a fresh daemon missing the docker/vpn
            // capability's packages, while rebuild would hand you the packages on the LAST RELEASE's
            // daemon. The FROM is rewritten to the dev tag; --base-image below keeps composing against it.
            let approved = granted.keep(&approved_recipe(&container)?).recipe;
            /* The checkout's daemon composes the overlay it will run (composition.rs): a rebuild that changed its own pack
            steps no longer leaves one more rebuild pending behind it. Its compiled trees ride the probe as they ride the
            container. */
            let (composed, kept) = compose_on(DEV_TAG, DEV_TAG, &approved);
            composition::say(&composed, DEV_TAG, &approved, DEV_TAG);
            kept.say(&slug);
            env_hash = composed.hash();
            overlay = composed.content;
            // Said out loud, because this is the loop a developer runs a dozen times a day: the one shape
            // where a dev swap legitimately hands back a bare image is a sandbox that has nothing approved,
            // and it should look different on screen from one that kept its environment.
            if approved.is_empty() && env_hash.is_none() {
                ui::stage(UpdateStage::Download, &format!("no approved environment recipe on this sandbox — {DEV_TAG} goes in as it is."));
            }
        }
    }

    // The base the overlay extends, checked belt-and-braces (the daemon already enforced it at approval):
    // any OFFICIAL sandbox image, the exact base this container was created from (SANDBOX_BASE_IMAGE, set
    // at docker run by whichever runner made it — not a value the agent can write), or the rollback target
    // the host-side record names (the rollback pre-step just rewrote the FROM to it).
    let rollback_target = matches!(mode, Mode::Rollback { .. }).then(|| registry_image.clone());
    let mut base_image = String::new();
    if !overlay.is_empty() {
        base_image = overlay_base(&overlay).unwrap_or_default();
        if base_image.is_empty() {
            bail!("the approved overlay has no FROM instruction.");
        }
        if !base_is_allowed(
            &base_image,
            current_base.as_deref(),
            rollback_target.as_deref(),
        ) {
            bail!(
                "{}",
                base_refusal("approved", &base_image, current_base.as_deref())
            );
        }
    }

    // Build the overlay (when there is one) BEFORE touching the container, so a failed build leaves the
    // sandbox running untouched. Stdin build — an overlay is FROM + RUN/ENV only, no build context.
    let mut target_image;
    match &mode {
        Mode::Rebuild { .. } => {
            let hash = env_hash.as_deref().expect("rebuild set the hash");
            target_image = format!("intentic-sandbox-env-{slug}:{}", &hash[..12]);
            ui::stage(
                UpdateStage::Download,
                &format!("building {target_image} from the approved overlay…"),
            );
            build_recipe(
                &target_image,
                &slug,
                &overlay,
                false,
                &base_image,
                &log,
                layered::Layout::Decide,
            )?;
        }
        /* One arm, because a rollback IS an update pointed at the pinned image — same overlay rebuild, same base pinning, same health gate — with one inversion. */
        Mode::Update { .. } | Mode::Rollback { .. } => {
            let fresh = matches!(mode, Mode::Update { .. });
            target_image = registry_image.clone();
            if base_image.is_empty() {
                base_image = registry_image.clone();
            }
            if !overlay.is_empty() {
                // The full hash pins SANDBOX_ENVIRONMENT_HASH (so the daemon reports the overlay as
                // Applied); the first 12 chars tag the built image — same derivation as rebuild.
                let hash = sha256_hex(overlay.as_bytes());
                target_image = format!("intentic-sandbox-env-{slug}:{}", &hash[..12]);
                if env_hash.is_none() {
                    env_hash = Some(hash);
                }
            }
            /* A prepared update is the same derivation already performed, so this arm's own answer and the record's staged image are the same string by construction. */
            if prepared {
                target_image = saved.staged.clone().unwrap_or(target_image);
            } else if let Some((image, _)) = &kept_env {
                target_image = image.clone();
            } else if !overlay.is_empty() {
                ui::stage(
                    UpdateStage::Download,
                    &format!(
                        "rebuilding your environment overlay on the {} base…",
                        if fresh { "new" } else { "rollback" }
                    ),
                );
                if let Some(announcing) = &announcing {
                    announcing.enter(preparing::Phase::Build);
                }
                build_recipe(
                    &target_image,
                    &slug,
                    &overlay,
                    fresh,
                    &base_image,
                    &log,
                    layered::Layout::Decide,
                )?;
            }
        }
        Mode::Dev { .. } => {
            target_image = DEV_TAG.to_string();
            base_image = DEV_TAG.to_string();
            if !overlay.is_empty() {
                let hash = env_hash.as_deref().expect("dev set the hash");
                target_image = format!("intentic-sandbox-dev-env-{slug}:{}", &hash[..12]);
                ui::stage(
                    UpdateStage::Download,
                    &format!(
                        "building {target_image} — the overlay's tooling on top of {DEV_TAG}…"
                    ),
                );
                build_recipe(
                    &target_image,
                    &slug,
                    &overlay,
                    false,
                    DEV_TAG,
                    &log,
                    layered::Layout::Decide,
                )?;
            }
        }
        Mode::Reshape(_) => {
            // The image the container runs NOW (SANDBOX_IMAGE, stamped by whichever runner made it) and the
            // base it composes against — both replayed as they are, because nothing about the image changes.
            let Some(running) = sandbox_image.clone() else {
                bail!("this sandbox predates the run contract (no SANDBOX_IMAGE on its container) — run `ic sandbox update {slug}` once, then reshape it.");
            };
            target_image = running;
            if base_image.is_empty() {
                base_image = current_base.clone().unwrap_or_else(|| target_image.clone());
            }
            if !docker::image_exists(&target_image) {
                bail!("the image this sandbox runs ({target_image}) is no longer on this machine, so it cannot be recreated as it is — run `ic sandbox update {slug}` first. The sandbox is untouched.");
            }
        }
    }
    if !docker::image_exists(&target_image) {
        bail!(
            "{}",
            ui::explain(
                &format!("{target_image} is not available, and the sandbox is untouched."),
                Some("the download or the environment build failed."),
                Some(&format!("read the log: {}", log.path.display())),
            )
        );
    }

    /* `prepare` stops here, which is the whole of what makes it safe to run at any moment: the container has not been read from since the overlay copy. */
    if reach == Reach::Staged {
        if let Some(announcing) = &announcing {
            announcing.enter(preparing::Phase::Check);
        }
        // What the staged build's first boot would convert, for the update card to show before anyone accepts it.
        let plan = crate::sandbox::preflight::staged_plan(
            &container,
            &slug,
            &target_image,
            &dev_mounts(),
            &log,
        );
        let version = staged::image_version(&target_image);
        /* THE VERSION THIS SANDBOX WENT BACK FROM is never downloaded behind a person's back again; `ic sandbox prepare` by hand still takes it. */
        if auto && version.is_some() && version == saved.rolled_back_from {
            clear_staged(&slug, &container, &mut saved, &standing);
            let skipped = version.as_deref().unwrap_or_default();
            said(
                &format!("skipping {skipped} — this sandbox went back from it. `ic sandbox update {slug}` still takes it by hand."),
                &format!("{skipped} is not downloaded in the background: this sandbox went back from it."),
            );
            ui::later(&[(
                "take it anyway".to_string(),
                format!("ic sandbox update {slug}"),
            )]);
            return Ok(None);
        }
        return record_staged(
            plan.as_deref(),
            version,
            Prepared {
                slug: &slug,
                container: &container,
                channel: &channel,
                image: &target_image,
                base_image: &base_image,
                env_hash: env_hash.as_deref(),
            },
            &saved,
            &log,
        )
        .map(|()| None);
    }

    /* THE SWAP GATE: a checkout rebuild started from the Sandbox page may be told to hold its restart here, with every
    image built and the container not yet touched (swap_gate). Before the pre-flight, so a long hold is followed by a
    check of the data as it is when the restart is let through, not as it was when the build finished. */
    if reach == Reach::Applied && matches!(mode, Mode::Dev { .. }) {
        let gate = std::env::var(SWAP_GATE_ENV)
            .ok()
            .filter(|raw| !raw.is_empty())
            .map(|raw| swap_gate_path(&raw, std::env::var("HOME").ok().as_deref()));
        hold_at_swap_gate(
            gate.as_deref(),
            &|path| path.exists(),
            &mut || std::thread::sleep(SWAP_GATE_POLL),
            &mut |mark| {
                use std::io::Write;
                // allow(terminal-output): a machine mark the rebuild's log is read back by (dev-rebuild-log.ts), not words for a person.
                println!("{mark}");
                let _ = std::io::stdout().flush();
            },
        );
    }

    /* THE LAST MOMENT A "NO" COSTS NOTHING: the image to run is final, and the rollback pin, the swap's record and the cutover are all still ahead. */
    match (reach == Reach::Applied).then_some(preflight) {
        Some(Preflight::Run) => crate::sandbox::preflight::check(
            &container,
            &slug,
            &target_image,
            &dev_mounts(),
            verb,
            // A rollback is the way off a failing version, and a reshape stays on the running one: neither is held
            // to a check its image could not run (preflight.rs IfBroken).
            match mode {
                Mode::Rollback { .. } | Mode::Reshape(_) => {
                    crate::sandbox::preflight::IfBroken::Warn
                }
                Mode::Update { .. } | Mode::Rebuild { .. } | Mode::Dev { .. } => {
                    crate::sandbox::preflight::IfBroken::Stop
                }
            },
            &log,
        )?,
        Some(Preflight::Skip) => ui::stage(
            UpdateStage::Check,
            "skipping the state-conversion pre-flight (--skip-preflight).",
        ),
        // A check changes nothing it would have to convert.
        None => {}
    }

    // ——— Ask the TARGET IMAGE for its own run command: env in, command out. ———
    // What the container has from its image is not replayed (docker.rs given_env_nul).
    let mut env_nul = docker::given_env_nul(&container)?;
    // A container's env is fixed for its life, so REPLAYING it means every allowlisted value is immutable
    // until the owner re-runs the whole connect wizard — a heavy price for changing one string, and an
    // impossible one for values that did not exist when the container was created (WEB_ORIGIN taught us: a
    // sandbox built before the daemon had a CORS allowlist could never gain one). INTENTIC_SET_ENV is the
    // escape hatch — NAME=VALUE per line, PREPENDED because the contract resolves each name to its FIRST
    // occurrence: what the caller asked for beats what the old container carried, and only the allowlist
    // survives, so nothing else in the caller's shell can leak into the container.
    if let Ok(set_env) = std::env::var("INTENTIC_SET_ENV") {
        if !set_env.is_empty() {
            let mut merged: Vec<u8> = Vec::new();
            for line in set_env.lines() {
                merged.extend_from_slice(line.as_bytes());
                merged.push(0);
            }
            merged.extend_from_slice(&env_nul);
            env_nul = merged;
        }
    }
    /* A CONTAINER FROM BEFORE THE SIDE STAMPS IS ADOPTED BY THE SIDE RECREATING IT. A replay carries the old env as it
    was, so a container made before HOST_PLATFORM stayed everyone's for good (audit 2026-10, item 2): two keepers, two
    probation watches. Whatever the old container names is kept; what it does not name is this side's. */
    let stamp = restamp(
        match side::stamp_in(&env_nul) {
            side::Stamp::Side(side) => Some(side),
            _ => None,
        }
        .as_ref(),
        &side::here(),
    );
    if let Some(platform) = &stamp.add_platform {
        env_nul.extend_from_slice(format!("HOST_PLATFORM={platform}").as_bytes());
        env_nul.push(0);
        if reach == Reach::Applied {
            ui::note(&format!(
                "{slug} named no side of this computer; ic on {} keeps it from now on.",
                stamp.side.name()
            ));
        }
    }
    let mut stamped_run = stamp_args(&slug, &stamp);

    // The /agent-auth mount is a mount+env pair: replaying AGENT_AUTH_DIR without its volume would point
    // the daemon at an empty container-local dir, stranding the shared credentials.
    let auth = docker::mount_source(&container, at_rest::AUTH_MOUNT);
    let mut mounts: Vec<String> = Vec::new();
    if let Some(auth) = &auth {
        mounts.push(format!("{auth}:{}", at_rest::AUTH_MOUNT));
    }
    /* THE AT-REST KEY FOLLOWS THE SANDBOX (at_rest.rs): the one its container mounts is replayed, and a sandbox with none
    gets ic's own, made here on the first recreate that applies, unless its owner opted out. An operator's own file is
    taken only for a sandbox that has no key yet: changing a key is a rotation, which needs the old one beside it. */
    let mounted_key = docker::mount_source(&container, at_rest::KEY_MOUNT);
    // A container Docker Compose runs stays Compose's: the replacement inherits its labels (compose.rs), and gets no key
    // its Compose file does not mount (at_rest::choose).
    let compose_labels = compose::labels_of(&container);
    let given = match &mounted_key {
        None => at_rest::host_file(at_rest::HOST_FILE_ENV)?,
        Some(_) => {
            if reach == Reach::Applied
                && std::env::var(at_rest::HOST_FILE_ENV).is_ok_and(|value| !value.is_empty())
            {
                ui::warn(&format!(
                    "{} is not used: {slug} has an at-rest key already. Changing it is a rotation (the ic README says how).",
                    at_rest::HOST_FILE_ENV
                ));
            }
            None
        }
    };
    let key = at_rest::decide(
        &slug,
        Some(&at_rest::Old {
            mounted: mounted_key.as_deref(),
            env: &env_nul,
            compose: compose::owns(&compose_labels),
        }),
        auth.as_deref(),
        given.as_deref(),
    )?;
    at_rest::prepare(&key, &slug, auth.as_deref(), reach == Reach::Applied)?;
    mounts.extend(key.mount()?);
    // Whether the daemon being replaced was given a key, read before this run names one for its successor.
    let key_was_given = at_rest::env_value(&env_nul, at_rest::KEY_ENV).is_some();
    if key.is_on() {
        env_nul = at_rest::with_key_env(&env_nul);
    }
    stamped_run.extend(at_rest::stamp(&key));
    /* A previous key handed to this run (a restore bringing another sandbox's stores in with the key they are encrypted
    with, backup.rs; see run_with_previous_key) replaces the one the container mounts; without one, that one is
    replayed. */
    if let Some(path) = previous_key {
        mounts.push(docker::bind_spec(
            path,
            &format!("{}:ro", at_rest::PREVIOUS_KEY_MOUNT),
        )?);
        env_nul = at_rest::with_previous_key_env(&env_nul);
    } else if let Some(previous) = docker::mount_source(&container, at_rest::PREVIOUS_KEY_MOUNT) {
        mounts.push(format!("{previous}:{}:ro", at_rest::PREVIOUS_KEY_MOUNT));
    }
    mounts.extend(dev_mounts());
    // The sandbox's own Nix store (nix_store.rs), from the first recreate on: an empty volume until it is used.
    mounts.push(crate::sandbox::nix_store::mount(&slug));

    let runtime_lines = runtime_lines(&overlay);
    /* THE OWNER'S OWN DIRECTIVES, the second source beside the overlay's: what the container carries now (SANDBOX_RUNTIME, replayed by every other mode). */
    let carried_runtime = at_rest::env_value(&env_nul, HOST_RUNTIME_ENV).unwrap_or_default();
    /* THE SHAPE SAVED FOR THE NEXT RESTART rides on whichever recreate comes first: an update, a rollback, a rebuild, a restart, or a reshape, whose own ask is laid over it field by field. */
    let target: Option<Shape> = match &mode {
        Mode::Reshape(ask) => Some(
            saved
                .desired
                .clone()
                .unwrap_or_else(|| desired::running(&container))
                .with(ask),
        ),
        _ => saved.desired.clone(),
    };
    if let (Some(waiting), Reach::Applied) = (&saved.desired, reach) {
        ui::stage(
            UpdateStage::Check,
            &format!(
                "applying the shape saved for this restart — {}.",
                waiting.describe()
            ),
        );
    }
    let (host_runtime, seeds) = match &target {
        None => (carried_runtime, Vec::new()),
        Some(shape) => reshape_seeds(&shape.as_ask(), &carried_runtime),
    };
    /* THE SWAP the new container carries (2026-11-05): the target's when this recreate applies a shape, else the one the
    container runs with, which a live reshape may have changed without touching its env (desired::running reads that
    back). Put into the env the contract replays rather than seeded on the probe like the caps: an image whose contract
    lists SANDBOX_SWAP replays it from here and sizes `--memory-swap` by it, and one from before it never sees it, which is
    why `swap_stamp` below puts it on the run line itself when the contract left it off. */
    let carried = target
        .clone()
        .unwrap_or_else(|| desired::running(&container));
    let carried_swap = carried.swap.clone();
    env_nul = shape::with_swap_env(&env_nul, carried_swap.as_deref());
    /* THE CAPS a live reshape moved with `docker update` (2026-12-09, resize.rs), which left the env as the container was
    made: a recreate that applies no shape of its own replays the env, so it is handed the caps the container runs with.
    Only where the override names them, so a container that was never resized replays its env untouched. A recreate
    that applies a shape seeds the caps above, and the seeds win. */
    if target.is_none()
        && crate::sandbox::containment::live_override(&container)
            .is_some_and(crate::sandbox::containment::Live::names_caps)
    {
        env_nul = shape::with_caps_env(&env_nul, &carried);
    }
    // Which asks this host cannot honour — probed via the image (the list lives in the run contract), so
    // the sandbox starts without an optional extra instead of `docker run` refusing the whole launch.
    let probes = if runtime_lines.is_empty() && host_runtime.is_empty() {
        Vec::new()
    } else {
        contract::host_probes(&target_image, &runtime_lines, &host_runtime, &log)
    };
    let unsupported = contract::unsupported_on_this_host(&probes, &target_image);

    // The resolvers the container was created with. The hand-written recreates silently DROPPED these on
    // every swap — a restricted-network sandbox lost its split-horizon config the first time its owner
    // rebuilt it; replaying them through the contract is what fixed that class.
    // `HostConfig` is docker's key, not this repo's vocabulary: under any other name the template errors, the
    // inspect returns None, and the resolvers are dropped exactly as the hand-written recreates used to drop them.
    let dns = docker::inspect(&container, "{{join .HostConfig.Dns \" \"}}")
        .filter(|servers| !servers.is_empty());

    /* What the record's rollback targets become — `previous` first, older builds behind it — decided by identity above; the build being left is pinned under a protected local tag. */
    let new_base_id = docker::image_id(&base_image);
    // A container Docker Compose runs stays Compose's: the replacement inherits its labels (compose.rs).
    stamped_run.extend(compose::carry_args(&compose_labels, &env_nul));
    if reach == Reach::Applied && compose::owns(&compose_labels) {
        ui::note(&format!(
            "Docker Compose runs {slug}{}: the new container stays Compose's, and keeps no parked copy once it is up.",
            compose::working_dir(&compose_labels)
                .map(|dir| format!(" (from {dir})"))
                .unwrap_or_default()
        ));
        if let Some(line) = compose::key_warning(&slug, &key) {
            ui::warn(&line);
        }
    }
    let left_version =
        staged::container_version(&container).or_else(|| saved.current_version.clone());
    // The environment build being left, pinned beside its base so a rollback runs it instead of rebuilding today's recipe.
    let left_running = applied
        .as_ref()
        .map(|applied| applied.image_id.clone())
        .or_else(|| docker::inspect(&container, "{{.Image}}"));
    let left_hash = applied
        .as_ref()
        .and_then(|applied| applied.hash.clone())
        .or_else(|| docker::container_env_value(&container, "SANDBOX_ENVIRONMENT_HASH"));
    let left_recipe = left_hash
        .as_ref()
        .and_then(|_| copied::text(&container, APPROVED_FILE).ok().flatten());
    let left = left_pin(
        old_base_id.as_deref(),
        new_base_id.as_deref(),
        &slug,
        left_version.clone(),
        match (&left_running, &left_hash) {
            (Some(running), Some(hash)) => Some(LeftEnv {
                running,
                hash,
                recipe: left_recipe.as_deref(),
            }),
            _ => None,
        },
    );
    // Every extra build kept is a whole image: on a machine already short of space only `previous` is.
    let max_kept = match checks::check_disk() {
        checks::Outcome::Warn { .. } | checks::Outcome::Fail { .. } => 0,
        _ => record::MAX_KEPT,
    };
    let listed = match &gone_pin {
        Some(gone) => versions::without(&saved, gone),
        None => saved.clone(),
    };
    let (previous, kept, _pushed_off) =
        versions::next_targets(&listed, left.clone(), &base_image, max_kept);
    if reach == Reach::Applied {
        if let (Some(pin), Some(old)) = (left.as_ref(), old_base_id.as_deref()) {
            let pinned = |image: &str, tag: &str| {
                if !docker::ok(&["tag", image, tag]) {
                    log.line(&format!("the way back {tag} could not be pinned"));
                }
            };
            pinned(old, &pin.image);
            if let (Some(env), Some(running)) = (&pin.env_image, &left_running) {
                pinned(running, env);
            }
        }
    }

    let mounts_joined = (!mounts.is_empty()).then(|| mounts.join("\n"));
    let request = RunRequest {
        image: &target_image,
        slug: &slug,
        base_image: &base_image,
        channel: Some(&channel),
        // The daemon's Update card offers exactly what `ic sandbox rollback` will do — the record's own
        // target — never the base tag that was replaced, a name whose meaning the registry moves.
        previous_image: previous.as_ref().map(|pin| pin.image.as_str()),
        environment_hash: env_hash.as_deref(),
        runtime: (!runtime_lines.is_empty()).then_some(runtime_lines.as_str()),
        mounts: mounts_joined.as_deref(),
        dns: dns.as_deref(),
        // Never on a recreate: the seed is a first-boot thing, already consumed on the volume this container
        // keeps, and the daemon guards against replays anyway (workspaceArrivedEmpty).
        definition_b64: None,
    };
    let contract_argv =
        contract::run_command(&request, &env_nul, false, &unsupported, &seeds, &log)?;
    let argv = labels::into_run(
        &contract_argv,
        &[
            stamped_run.clone(),
            shape::swap_stamp(&contract_argv, carried_swap.as_deref()),
        ]
        .concat(),
    );
    /* A check ends here: the image has answered for this shape, and nothing has been pinned, recorded or stopped. */
    if reach == Reach::Checked {
        return Ok(Some(argv));
    }
    crate::sandbox::nix_store::make(&slug);
    // An image from before encryption at rest (2026-10-13) drops the key from its run line: going back to one is allowed,
    // as any rollback is, and the person is told what it costs.
    if key_was_given && !at_rest::passes_key(&argv) {
        ui::warn(&format!(
            "{target_image} is from before encryption at rest: until {slug} is updated again it cannot read the credentials it keeps encrypted (its secrets, connections and AI sign-ins). They stay on its volume, encrypted."
        ));
    }
    // On Intentic OS the host policy may run the sandbox in a microVM (os/policy.rs); elsewhere the line stays as is.
    let argv = crate::os::policy::sandbox_run(argv)?;
    // The run line comes from the image being moved onto; it must put the sandbox back on the storage it has (storage.rs).
    storage::check(&container, &argv)?;

    // Before the cutover, where a failure still leaves the running container alone: a network pruned while
    // this sandbox was stopped would otherwise refuse the replacement after the old one is parked.
    crate::sandbox::ensure_network(&slug)?;

    /* AN UPDATE THAT CHANGES ONLY THE IMAGE'S PER-COMMIT STAGE GOES INTO THE RUNNING CONTAINER (live_apply/update.rs), a
    published one and a checkout's own build alike: its paths are staged inside it here, while it still runs untouched,
    and everything above (the build of record, the pre-flight, the pins) stands as for a swap. Anything else, or
    `--recreate`, recreates it below, with the reason said. */
    let (this, checkout) = match &mode {
        Mode::Dev { .. } => ("build", dev_mounts()),
        _ => ("update", Vec::new()),
    };
    let live = match &mode {
        Mode::Update {
            recreate: false, ..
        }
        | Mode::Dev { recreate: false } => {
            let ask = live_update::Ask {
                slug: &slug,
                container: &container,
                target: &target_image,
                running_id: left_running.as_deref().map(str::trim),
                running_hash: left_hash.as_deref(),
                new_hash: env_hash.as_deref(),
                shape_waiting: saved.desired.is_some(),
                request: &request,
                env_nul: &env_nul,
                unsupported: &unsupported,
                seeds: &seeds,
                new_line: &contract_argv,
                argv: &argv,
                checkout: &checkout,
                log: &log,
            };
            match live_update::prepare(&ask) {
                Ok(ready) => Some(ready),
                Err(why) => {
                    ui::note(&format!(
                        "this {this} recreates the sandbox rather than going into the running one: {why}."
                    ));
                    None
                }
            }
        }
        _ => None,
    };

    // What the owner is told was left and moved onto, and the tunnel the new version is held to (probation.rs).
    let reshaping = matches!(mode, Mode::Reshape(_));
    let target_version = if reshaping {
        left_version.clone()
    } else if prepared {
        saved.staged_version.clone()
    } else {
        staged::image_version(&target_image)
    };
    let left_reach = health::reach_state(&container);
    keep_checkout_build(&target_image, &slug, &log);

    if live.is_some() {
        ui::stage(
            UpdateStage::Swap,
            &format!("updating the running sandbox to {target_image}…"),
        );
    } else {
        ui::stage(
            UpdateStage::Swap,
            &format!("recreating the sandbox from {target_image}…"),
        );
    }
    log.section(&format!("previous container logs ({container})"));
    docker::logs_into(&container, "5000", &log);

    /* The channel record — written BEFORE the swap and before the LAUNCH: a swap that starts and then crash-loops is exactly the case rollback is for, and one that dies halfway is found by the next ic run (probation.rs) through the swap it names. The record as it stood is kept beside it until the swap is settled. */
    let swap = Swap {
        phase: Phase::Cutover,
        at: now_ms(),
        verb: mode.name().to_string(),
        from: left_version
            .clone()
            .or_else(|| docker::inspect(&container, "{{.Config.Image}}")),
        to: target_version
            .clone()
            .or_else(|| Some(target_image.clone())),
        until: None,
        reach: left_reach,
        strikes: 0,
        daemon_start: None,
        container_start_ticks: None,
        daemon_restarts: 0,
        alive: None,
        live: live.is_some(),
    };
    let next_record = ChannelRecord {
        channel: Some(channel.clone()),
        current: Some(base_image.clone()),
        current_version: target_version.clone(),
        previous: previous.as_ref().map(|pin| pin.image.clone()),
        previous_version: previous.as_ref().and_then(|pin| pin.version.clone()),
        previous_env: previous.as_ref().and_then(|pin| pin.env_image.clone()),
        previous_env_hash: previous.as_ref().and_then(|pin| pin.env_hash.clone()),
        kept,
        // Applied by this very recreate, so no longer waiting; a failed swap rewinds the record and gets it back.
        desired: None,
        swap: Some(swap.clone()),
        rolled_back_from: gone_back_from(
            &mode,
            saved.rolled_back_from.as_ref(),
            left_version.as_ref(),
            target_version.as_ref(),
        ),
        // Started by this very recreate, so no longer stopped on purpose or asleep, nor waiting on a sleep's alarm.
        held: false,
        asleep: false,
        wake_at: None,
        alarm_woke_at: None,
        // Reshape reuses the staged image because it does not build one.
        ..(if reshaping {
            saved.clone()
        } else {
            outliving(&saved)
        })
    };
    record::write_before(&slug, &saved)?;
    record::write(&slug, &next_record)?;
    mirror::push(&slug);
    // Says "this cutover is alive" every few seconds until it is settled, so a watch from anywhere leaves it alone.
    let mut heartbeat = probation::Heartbeat::start(&slug, swap.at);
    // Why the sandbox is about to go down, told to it first (intent.rs).
    let (action, mut reason) = intent_of(
        &mode,
        &channel,
        left_version.as_deref(),
        target_version.as_deref(),
    );
    if let Some(ready) = &live {
        reason.push_str(match ready.restart {
            live_update::Restart::Daemon => {
                " Put into the running container: the daemon restarts, everything else keeps running."
            }
            live_update::Restart::Container(_) => {
                " Put into the running container, which restarts: nothing is recreated."
            }
        });
    }
    intent::leave(&container, action, &reason);
    // The turns this cutover cuts are picked up by whichever version boots next, the new one or the old one put back.
    if resume::ask(&container) {
        ui::stage(
            UpdateStage::Swap,
            "the agents' turns this restart cuts are picked up again once the sandbox is back.",
        );
    }

    if let Some(ready) = &live {
        return update_live(
            ready,
            &Live {
                mode: &mode,
                slug: &slug,
                container: &container,
                channel: &channel,
                target_image: &target_image,
                env_hash: env_hash.as_deref(),
                new_base_id: new_base_id.as_deref(),
                swap: &swap,
                next_record: &next_record,
                saved: &saved,
                has_previous: previous.is_some(),
                log: &log,
            },
            &mut heartbeat,
        )
        .map(|()| None);
    }

    let bare = || {
        let all_optional: Vec<String> = probes.iter().map(|probe| probe.token.clone()).collect();
        let asked = contract::run_command(&request, &env_nul, true, &all_optional, &seeds, &log)?;
        let extra = [
            stamped_run.clone(),
            shape::swap_stamp(&asked, carried_swap.as_deref()),
        ]
        .concat();
        let argv = crate::os::policy::sandbox_run(labels::into_run(&asked, &extra))?;
        // The old container is under its parked name by now.
        storage::check(&parked, &argv)?;
        Ok(argv)
    };
    let cut = Cutover {
        slug: &slug,
        container: &container,
        parked: &parked,
        argv: &argv,
        bare: &bare,
        log: &log,
    }
    .put_new();
    match cut {
        Cut::Took => {}
        Cut::Kept(said) => {
            heartbeat.stop();
            rewind_record(&slug, &saved);
            bail!("{said}");
        }
        Cut::Failed { why, said } => {
            heartbeat.stop();
            let restored = restore_parked(&container, &parked, &slug, &saved, &swap, &why, &log);
            bail!(
                "{said}{}",
                restored_line(&restored, matches!(mode, Mode::Dev { .. }), &slug)
            );
        }
    }

    /* Take the "an update is ready for you" offer back, now that the swap is real. */
    if !reshaping {
        staged::withdraw(&container);
    }

    /* PROBATION: the previous version stays parked and ready, and `ic sandbox watch` (run every minute by the machine agent) goes back to it by itself if this one keeps failing. The dogfood loop swaps many times a day onto builds its developer is watching, so it keeps no probation. */
    heartbeat.stop();
    let probation = probation::probation_ms();
    // Nor does a sandbox Compose runs: a parked container still carries Compose's labels, and Compose's next `up` would
    // count it as a second container of the service and might keep it in place of this one (compose.rs). Going back
    // is still there, through the pin the swap recorded.
    let keep_until =
        (probation > 0 && !matches!(mode, Mode::Dev { .. }) && !compose::owns(&compose_labels))
            .then(|| now_ms() + probation);
    let settled = ChannelRecord {
        swap: keep_until.map(|until| Swap {
            phase: Phase::Probation,
            until: Some(until),
            ..swap.clone()
        }),
        ..next_record.clone()
    };
    record::write(&slug, &settled)?;
    if keep_until.is_none() {
        docker::quiet(&["rm", "-f", &parked]);
        record::remove_before(&slug);
        // What this swap pushed off the end of the rollback list: nothing names it any more.
        probation::drop_unnamed_pins(&slug, &saved, &settled);
    }
    mirror::push(&slug);
    outcome::write(
        &container,
        &Outcome {
            result: Kind::Updated,
            verb: mode.name(),
            from: swap.from.as_deref(),
            to: swap.to.as_deref(),
            reason: None,
            log: Some(&log.path),
            keep_until,
        },
    );

    // A page reading an `ic` without events knows the end by "sandbox updated to" and "sandbox rolled back to"
    // (deviceUpdateStages.ts), so those openings are frozen; the indented lines under them continue them.
    let mut footnotes: Vec<(String, String)> = Vec::new();
    match &mode {
        Mode::Rebuild { .. } => {
            ui::done("sandbox rebuilt — the Environment card will show Applied once it reconnects.")
        }
        Mode::Update { .. } => {
            ui::done(&format!(
                "sandbox updated to {target_image} (channel {channel})."
            ));
            // Named on success, not only in the failure paths: a bad build is usually one that STARTS, and
            // the moment to learn the way back is before anyone needs it.
            if previous.is_some() {
                ui::plain(&format!(
                    "          Roll back with: ic sandbox rollback {slug}"
                ));
                footnotes.push(("go back".to_string(), format!("ic sandbox rollback {slug}")));
            }
            // The migration's switch has flipped (engine/choice.rs): an update is the moment the move is offered, and
            // the desktop app reads the line to put it on its card.
            if crate::engine::move_offered() {
                ui::plain("          This PC can now run its sandboxes on Intentic's own engine instead of Docker Desktop: ic engine move --to intentic");
                footnotes.push((
                    "run on Intentic's own engine".to_string(),
                    "ic engine move --to intentic".to_string(),
                ));
                // allow(terminal-output): the offer the desktop app reads off the stream to put it on its card.
                println!(
                    "intentic-offer: {}",
                    serde_json::json!({ "offer": "engine-move", "to": "intentic" })
                );
            }
        }
        Mode::Rollback { .. } => ui::done(&format!(
            "sandbox rolled back to {target_image} — run rollback again to return."
        )),
        Mode::Dev { .. } => ui::done(&format!(
            "sandbox is live on {target_image} — docker logs -f {container}"
        )),
        // What is IN FORCE, read back off the container rather than echoed from the ask: the contract may have
        // bounded a cap to the machine, and a host without the runtime may have dropped the GPU.
        Mode::Reshape(_) => ui::done(&format!(
            "sandbox reshaped — {}. The values live on the sandbox and survive every later update.",
            describe_shape(&container)
        )),
    }
    if let Some(until) = keep_until {
        let left = probation::remaining(until);
        ui::plain(&format!(
            "          The previous version stays parked and ready for {left}: if this one keeps failing, `ic sandbox watch {slug}` (run every minute by the machine agent) puts it back by itself."
        ));
        if ui::is_rich() {
            ui::note(&format!(
                "The previous version stays parked and ready for {left}, and comes back by itself if this one keeps failing."
            ));
        }
    }
    ui::plain(&format!(
        "Logs: docker logs -f {container} (recreate log: {})",
        log.path.display()
    ));
    footnotes.push(("logs".to_string(), format!("docker logs -f {container}")));
    ui::later(&footnotes);
    if ui::is_rich() {
        ui::note(&format!("The log of this run is {}.", log.path.display()));
    }
    Ok(None)
}

/// Refuses a run there is no container to do it on. A recreate that died between parking the old container and starting
/// its replacement leaves the name empty and the sandbox parked: a person's run puts it back rather than sending them to
/// the wizard. A background run has no idea why that was interrupted, so it leaves the machine as it found it and says
/// which command to reach for.
fn stand_up(slug: &str, container: &str, parked: &str, auto: bool) -> Result<()> {
    if is_there(container)? {
        return Ok(());
    }
    if !is_there(parked)? {
        bail!("{}", crate::sandbox::missing(slug));
    }
    if auto {
        bail!(
            "{}",
            ui::explain(
                &format!("{slug} was left set aside by an interrupted update, and a background run does not put it back."),
                None,
                Some(&format!("ic sandbox update {slug}")),
            )
        );
    }
    ui::note("restoring the sandbox an interrupted recreate left parked…");
    if let Err(refusal) = docker::capture(&["rename", parked, container]) {
        bail!(
            "the sandbox an interrupted recreate left parked could not take its name back ({}), so nothing else was changed. It is kept as {parked}: run this again, or put it back by hand with docker rename {parked} {container} && docker start {container}",
            refusal.0
        );
    }
    docker::quiet(&["start", container]);
    Ok(())
}

/// Whether docker holds the container. An engine that does not say ends the flow before anything is changed.
pub(crate) fn is_there(container: &str) -> Result<bool> {
    match docker::container_presence(container) {
        docker::Presence::Exists => Ok(true),
        docker::Presence::Absent => Ok(false),
        docker::Presence::Unknown(why) => bail!("docker did not answer about {container} ({why}), so nothing was changed. Run it again once docker answers."),
    }
}

/// How a cutover ended.
#[derive(Debug, PartialEq)]
enum Cut {
    /// The new version runs, answers, and has committed its state.
    Took,
    /// Nothing was replaced: the old container could not be stopped or set aside.
    Kept(String),
    /// The old container is parked and its replacement did not come up: what the record of it says, and what the person
    /// is told.
    Failed { why: String, said: String },
}

/// What the cutover's own steps need: the names it moves between, the run line, and the one to fall back to.
struct Cutover<'a> {
    slug: &'a str,
    container: &'a str,
    parked: &'a str,
    argv: &'a [String],
    /// The run line without anything the sandbox can do without, asked for only when the first was refused.
    bare: &'a dyn Fn() -> Result<Vec<String>>,
    log: &'a Log,
}

impl Cutover<'_> {
    /// From the running old container to a new one that has committed its state. The old one is PARKED rather than
    /// destroyed: stopped and renamed, and only a replacement that passes its probation earns its removal.
    fn put_new(&self) -> Cut {
        let Cutover {
            container,
            parked,
            log,
            ..
        } = *self;
        docker::quiet(&["rm", "-f", parked]);
        if let Err(refusal) = docker::capture(&["stop", container]) {
            if !stopped_anyway(container) {
                return Cut::Kept(format!(
                    "the sandbox could not be stopped for the swap ({}), so nothing was replaced. Run the same command again once docker answers.",
                    refusal.0
                ));
            }
        }
        // Unparked, the old container still holds the name, and the launch retry below removes whatever holds it.
        if let Err(refusal) = docker::capture(&["rename", container, parked]) {
            let after = match docker::capture(&["start", container]) {
                Ok(_) => "it was started again as it was, and nothing was replaced.".to_string(),
                Err(why) => format!(
                    "it is stopped and could not be started again ({}): docker start {container}",
                    why.0
                ),
            };
            return Cut::Kept(format!(
                "the sandbox could not be set aside for the swap ({}) — {after}",
                refusal.0
            ));
        }
        log.section("run command");
        crate::engine::host_disk::refresh_hints();
        match self.launched() {
            Err(failed) => return failed,
            // What docker said beside the launch it took, and the run line it took: the engine may have dropped the
            // swap bound that line asked for, and said so only in a warning (containment.rs).
            Ok((said, ran)) => {
                crate::sandbox::containment::after_launch(self.slug, &ran, &said);
            }
        }
        ui::stage(
            UpdateStage::Swap,
            "waiting for the sandbox daemon to come up…",
        );
        let answered = match health::wait_answering(container, log, "") {
            Ok(answered) => answered,
            Err(err) => {
                return Cut::Failed {
                    why: "the new version's daemon never answered".to_string(),
                    said: err.0,
                }
            }
        };
        /* A NEW VERSION THAT NEVER COMMITS ITS STATE JOURNAL HAS NOT TAKEN, however well it answers — and the parked container is the way back, so it is only removed after this. */
        if let Err(Fail(why)) = health::wait_ready(container, &answered) {
            log.section(&format!("container logs ({container})"));
            docker::logs_into(container, "500", log);
            let said = format!(
                "{why}\n       As the previous sandbox starts, it restores the files the new version had started converting. The new version's logs are saved to {}.",
                log.path.display()
            );
            return Cut::Failed { why, said };
        }
        Cut::Took
    }

    /// The launch and its second attempt: what docker said beside it, and the run line it took.
    ///
    /// THE PORT THIS CUTOVER JUST FREED IS NOT FREE YET, and that is a race rather than a refusal, so it is waited out.
    /// Then everything the run can lose WITHOUT the sandbox being broken comes off together: the loopback shortcut
    /// (docker refuses the whole launch when its port is already held) and EVERY optional directive, even ones whose
    /// probe passed: a probe answers a question docker answers again at run time, and it can answer differently (an
    /// nvidia runtime registered against a mismatched driver satisfies `docker info` and then fails the container). A
    /// sandbox that comes back saying it has no GPU beats no sandbox.
    fn launched(&self) -> std::result::Result<(String, Vec<String>), Cut> {
        let Cutover { container, log, .. } = *self;
        let mut launched = docker::run_argv(self.argv, log);
        // allow(product-polling): retry after docker refused the port the stopped container held; dockerd frees it on its own time and says so to nobody. PORT_RELEASE_TRIES at most.
        for _ in 0..PORT_RELEASE_TRIES {
            // The last attempt's refusal alone, so a conflict on an earlier attempt cannot keep this true once a later
            // one has failed for some other reason.
            match &launched {
                Err(refusal) if port_still_held(refusal) => {}
                _ => break,
            }
            // The refused attempt leaves a created-but-stopped container holding the name.
            docker::quiet(&["rm", "-f", container]);
            std::thread::sleep(PORT_RELEASE_WAIT);
            launched = docker::run_argv(self.argv, log);
        }
        if let Ok(said) = launched {
            return Ok((said, self.argv.to_vec()));
        }
        docker::quiet(&["rm", "-f", container]);
        let bare = (self.bare)().map_err(|err| Cut::Failed {
            why: err.0.clone(),
            said: err.0,
        })?;
        match docker::run_argv(&bare, log) {
            Err(refusal) => Err(Cut::Failed {
                why: format!("starting the new version failed: {refusal}"),
                said: format!(
                    "starting the recreated sandbox failed (a runtime flag the host rejects, e.g. --privileged or /dev/net/tun?).\n{refusal}\n       The old container's logs and this error are saved to {}.",
                    log.path.display()
                ),
            }),
            Ok(said) => {
                ui::stage(UpdateStage::Swap, "recreated without the local shortcut (its port is taken) — this browser reaches the sandbox over its tunnel.");
                Ok((said, bare))
            }
        }
    }
}

/// Whether a container whose `docker stop` failed is stopped all the same. Two daemons on one sandbox's files is what
/// going on without knowing would come to.
fn stopped_anyway(container: &str) -> bool {
    matches!(docker::container_read(container, "{{.State.Running}}"), Ok(Some(running)) if running == "false")
}

/// What an update put into the running container needs to finish (`update_live`).
struct Live<'a> {
    mode: &'a Mode,
    slug: &'a str,
    container: &'a str,
    channel: &'a str,
    target_image: &'a str,
    env_hash: Option<&'a str>,
    new_base_id: Option<&'a str>,
    swap: &'a Swap,
    next_record: &'a ChannelRecord,
    saved: &'a ChannelRecord,
    has_previous: bool,
    log: &'a Log,
}

/// The cutover of an update that goes into the running container (live_apply/update.rs), in place of parking it and
/// starting a new one, and what a swap does after its new container answered: the probation, the outcome the sandbox
/// is told, the lines the desktop app reads. There is no parked container to keep: the probation watch's way back is a
/// rollback onto the pin this update left, which recreates the container from the previous build.
fn update_live(
    ready: &live_update::Ready,
    live: &Live,
    heartbeat: &mut probation::Heartbeat,
) -> Result<()> {
    let dev = matches!(live.mode, Mode::Dev { .. });
    let Live {
        slug,
        container,
        channel,
        target_image,
        swap,
        log,
        ..
    } = *live;
    let commit = live_update::Commit {
        slug,
        container,
        target: target_image,
        hash: live.env_hash,
        base_id: live.new_base_id,
        at: swap.at,
        log,
    };
    let given_up = |kind: Kind, why: &str| {
        outcome::write(
            container,
            &Outcome {
                result: kind,
                verb: live.mode.name(),
                from: swap.from.as_deref(),
                to: swap.to.as_deref(),
                reason: Some(why),
                log: Some(&log.path),
                keep_until: None,
            },
        );
    };
    match live_update::carry_out(ready, &commit) {
        Ok(()) => {}
        Err(live_update::Failed::Restored(why)) => {
            heartbeat.stop();
            rewind_record(slug, live.saved);
            given_up(Kind::Restored, &why);
            let (new, again) = if dev {
                ("build", format!("pnpm rebuild:sandbox {slug} --recreate"))
            } else {
                ("release", format!("ic sandbox update {slug} --recreate"))
            };
            bail!(
                "{}",
                ui::explain(
                    &format!("{slug} is back on the version it ran: the new {new} did not take."),
                    Some(&why),
                    Some(&format!(
                        "read the log: {}. To recreate the sandbox from the new {new} instead: {again}",
                        log.path.display()
                    )),
                )
            );
        }
        // Both builds run the checkout's compiled trees, so a container made from the earlier one would fail as well.
        Err(live_update::Failed::Silent(why)) if dev => {
            heartbeat.stop();
            rewind_record(slug, live.saved);
            given_up(Kind::Restored, &why);
            bail!(
                "the new build did not come up.{}",
                restored_line(&Restored::Down(why), true, slug)
            );
        }
        Err(live_update::Failed::Silent(why) | live_update::Failed::Broken(why)) => {
            heartbeat.stop();
            // Part old and part new: only a container made from the build it left puts every file right, the way the
            // probation watch goes back.
            probation::settle(slug, live.next_record, false)?;
            let back = run(
                Mode::Rollback { to: None },
                Some(slug.to_string()),
                Preflight::Run,
            );
            if let Ok(after) = record::read(slug) {
                let _ = record::write(
                    slug,
                    &ChannelRecord {
                        rolled_back_from: swap.to.clone(),
                        ..after
                    },
                );
            }
            given_up(Kind::Restored, &why);
            bail!(
                "{}",
                ui::explain(
                    &format!(
                        "The update stopped partway, and {slug} was {} from the version it ran.",
                        if back.is_ok() {
                            "recreated"
                        } else {
                            "to be recreated"
                        }
                    ),
                    Some(&why),
                    Some(&match back {
                        Ok(()) => format!("read the log: {}", log.path.display()),
                        Err(err) => format!(
                            "going back failed too ({}): ic sandbox rollback {slug}. Log: {}",
                            err.0,
                            log.path.display()
                        ),
                    }),
                )
            );
        }
    }
    // The container an earlier swap parked is that swap's way back, whose probation this update ended: a swap would
    // have replaced it with the container it left, and nothing is parked here, so it goes (the watch would otherwise
    // read it as this update's way back; probation.rs `undo` does not, for a live swap).
    docker::quiet(&["rm", "-f", &crate::sandbox::parked_of(live.slug)]);
    staged::withdraw(container);
    heartbeat.stop();
    let probation_ms = probation::probation_ms();
    // As after a swap: the dogfood loop keeps no way back by itself.
    let until = (probation_ms > 0 && !dev).then(|| now_ms() + probation_ms);
    let settled = ChannelRecord {
        swap: until.map(|until| Swap {
            phase: Phase::Probation,
            until: Some(until),
            ..swap.clone()
        }),
        ..live.next_record.clone()
    };
    record::write(slug, &settled)?;
    if until.is_none() {
        record::remove_before(slug);
        probation::drop_unnamed_pins(slug, live.saved, &settled);
    }
    mirror::push(slug);
    outcome::write(
        container,
        &Outcome {
            result: Kind::Updated,
            verb: live.mode.name(),
            from: swap.from.as_deref(),
            to: swap.to.as_deref(),
            reason: None,
            log: Some(&log.path),
            keep_until: None,
        },
    );
    ui::done(&if dev {
        format!("sandbox is live on {target_image} — docker logs -f {container}")
    } else {
        format!("sandbox updated to {target_image} (channel {channel}).")
    });
    ui::plain(&match &ready.restart {
        live_update::Restart::Daemon => "          Put into the running sandbox and only its daemon restarted: the container, its terminals and what runs apart from the daemon kept running.".to_string(),
        live_update::Restart::Container(why) => format!("          Put into the running sandbox, whose container restarted ({why}): nothing was recreated."),
    });
    let mut footnotes: Vec<(String, String)> = Vec::new();
    if live.has_previous && !dev {
        ui::plain(&format!(
            "          Roll back with: ic sandbox rollback {slug}"
        ));
        footnotes.push(("go back".to_string(), format!("ic sandbox rollback {slug}")));
    }
    if let Some(until) = until {
        let left = probation::remaining(until);
        ui::plain(&format!(
            "          For the next {left}, `ic sandbox watch {slug}` (run every minute by the machine agent) goes back to the previous version by itself if this one keeps failing."
        ));
    }
    ui::plain(&format!(
        "Logs: docker logs -f {container} (update log: {})",
        log.path.display()
    ));
    footnotes.push(("logs".to_string(), format!("docker logs -f {container}")));
    ui::later(&footnotes);
    if ui::is_rich() {
        ui::note(&format!("The log of this run is {}.", log.path.display()));
    }
    Ok(())
}

/// One narration line in two wordings: the frozen sentence a log has always carried, and the one a person reads on a
/// screen.
fn said(frozen: &str, rich: &str) {
    ui::note(worded(frozen, rich));
}

fn worded<'a>(frozen: &'a str, rich: &'a str) -> &'a str {
    if ui::is_rich() {
        rich
    } else {
        frozen
    }
}

/// A SWAP STILL ON THE RECORD IS OVER THE MOMENT A PERSON STARTS ANOTHER. One on probation is superseded (its parked
/// container is the one the next cutover removes). One that was interrupted is finished or undone first, the way the
/// watch does it: whether the new version runs is docker's to say, and a record put back to the version before it while
/// the new one runs would name the wrong way back. One still cutting over is another run's, and refused. pub(crate):
/// `ic sandbox connect --replace` parks the container the same way (connect.rs).
pub(crate) fn supersede_swap(slug: &str, saved: ChannelRecord) -> Result<ChannelRecord> {
    let standing = settled_cutover(slug, saved)?;
    if standing.swap.is_none() {
        return Ok(standing);
    }
    probation::settle(slug, &standing, false)
}

/// The record once no cutover is left on it: as it was, or what finishing the interrupted one left.
fn settled_cutover(slug: &str, saved: ChannelRecord) -> Result<ChannelRecord> {
    let cutting = |record: &ChannelRecord| {
        record
            .swap
            .clone()
            .filter(|swap| swap.phase == Phase::Cutover)
    };
    let Some(swap) = cutting(&saved) else {
        return Ok(saved);
    };
    if probation::cutover_in_progress(&swap, now_ms()) {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed.",
                Some(&format!("another ic run is swapping {slug} right now, from another terminal or the other side of this computer.")),
                Some("run the same command again once it has finished."),
            )
        );
    }
    let looked = probation::watch_one(slug)?;
    ui::note(&looked.sentence());
    let after = record::read(slug)?;
    if cutting(&after).is_some() {
        bail!(
            "{}",
            ui::explain(
                &format!("Nothing changed: an earlier swap of {slug} was interrupted, and it could not be finished or undone."),
                Some(&format!(
                    "{}.",
                    looked
                        .reason
                        .as_deref()
                        .unwrap_or("docker did not say where it stands")
                )),
                Some("run the same command again once docker answers."),
            )
        );
    }
    Ok(after)
}

/// An update that has something to install ends the probation of the one before it: its parked container is the one the
/// cutover removes. Not before: an update that finds nothing newer leaves that version watched.
fn end_probation(
    slug: &str,
    saved: ChannelRecord,
    standing: &mut Option<Swap>,
) -> Result<ChannelRecord> {
    let Some(swap) = standing.take() else {
        return Ok(saved);
    };
    let watched = ChannelRecord {
        swap: Some(swap),
        ..saved
    };
    probation::settle(slug, &watched, false)
}

/// Whether `image` is one a prepare for this sandbox leaves: a published image, or this sandbox's environment on one.
/// The record naming it is also kept on the sandbox's own volume, and what an update runs is asked for its run line. Pure.
fn is_prepared_build(slug: &str, image: &str) -> bool {
    is_official(image) || image.starts_with(&format!("intentic-sandbox-env-{slug}:"))
}

/// What of a sandbox's record outlives any image it runs: its report key, what its wakes have been taking, and the owner's
/// network rules. Pure.
fn outliving(saved: &ChannelRecord) -> ChannelRecord {
    ChannelRecord {
        wake_cost: saved.wake_cost,
        report_key: saved.report_key.clone(),
        report_platform: saved.report_platform.clone(),
        egress: saved.egress.clone(),
        ..ChannelRecord::default()
    }
}

/// Why a rollback has nothing to go back to.
fn no_way_back(slug: &str, saved: &ChannelRecord) -> String {
    let targets = saved.targets();
    if let Some(pin) = targets.iter().find(|pin| !is_way_back(&pin.image)) {
        return ui::explain(
            "Nothing changed: the version kept to go back to is not one ic runs.",
            Some(&format!("the record names {}, which is neither a build ic kept here nor a published release.", pin.image)),
            Some(&format!("ic sandbox rollback {slug} --to <version>")),
        );
    }
    if targets.is_empty() {
        format!("nothing to roll back to — this sandbox has not been updated since the rollback record existed.\n       The record is written on every update from now on; {}", record::record_path(slug).display())
    } else {
        "every version kept to go back to was removed from this machine outside ic, and none names a release to download instead — there is nothing to roll back to. The sandbox is untouched.".to_string()
    }
}

/// The overlay's `# intentic:runtime` directive lines, verbatim: what its capabilities ask of the run line. Pure.
pub(crate) fn runtime_lines(overlay: &str) -> String {
    overlay
        .lines()
        .filter(|line| line.starts_with("# intentic:runtime "))
        .collect::<Vec<_>>()
        .join("\n")
}

/// `ic sandbox reshape` — the same image, a different share of this machine. Always a named slug: the verb
/// changes a container's privileges, and "the one sandbox here" is not a thing to guess at for that.
///
/// The ask is laid over the shape saved for the next restart when there is one, else over what runs. An empty ask
/// is allowed only when a shape is saved: it is how that shape is applied NOW, the same as `ic sandbox restart`.
pub fn reshape(slug: String, ask: Ask, preflight: Preflight) -> Result<()> {
    let container = format!("{CONTAINER_PREFIX}{slug}");
    if docker::container_exists(&container) {
        desired::adopt_legacy(&slug, &container)?;
        // An ask that moves neither switch is `shape`'s to apply, which changes the swap, the memory cap and the CPUs in
        // the running sandbox with no restart where it can (desired.rs). Never a loop: what that path hands back here
        // names both switches.
        if !ask.is_empty() && !ask.names_a_switch() {
            return desired::set(slug, ask, desired::When::Now, preflight);
        }
    }
    if ask.is_empty() && record::read(&slug)?.desired.is_none() {
        bail!(
            "{}",
            ui::explain(
                "Nothing changed.",
                Some("the command names no change."),
                Some("give at least one of --memory, --cpus, --privileged, --gpus, --swap."),
            )
        );
    }
    if let Some(shape) = ask_spelling(&ask) {
        shape.check_spelling()?;
    }
    recreate(
        Mode::Reshape(ask),
        Some(slug.clone()),
        Reach::Applied,
        false,
        preflight,
        None,
    )?;
    crate::sandbox::egress::after_start(&slug);
    Ok(())
}

/// The caps and the swap an ask names, as a shape whose spelling can be checked (the switches cannot be misspelled).
fn ask_spelling(ask: &Ask) -> Option<Shape> {
    (ask.memory.is_some() || ask.cpus.is_some() || ask.swap.is_some())
        .then(|| Shape::default().with(ask))
}

/// Ask the image this sandbox runs whether it would start with `shape`, exactly as the restart that applies it
/// will ask: the same env, the same overlay directives, the same probes of this host. Nothing is touched. What a
/// shape saved for later is validated with, so a bad value is refused when it is saved rather than breaking
/// whichever unrelated update happens to restart the sandbox next.
pub fn check_shape(slug: &str, shape: &Shape) -> Result<()> {
    planned_run(slug, shape).map(|_| ())
}

/// The run line a restart onto `shape` would use, as the image this sandbox runs answers it, with nothing touched: the
/// check above, and what a live change of the caps reads `--memory`, `--memory-swap` and `--cpus` off (resize.rs), so
/// docker is updated to exactly what a restart would have given it.
pub fn planned_run(slug: &str, shape: &Shape) -> Result<Vec<String>> {
    recreate(
        Mode::Reshape(shape.as_ask()),
        Some(slug.to_string()),
        Reach::Checked,
        false,
        Preflight::Skip,
        None,
    )?
    .ok_or_else(|| {
        Fail(format!(
            "{slug}'s image answered no run line for its new shape."
        ))
    })
}

/* THE RESHAPE'S PAYLOAD, as pure arithmetic on strings so it can be asserted without a container. */
fn reshape_seeds(ask: &Ask, carried: &str) -> (String, Vec<contract::Seed>) {
    let tokens = apply_switches(carried, ask.privileged, ask.gpus);
    let mut seeds: Vec<contract::Seed> = Vec::new();
    if let Some(memory) = &ask.memory {
        seeds.push(("SANDBOX_MEMORY".to_string(), memory.clone()));
    }
    if let Some(cpus) = &ask.cpus {
        seeds.push(("SANDBOX_CPUS".to_string(), cpus.clone()));
    }
    if ask.privileged.is_some() || ask.gpus.is_some() {
        seeds.push((HOST_RUNTIME_ENV.to_string(), tokens.clone()));
    }
    (tokens, seeds)
}

/// The owner's token list with the two switches applied: `Some(true)` adds the token once, `Some(false)`
/// withdraws it, `None` leaves it. Order is kept, so an unrelated token the owner carries rides on unchanged.
fn apply_switches(carried: &str, privileged: Option<bool>, gpus: Option<bool>) -> String {
    let mut tokens: Vec<String> = carried
        .split_whitespace()
        .map(str::to_string)
        .collect::<Vec<_>>();
    tokens.dedup();
    for (token, switch) in [(PRIVILEGED_TOKEN, privileged), (GPUS_TOKEN, gpus)] {
        match switch {
            Some(true) if !tokens.iter().any(|have| have == token) => {
                tokens.push(token.to_string())
            }
            Some(false) => tokens.retain(|have| have != token),
            _ => {}
        }
    }
    tokens.join(" ")
}

/// The container's share of this machine as docker now enforces it, for the reshape's closing line: the
/// cgroup caps (0 = unbounded) and whether it runs privileged. Read, not echoed — see the caller.
pub(crate) fn describe_shape(container: &str) -> String {
    let field = |format: &str| docker::inspect(container, format).unwrap_or_default();
    let memory = match field("{{.HostConfig.Memory}}").parse::<u64>() {
        Ok(0) | Err(_) => "memory unbounded".to_string(),
        Ok(bytes) => format!("memory {}g", bytes / (1024 * 1024 * 1024)),
    };
    let cpus = match field("{{.HostConfig.NanoCpus}}").parse::<u64>() {
        Ok(0) | Err(_) => "every CPU".to_string(),
        Ok(nanos) => format!("{} CPUs", nanos / 1_000_000_000),
    };
    let privileged = if field("{{.HostConfig.Privileged}}") == "true" {
        "privileged"
    } else {
        "unprivileged"
    };
    format!("{memory}, {cpus}, {privileged}")
}

/* WHAT `prepare` LEAVES BEHIND: a built image, the host record naming it, and the sandbox told about it. */
/// What a prepare built, named the way the record and the marker both need it.
struct Prepared<'a> {
    slug: &'a str,
    container: &'a str,
    channel: &'a str,
    image: &'a str,
    base_image: &'a str,
    env_hash: Option<&'a str>,
}

fn record_staged(
    plan: Option<&str>,
    version: Option<String>,
    what: Prepared<'_>,
    saved: &ChannelRecord,
    log: &Log,
) -> Result<()> {
    record::write(
        what.slug,
        &record::ChannelRecord {
            staged: Some(what.image.to_string()),
            staged_base: docker::image_id(what.base_image),
            staged_env: what.env_hash.map(str::to_string),
            staged_channel: Some(what.channel.to_string()),
            staged_version: version.clone(),
            ..saved.clone()
        },
    )?;
    staged::announce(
        what.container,
        version.as_deref(),
        what.channel,
        what.image,
        plan,
        log,
    );
    match &version {
        Some(version) => ui::note(&format!("{version} is downloaded and built, and your sandbox is still running on the old one.")),
        None => ui::note("the next update is downloaded and built, and your sandbox is still running on the old one."),
    }
    ui::plain(&format!(
        "          Applying it is now a restart of about half a minute: ic sandbox update {}",
        what.slug
    ));
    ui::later(&[(
        "apply it, a restart of about half a minute".to_string(),
        format!("ic sandbox update {}", what.slug),
    )]);
    Ok(())
}

/// Forget a staged update, on both sides at once — the host record and the sandbox's own copy of the fact.
/// Best-effort on the record: this runs where something better has already been decided, and a record that
/// cannot be rewritten must not turn a working update into a failed command.
/// `standing` is the probation the record still names, which `saved` is without.
fn clear_staged(
    slug: &str,
    container: &str,
    saved: &mut record::ChannelRecord,
    standing: &Option<Swap>,
) {
    if saved.staged.is_none() {
        return;
    }
    *saved = saved.without_staged();
    let _ = record::write(
        slug,
        &ChannelRecord {
            swap: standing.clone().or_else(|| saved.swap.clone()),
            ..saved.clone()
        },
    );
    staged::withdraw(container);
}

/// Is what `prepare` left still the right thing to swap onto? Pure, because every clause here is a way for a
/// fast update to hand someone the wrong image, and none of them is observable afterwards:
///
///   • a DIFFERENT CHANNEL was asked for — a `--channel beta` update must not take a stable build
///   • the staged base now COMPOSES A DIFFERENT OVERLAY than the one it was built with (`composed_hash`, the hash
///     of what the staged base composes now, composition.rs): an owner re-approved another recipe, a capability was
///     connected — they get what the new version would compose, not a stale build of it
///   • the sandbox has ALREADY REACHED that base by another route — there is nothing left to apply
///
/// The staged image's own existence is checked by the caller (it needs a daemon); everything else is here.
fn staged_still_fits(
    saved: &record::ChannelRecord,
    channel: &str,
    composed_hash: Option<&str>,
    old_base_id: Option<&str>,
) -> bool {
    saved.staged.is_some()
        && saved.staged_channel.as_deref() == Some(channel)
        && saved.staged_env.as_deref() == composed_hash
        && (saved.staged_base.is_none() || saved.staged_base.as_deref() != old_base_id)
}

/// What a copy of the approved overlay came back with. `Stock` is a sandbox that has no overlay at all — no
/// capability enabled, nothing approved — and staging an empty file for it is right: there is nothing to
/// re-apply. `Lost` is the same empty answer from a sandbox that HAS one, which is not a shape but a fault.
enum Overlay {
    Copied,
    Stock,
    Lost,
}

/* Treating those two alike is what made a dev rebuild able to strip a sandbox in silence: the copy came back with nothing, the flow staged an empty overlay. */
fn overlay_outcome(copied: bool, has_one: bool) -> Overlay {
    match (copied, has_one) {
        (true, _) => Overlay::Copied,
        (false, false) => Overlay::Stock,
        (false, true) => Overlay::Lost,
    }
}

/* Whether the sandbox has an approved overlay ANYWAY, asked two ways because the copy's own answer is the one in doubt. */
fn overlay_exists(container: &str) -> bool {
    docker::exec_ok(container, &["test", "-f", APPROVED_FILE])
        || docker::container_env_value(container, "SANDBOX_ENVIRONMENT_HASH").is_some()
}

/// The dev wrapper's binds of the checkout's compiled trees over the image's baked copies (dev-mounts.mjs), so a
/// daemon edit restarts in seconds instead of a rebuild — newline-separated -v specs, straight through. Read by
/// the launch and by the pre-flight alike: the tree mounted over `/opt/sandbox/dist` is the engine that will
/// run, so it is the engine that has to be asked.
pub(crate) fn dev_mounts() -> Vec<String> {
    std::env::var("INTENTIC_DEV_MOUNTS")
        .map(|mounts| {
            mounts
                .lines()
                .filter(|line| !line.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// The recipe the owner approved, copied out of the sandbox once, and only when it still hashes to `hash`: the copy that
/// was checked is the one built from. It is on the workspace volume, which the sandbox writes, so only what still hashes
/// to what the owner reviewed is ever built.
pub(crate) fn approved_overlay(container: &str, hash: &str) -> Result<String> {
    let unread = |why: String, remedy: &str| {
        Fail(ui::explain(
            "Nothing changed: no approved environment could be read from the sandbox.",
            Some(&why),
            Some(remedy),
        ))
    };
    let dir = tempfile::tempdir()?;
    let dest = dir.path().join("overlay.Dockerfile");
    if let Some(reason) = docker::cp_out(container, APPROVED_FILE, &dest) {
        return Err(unread(
            format!("Docker said: {reason}"),
            "approve the proposal on the Environment card first, or fix what Docker reported.",
        ));
    }
    let again = |err: Fail| {
        unread(
            format!("{}.", err.0),
            "approve the proposal on the Environment card again.",
        )
    };
    let read = copied::bytes(&dest).map_err(again)?;
    let have = sha256_hex(&read);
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
    copied::as_text(read).map_err(again)
}

/// The sandbox's approved recipe; empty for a stock sandbox, which every caller reads as nothing to apply again.
pub(crate) fn approved_recipe(container: &str) -> Result<String> {
    let dir =
        tempfile::tempdir().map_err(|err| Fail(format!("could not stage the overlay: {err}")))?;
    let dest = dir.path().join("overlay.Dockerfile");
    let lost = |why: String| {
        Fail(format!(
            "this sandbox has an approved environment, but its recipe could not be read out of {container}:\n       {why}\n       Recreating now would drop everything the recipe installs, so the sandbox is untouched."
        ))
    };
    let refused = docker::cp_out(container, APPROVED_FILE, &dest);
    let copied = refused.is_none();
    match overlay_outcome(copied, !copied && overlay_exists(container)) {
        Overlay::Copied => copied::bytes(&dest)
            .and_then(copied::as_text)
            .map_err(|err| lost(err.0)),
        Overlay::Stock => Ok(String::new()),
        Overlay::Lost => Err(lost(refused.unwrap_or_default())),
    }
}

/// Stage the sandbox's approved overlay at `dest` for a flow to build from. True when there is one; false for a stock
/// sandbox, whose empty file every caller reads as "nothing to re-apply".
pub(crate) fn stage_overlay(container: &str, dest: &Path) -> Result<bool> {
    let recipe = approved_recipe(container)?;
    std::fs::write(dest, &recipe)
        .map_err(|err| Fail(format!("could not stage the overlay: {err}")))?;
    Ok(!recipe.is_empty())
}

/// The refusal of a recipe whose base is none of those a sandbox may extend (`base_is_allowed`).
pub(crate) fn base_refusal(whose: &str, base: &str, current: Option<&str>) -> String {
    format!(
        "the {whose} overlay must start with FROM {DEFAULT_REGISTRY}:<tag>\n       (or FROM this sandbox's own base, {}); found {base}.",
        current.unwrap_or("<none>")
    )
}

/// Stdin build (`docker build -t <tag> -`), progress live on the terminal and teed into the log, labelled with the
/// id of the base it was built on (identity.rs) so a later update can tell which base this build is, whatever the
/// base's tag names by then, and with ic's own labels naming the sandbox it is for (labels.rs). A `pull` fetches the
/// base first and builds from exactly what was fetched, so the label cannot name a different image than the one under
/// it.
///
/// A failed build is an error. It used to be read off `image_exists` alone, and since the tag is keyed on the recipe,
/// an unchanged recipe's tag still named the RUNNING build: a failed rebuild then swapped onto the old build and said
/// "updated".
/// pub(crate): `ic runner up` builds a parent-shipped overlay through this same door (runner.rs).
pub(crate) fn build_overlay(
    tag: &str,
    slug: &str,
    overlay: &Path,
    pull: bool,
    base: &str,
    log: &Log,
) -> Result<()> {
    let recipe = std::fs::read_to_string(overlay).map_err(|_| {
        Fail(format!(
            "the environment recipe at {} could not be read, so nothing was built.",
            overlay.display()
        ))
    })?;
    build_recipe(tag, slug, &recipe, pull, base, log, layered::Layout::Decide)
}

/// [`build_overlay`] over the recipe's text, laid out as `layout` says rather than as the recipe's weight decides: a live
/// apply builds the way the build the sandbox runs was built, so the new one only adds layers on top of it (layered.rs
/// `running_layout`).
pub(crate) fn build_recipe(
    tag: &str,
    slug: &str,
    recipe: &str,
    pull: bool,
    base: &str,
    log: &Log,
    layout: layered::Layout,
) -> Result<()> {
    if pull {
        let _ = docker::pull(base, log)?;
    }
    if let Err(problem) = crate::engine::ensure_build_tools() {
        bail!(
            "{}",
            ui::explain(
                &format!("Building the environment {tag} needs docker buildx, which could not be installed, so the sandbox is untouched."),
                Some(&problem),
                Some(&format!("read the log: {}", log.path.display())),
            )
        );
    }
    keep_running_build(tag, slug, log)?;
    log.section(&format!("docker build {tag}"));
    /* In layers where the base says how (layered.rs): the recipe on the base's tools stage, the per-commit stage replayed
    on top, so a new daemon leaves the recipe's layers cached. The base's own labels ride along, since FROM its tools
    stage the build inherits none of them. */
    let planned = match layout {
        layered::Layout::Decide => {
            let previous = docker::inspect(&crate::sandbox::container_of(slug), "{{.Image}}");
            layered::plan(recipe, base, previous.as_deref(), pull, log)
        }
        layered::Layout::Whole => None,
        layered::Layout::Layers { below } => layered::plan_below(recipe, base, below, log),
    };
    let (dockerfile, carried) = match planned {
        Some((built, carried)) => {
            ui::note(&format!(
                "building in layers: {} of the recipe's steps on {base}'s tools stage, {} after its daemon.",
                built.below, built.above
            ));
            log.line(&built.dockerfile);
            (built.dockerfile, carried)
        }
        None => (recipe.to_string(), BTreeMap::new()),
    };
    let carried: Vec<String> = carried
        .iter()
        .filter(|(key, _)| key.as_str() != identity::BASE_ID_LABEL)
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    let label = docker::image_id(base).map(|id| format!("{}={id}", identity::BASE_ID_LABEL));
    let ours = labels::here(slug, LabelKind::Environment);
    let mut args: Vec<&str> = vec!["build"];
    for carried in &carried {
        args.extend_from_slice(&["--label", carried]);
    }
    if let Some(label) = label.as_deref() {
        args.extend_from_slice(&["--label", label]);
    }
    args.extend(ours.iter().map(String::as_str));
    // zstd for its new layers where the build compresses them (docker.rs local_image_output says what it saves).
    let output = docker::local_image_output(tag);
    if docker::containerd_image_store() {
        args.extend_from_slice(&["--output", &output, "-"]);
    } else {
        args.extend_from_slice(&["-t", tag, "-"]);
    }
    // A download the network broke is run again from the step that broke (build_retry.rs).
    let built = build_retry::retrying(
        &mut || docker::stream(&args, Some(dockerfile.as_bytes()), docker::Shown::Raw, log),
        &mut |seconds| {
            std::thread::sleep(std::time::Duration::from_secs(seconds));
            log.section(&format!(
                "docker build {tag}, again after a network failure"
            ));
        },
    )?;
    if !built.ok {
        bail!(
            "{}",
            ui::explain(
                &format!("Building the environment {tag} failed, so the sandbox is untouched."),
                None,
                Some(&format!("read the log: {}", log.path.display())),
            )
        );
    }
    Ok(())
}

/* A BUILD MUST NOT TAKE THE RUNNING BUILD WITH IT. The overlay's tag is keyed on the recipe alone, so a `prepare` onto a
new base with an unchanged recipe builds onto the very tag the sandbox runs. With Docker's graph drivers the build being
replaced was left dangling and still answered to its id; on the containerd image store (Docker 29's default, Docker
Desktop's) BuildKit replaces the image record outright: the container runs on, and its image no longer exists to
`docker image inspect`. Its base label and layers went with it, so `identity::running_base` could no longer name the base
it runs, the next background prepare read that as "already current" and dropped the staged update, and every update after
it ended in "no newer sandbox image" while the sandbox sat on the old release; the rollback pin of that build failed with
it (2026-10, a sandbox stuck on 1.338.0 under 1.344.0). So the build a container of this sandbox runs is pinned first,
under the protected tag an update's rollback pin gives it anyway (`rollback_env_tag`): tidy keeps it while a container
runs it or the record names it, and removes it once neither does. */
fn keep_running_build(tag: &str, slug: &str, log: &Log) -> Result<()> {
    let Some(named) = docker::image_id(tag) else {
        return Ok(());
    };
    let mut running: Vec<Option<String>> = [
        crate::sandbox::container_of(slug),
        crate::sandbox::parked_of(slug),
    ]
    .iter()
    .map(|container| docker::inspect(container, "{{.Image}}"))
    .collect();
    // A build a live apply put into one of them is run by it too (live_apply/applied.rs).
    running.extend(
        crate::sandbox::live_apply::applied::kept(slug)?
            .into_iter()
            .map(|applied| Some(applied.image_id)),
    );
    if !runs_build(&named, &running) {
        return Ok(());
    }
    let pin = rollback_env_tag(slug, &named);
    log.section(&format!("docker tag {named} {pin}"));
    docker::quiet(&["tag", &named, &pin]);
    Ok(())
}

/// The same for a sandbox that runs the checkout's image itself, with no recipe on it: its tag is built onto by
/// `pnpm build:sandbox`, which ic has no part in, so the build is pinned as the sandbox moves onto it. Without it the next
/// `ic sandbox dev` could not read what the container was given apart from its image, nor compare the two builds.
fn keep_checkout_build(target_image: &str, slug: &str, log: &Log) {
    if target_image != DEV_TAG {
        return;
    }
    let Some(id) = docker::image_id(DEV_TAG) else {
        return;
    };
    let pin = rollback_env_tag(slug, &id);
    log.section(&format!("docker tag {id} {pin}"));
    docker::quiet(&["tag", &id, &pin]);
}

/// Whether a sandbox whose base could not be named (`identity::running_base` said None) already runs what the channel's
/// tag names now (`pulled`): it runs that very image, or an image its layers show is built on it. Anything short of that
/// proof is NOT current. It used to fall back to "the pull moved nothing", which is no statement about the container at
/// all: once a prepare had pulled the release and its build had taken the running image's record away (see
/// `keep_running_build`), that fallback said "already current" on every run and the sandbox never moved again. Pure.
fn unnamed_base_is_current(running: Option<&str>, pulled: &str, built_on: Option<bool>) -> bool {
    running == Some(pulled) || built_on == Some(true)
}

/// Whether one of a sandbox's containers (`running`, each its image id or None when it does not exist) runs the build
/// `named`. Pure.
fn runs_build(named: &str, running: &[Option<String>]) -> bool {
    running.iter().flatten().any(|image| image == named)
}

/// The overlay a re-basing recreate builds and the hash its container carries, derived together because they have
/// to name the SAME base — the one arm the two modes that move an overlay onto another image share (dev onto
/// DEV_TAG, rollback onto the pinned previous build). The daemon recomposes the approved file from
/// SANDBOX_BASE_IMAGE on every boot and compares that hash with SANDBOX_ENVIRONMENT_HASH, so the hash is the
/// REBASED file's; pinning the pre-rebase bytes leaves a recreate that worked reading as "pending rebuild" forever.
fn rebase_overlay(approved: &str, base: &str) -> (String, String) {
    let rebased = rewrite_from(approved, base);
    (sha256_hex(rebased.as_bytes()), rebased)
}

/// Rewrite the FIRST `FROM` line to `base` — the dev-mode re-base. Only the first, as the sed range did:
/// a multi-stage overlay's later stages keep their own bases.
pub(crate) fn rewrite_from(overlay: &str, base: &str) -> String {
    let mut rewritten = Vec::new();
    let mut replaced = false;
    for line in overlay.lines() {
        if !replaced && line.trim_start().starts_with("FROM ") {
            rewritten.push(format!("FROM {base}"));
            replaced = true;
        } else {
            rewritten.push(line.to_string());
        }
    }
    let mut joined = rewritten.join("\n");
    if overlay.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

/// The image an overlay's FIRST `FROM` names — comments and blank lines skipped, so a Dockerfile that opens
/// with a comment block still reads correctly. None when there is no FROM at all.
/// pub(crate): the runner-up overlay path reads its base the same way (runner.rs).
pub(crate) fn overlay_base(overlay: &str) -> Option<String> {
    overlay
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .find_map(|line| {
            line.strip_prefix("FROM ")
                .map(|rest| rest.split_whitespace().next().unwrap_or("").to_string())
        })
}

/// May an overlay extend this base? Belt-and-braces — the daemon already enforced it at approval — but this
/// is the last check before a build, and the overlay lives on a volume the AGENT can write. Allowed: any
/// OFFICIAL sandbox image, the local dev tag, the exact base this container was created from
/// (SANDBOX_BASE_IMAGE, stamped at `docker run` by whichever runner made it — not a value the agent can
/// reach), or the rollback target the host-side channel record names (the rollback pre-step rewrites the
/// FROM to it, and the record is not agent-writable either). Anything else would let an approved-looking
/// overlay swap the base for an image of its choosing.
pub(crate) fn base_is_allowed(
    base_image: &str,
    current_base: Option<&str>,
    rollback_target: Option<&str>,
) -> bool {
    is_official(base_image)
        || base_image == DEV_TAG
        || current_base == Some(base_image)
        || rollback_target == Some(base_image)
}

/// What a recreate stamps on the container it starts: the platform to add when the old container named none, the
/// environment to carry (the contract's replay drops HOST_ENV, so ic puts it back itself), and the side the result
/// names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Restamp {
    pub(crate) add_platform: Option<String>,
    pub(crate) env: Option<String>,
    pub(crate) side: Side,
}

/// The old container's side kept as it was, and what it lacks filled in from this side: all of it for a container
/// that named no side, the environment alone for one that named this side's platform without it. A container stamped
/// with another platform is never given this side's environment, which would describe a side that does not exist.
/// Pure.
pub(crate) fn restamp(old: Option<&Side>, here: &Side) -> Restamp {
    match old {
        None => Restamp {
            add_platform: Some(here.platform.clone()),
            env: here.env.clone(),
            side: here.clone(),
        },
        Some(old) => {
            let env = old.env.clone().or_else(|| {
                old.platform
                    .eq_ignore_ascii_case(&here.platform)
                    .then(|| here.env.clone())
                    .flatten()
            });
            Restamp {
                add_platform: None,
                env: env.clone(),
                side: Side {
                    platform: old.platform.clone(),
                    env,
                },
            }
        }
    }
}

/// The options a recreate's run line gets beside the contract's: ic's labels for the side it names, and HOST_ENV.
/// A runner stays labelled a runner (`runner up` made it one): every update recreates it, and each used to relabel it a
/// person's sandbox. Pure.
pub(crate) fn stamp_args(slug: &str, stamp: &Restamp) -> Vec<String> {
    let kind = if crate::runner::is_runner(slug) {
        LabelKind::Runner
    } else {
        LabelKind::Sandbox
    };
    let mut extra = labels::args(slug, kind, &stamp.side.wire());
    if let Some(env) = &stamp.env {
        extra.extend(["-e".to_string(), format!("HOST_ENV={env}")]);
    }
    // Stamped afresh on every recreate rather than replayed: a move between engines is a recreate, and the sandbox then
    // runs on the other one (engine::run_stamps: the engine, its slug, the host hint folder).
    extra.extend(crate::engine::run_stamps(slug));
    // The owner's Windows screen, on a PC that has one to give (engine/screen.rs).
    extra.extend(crate::engine::screen::mount_args(slug));
    extra
}

/// The build a swap leaves, as the rollback target it becomes: by IDENTITY, not by name. A stock stable-channel update is
/// :stable → :stable by name while the images differ — exactly the case rollback exists for, and the string comparison
/// this replaced is how every such sandbox once ended up with nothing to roll back to. An unchanged base (a rebuild, a
/// reshape, a re-run of the same update) leaves nothing new to go back to, and an unknowable identity invents nothing:
/// on a first-ever swap the daemon then offers no rollback, honestly. Where it lands in the list is next_targets' call.
fn left_pin(
    old_base_id: Option<&str>,
    new_base_id: Option<&str>,
    slug: &str,
    version: Option<String>,
    env: Option<LeftEnv>,
) -> Option<Pin> {
    match (old_base_id, new_base_id) {
        (Some(old), Some(new)) if old != new => {
            let image = rollback_tag(slug, old);
            let (env_image, env_hash) = env
                .filter(|env| env.running != old)
                .map(|env| {
                    (
                        Some(rollback_env_tag(slug, env.running)),
                        Some(pinned_env_hash(env.hash, env.recipe, &image)),
                    )
                })
                .unwrap_or_default();
            Some(Pin {
                image,
                version,
                env_image,
                env_hash,
            })
        }
        _ => None,
    }
}

/// What the container being left runs on top of its base: the image id it runs, the environment hash it carries, and
/// the approved recipe beside it when that could be read.
struct LeftEnv<'a> {
    running: &'a str,
    hash: &'a str,
    recipe: Option<&'a str>,
}

/// The hash a container running a pinned environment build carries once its base is the pin. The daemon recomposes the
/// approved recipe on the base it is told (SANDBOX_BASE_IMAGE) and compares, so a build whose recipe is still the
/// approved one is stamped with that recipe re-based on the pin, exactly as a rebuilding rollback stamps it. A recipe
/// changed since that build cannot be known, and the hash it ran with stays: the daemon then says, truthfully, that the
/// approved recipe is not what runs. Pure.
fn pinned_env_hash(running_hash: &str, recipe: Option<&str>, pin_base: &str) -> String {
    match recipe {
        Some(recipe) if sha256_hex(recipe.as_bytes()) == running_hash => {
            rebase_overlay(recipe, pin_base).0
        }
        _ => running_hash.to_string(),
    }
}

/// The protected local tag a rollback target is pinned under. The registry's tags MOVE — that is what an
/// update is — and the moment one moves, the image it left becomes dangling: one routine
/// `docker image prune` from deleting the only way back. A tag no other flow writes, per slug (two
/// sandboxes on one daemon must not fight over it), named by the image's own id (re-pinning is idempotent).
fn rollback_tag(slug: &str, image_id: &str) -> String {
    let id = image_id.trim_start_matches("sha256:");
    format!("{PIN_PREFIX}{slug}:{}", &id[..id.len().min(12)])
}

/// The same protected family for the environment build pinned beside a base. By the build's own id, never its
/// `intentic-sandbox-env-<slug>:<recipe>` tag: the next build of the same recipe on a new base takes that tag, and the
/// build left behind is then a dangling image tidy removes.
fn rollback_env_tag(slug: &str, image_id: &str) -> String {
    let id = image_id.trim_start_matches("sha256:");
    format!("{PIN_PREFIX}{slug}:env-{}", &id[..id.len().min(12)])
}

/// What every pin's tag begins with. No other flow writes a tag under it.
const PIN_PREFIX: &str = "intentic-sandbox-rollback-";

/// Whether a rollback may run `image`: one of ic's own pins, a published release, or the checkout's own build. Pure.
///
/// The list of rollback targets is read from the channel record, whose copy on the sandbox's own volume wins when it is
/// newer, and the sandbox is root on that volume. What a rollback runs is asked for its own `docker run` line, so an
/// image of the sandbox's choosing would choose what this computer runs.
pub(crate) fn is_way_back(image: &str) -> bool {
    let pinned = |image: &str| {
        let (slug, tag) = image.strip_prefix(PIN_PREFIX)?.split_once(':')?;
        Some(is_slug(slug) && !tag.is_empty() && !tag.contains(['/', ':']))
    };
    is_official(image) || image == DEV_TAG || pinned(image) == Some(true)
}

/// What putting the parked container back came to.
#[derive(Debug, PartialEq)]
pub(crate) enum Restored {
    /// It is back and its daemon answers.
    Answering,
    /// It is back under its name and its daemon does not come up, and why.
    Down(String),
    /// There was nothing to put back, or it could not take its name back (said where it happened).
    NotPut,
}

/// The sentence that ends a failed swap: where the sandbox stands now, as `restore_parked` found it, and what to do
/// when it is not back. Pure. A dev sandbox's previous container runs the same compiled trees from the checkout as the
/// new one (the dev mounts), so when neither comes up, the code there is what fails, not the image (2026-10-06: a
/// daemon importing a package its image lacked; the restored container crashed on it exactly as the new one had,
/// while this said it was restored).
pub(crate) fn restored_line(restored: &Restored, dev: bool, slug: &str) -> String {
    match restored {
        Restored::Answering => "\n       Your previous sandbox was restored and answers again — the update did not take.".to_string(),
        Restored::Down(why) if dev => format!(
            "\n       Your previous sandbox was put back, but it does not come up either: {why}.\n       Both run the compiled trees from your checkout (the dev mounts), so the code there is what fails, not the image: fix it and run `sh _sandbox/sandbox/scripts/dev-restart.sh {slug}`, or `pnpm rebuild:sandbox {slug}` when it needs a package the image does not have."
        ),
        Restored::Down(why) => format!(
            "\n       Your previous sandbox was put back, but it does not come up either: {why}.\n       `ic sandbox doctor {slug}` checks every layer between here and it."
        ),
        Restored::NotPut => String::new(),
    }
}

/// Put the parked container back under its name: the failed replacement (if any) is removed, the old container returns
/// and starts, and the channel record is rewound to `saved`, since the swap it described did not happen. Then its daemon
/// is waited for, as the new one's was, so what the flow says last is where the sandbox stands. Best-effort on every step:
/// this runs on the failure path, where the one job is to leave the machine as close to "before" as it can reach.
///
/// The record goes back last, once the container runs under its own name: until then it names the cutover, so a run that
/// dies on the way, or a start docker refuses, is taken up from there by the watch, and no later swap takes the parked
/// container for one it may remove.
pub(crate) fn restore_parked(
    container: &str,
    parked: &str,
    slug: &str,
    saved: &ChannelRecord,
    swap: &Swap,
    reason: &str,
    log: &Log,
) -> Restored {
    match docker::container_presence(parked) {
        docker::Presence::Exists => {}
        docker::Presence::Absent => return Restored::NotPut,
        docker::Presence::Unknown(why) => {
            ui::warn(&format!(
                "docker did not answer about {parked} ({why}), so the previous sandbox was not put back. Once docker answers: ic sandbox watch {slug}"
            ));
            return Restored::NotPut;
        }
    }
    docker::quiet(&["rm", "-f", container]);
    // Still parked, it is what the next swap's first step removes, so the way back is said rather than assumed.
    if let Err(refusal) = docker::capture(&["rename", parked, container]) {
        ui::warn(&format!(
            "the previous sandbox is kept as {parked} but could not take its name back ({}).\nRestore it by hand before anything else: docker rename {parked} {container} && docker start {container}",
            refusal.0
        ));
        return Restored::NotPut;
    }
    // Told to the version that is about to run again, since it is the one the owner will be looking at.
    outcome::write(
        container,
        &Outcome {
            result: Kind::Restored,
            verb: &swap.verb,
            from: swap.from.as_deref(),
            to: swap.to.as_deref(),
            reason: Some(reason),
            log: Some(&log.path),
            keep_until: None,
        },
    );
    if let Err(refusal) = docker::capture(&["start", container]) {
        return Restored::Down(format!(
            "docker did not start it ({}), which the next `ic sandbox watch` tries again",
            refusal.0
        ));
    }
    rewind_record(slug, saved);
    ui::stage(
        UpdateStage::Swap,
        "the previous sandbox container was restored; waiting for it to answer…",
    );
    match health::first_answer(container) {
        Ok(_) => Restored::Answering,
        Err(silent) => {
            log.section(&format!("restored container logs ({container})"));
            docker::logs_into(container, "500", log);
            Restored::Down(silent.describe())
        }
    }
}

/// What a recreate tells the sandbox it is about to do, and why: the verb, and the versions it moves between. Pure.
fn intent_of(mode: &Mode, channel: &str, from: Option<&str>, to: Option<&str>) -> (Action, String) {
    let from = from.unwrap_or("the running version");
    let to = to.unwrap_or("the new image");
    match mode {
        Mode::Update { .. } => (
            Action::Update,
            format!("`ic sandbox update`: from {from} to {to} (channel {channel})."),
        ),
        Mode::Rollback { .. } => (
            Action::Swap,
            format!("`ic sandbox rollback`: from {from} back to {to}."),
        ),
        Mode::Rebuild { hash } => (
            Action::Rebuild,
            format!(
                "`ic sandbox rebuild`: the approved environment {} on {to}.",
                hash.get(..12).unwrap_or(hash)
            ),
        ),
        Mode::Dev { .. } => (
            Action::Rebuild,
            format!("`ic sandbox dev`: rebuilt from a checkout, leaving {from}."),
        ),
        Mode::Reshape(ask) => {
            let mut asked: Vec<String> = Vec::new();
            let cap = |value: &Option<String>| match value.as_deref() {
                Some("") => Some("default".to_string()),
                other => other.map(str::to_string),
            };
            if let Some(memory) = cap(&ask.memory) {
                asked.push(format!("memory {memory}"));
            }
            if let Some(cpus) = cap(&ask.cpus) {
                asked.push(format!("cpus {cpus}"));
            }
            let switch = |on: bool| if on { "on" } else { "off" };
            if let Some(on) = ask.privileged {
                asked.push(format!("privileged {}", switch(on)));
            }
            if let Some(on) = ask.gpus {
                asked.push(format!("gpus {}", switch(on)));
            }
            if let Some(swap) = cap(&ask.swap) {
                asked.push(format!("swap {swap}"));
            }
            let what = if asked.is_empty() {
                "the shape saved for its next restart".to_string()
            } else {
                asked.join(", ")
            };
            (
                Action::Reshape,
                format!("`ic sandbox reshape`: recreated on {from} with {what}."),
            )
        }
    }
}

/// Rewind the channel record to what it said before a swap that did not happen, staged and desired keys included: what was
/// waiting for this sandbox before it is still waiting. Best-effort: this runs on the failure path. A record that cannot
/// be written keeps its earlier self beside it, for the next run to go back to.
fn rewind_record(slug: &str, saved: &ChannelRecord) {
    let bare = ChannelRecord {
        written: None,
        ..saved.clone()
    };
    let rewound = if bare != ChannelRecord::default() {
        record::write(slug, saved).is_ok()
    } else {
        // No record existed before this swap — none must exist after its failure.
        let _ = std::fs::remove_file(record::record_path(slug));
        true
    };
    if rewound {
        record::remove_before(slug);
    }
    mirror::push(slug);
}

/// The version a swap leaves the record remembering as gone back from, which an unattended prepare never downloads
/// again (`rolled_back_from`): the version a rollback leaves, as the probation watch's own going back remembers it, so
/// a rollback onto a release tag (which follows the registry again) does not have the very version it fled staged and
/// installed behind the owner's back. A person moving onto the version once gone back from has chosen it again. Pure.
fn gone_back_from(
    mode: &Mode,
    saved: Option<&String>,
    left: Option<&String>,
    target: Option<&String>,
) -> Option<String> {
    let remembered = match mode {
        Mode::Rollback { .. } => left.or(saved),
        _ => saved,
    };
    remembered
        .filter(|given_up| Some(*given_up) != target)
        .cloned()
}

/// Classify unattended updates from run-contract stamps: overlay base when present, otherwise the original image; never guess for unstamped boxes.
/// Rollback pins intentionally skip background downloads until a manual update restores registry tracking.
/// Checkout-built detection matches the dev image tag exactly (including overlays), not every local/non-registry tag.
/// Keep that predicate aligned with DEV_SANDBOX_IMAGE in sandbox-contract policy/overlay-lint.ts.
fn built_from_checkout(current_base: Option<&str>, sandbox_image: Option<&str>) -> bool {
    current_base.or(sandbox_image) == Some(DEV_TAG)
}

/// Whether an image is one of the published sandbox repository's, by its tag. Pure.
pub(crate) fn is_official(image: &str) -> bool {
    image
        .strip_prefix(&format!("{DEFAULT_REGISTRY}:"))
        .is_some_and(|tag| !tag.is_empty())
}

/// Whether an update may move a sandbox built from a checkout onto the published image: when the owner forced it, and
/// always for a runner, whose image is its parent's decision rather than a developer's working tree. Pure.
fn update_leaves_checkout(mode: &Mode, runner: bool) -> bool {
    runner || matches!(mode, Mode::Update { force: true, .. })
}

/// The base an update moves the overlay along: the one its FROM names, or the registry image when the owner forced a
/// sandbox built from a checkout onto the published release (or updated a runner built from one). Without that, the overlay's `FROM intentic-sandbox:dev`
/// was composed and built again, so `--force` either rebuilt on the dev image or, where that image was gone (a runner
/// on another machine, 2026-12-02), failed pulling it from a registry that never had it.
fn update_base(
    overlay_from: Option<String>,
    leaving_checkout: bool,
    registry_image: &str,
) -> String {
    match overlay_from {
        Some(from) if !leaving_checkout => from,
        _ => registry_image.to_string(),
    }
}

/// SANDBOX_IMAGE, for one run. A test's computer has none, whatever the shell its tests run in is set to.
fn image_override() -> Option<String> {
    std::env::var("SANDBOX_IMAGE")
        .ok()
        .filter(|value| !value.is_empty() && !cfg!(test))
}

fn follows_registry(current_base: Option<&str>, sandbox_image: Option<&str>) -> bool {
    current_base.or(sandbox_image).is_some_and(is_official)
}

#[cfg(test)]
mod cutover_tests;
#[cfg(test)]
mod privilege_tests;
#[cfg(test)]
mod tests {
    #[test]
    fn swap_gate_is_silent_without_its_variable() {
        let mut said = Vec::new();
        super::hold_at_swap_gate(None, &|_| true, &mut || panic!("no wait"), &mut |m| {
            said.push(m.to_string())
        });
        assert!(said.is_empty());
    }

    #[test]
    fn swap_gate_lets_an_unheld_swap_straight_through() {
        let mut said = Vec::new();
        let gate = std::path::Path::new("/tmp/gate.hold");
        super::hold_at_swap_gate(
            Some(gate),
            &|_| false,
            &mut || panic!("no wait"),
            &mut |m| said.push(m.to_string()),
        );
        assert_eq!(said, vec!["@intentic-rebuild-swap"]);
    }

    #[test]
    fn swap_gate_holds_until_its_file_goes() {
        let left = std::cell::Cell::new(3);
        let mut pauses = 0;
        let mut said = Vec::new();
        let gate = std::path::Path::new("/tmp/gate.hold");
        super::hold_at_swap_gate(
            Some(gate),
            &|_| left.get() > 0,
            &mut || {
                pauses += 1;
                left.set(left.get() - 1);
            },
            &mut |m| said.push(m.to_string()),
        );
        assert_eq!(
            said,
            vec!["@intentic-rebuild-waiting", "@intentic-rebuild-swap"]
        );
        assert_eq!(pauses, 3);
    }

    #[test]
    fn swap_gate_path_expands_a_quoted_home() {
        assert_eq!(
            super::swap_gate_path("~/.intentic/logs/x.hold", Some("/home/me")),
            std::path::PathBuf::from("/home/me/.intentic/logs/x.hold")
        );
        assert_eq!(
            super::swap_gate_path("/abs/x.hold", Some("/home/me")),
            std::path::PathBuf::from("/abs/x.hold")
        );
    }

    use super::*;

    #[test]
    fn a_rollback_remembers_the_version_it_left_so_no_background_download_brings_it_back() {
        // A rollback onto a release tag (a pruned pin, `--to <version>`) follows the registry again, and the unattended
        // prepare then staged the very version just left for the daemon to install by itself (2026-10 bug hunt).
        let left = "1.3.0".to_string();
        let target = "1.2.0".to_string();
        let rollback = Mode::Rollback { to: None };
        assert_eq!(
            gone_back_from(&rollback, None, Some(&left), Some(&target)),
            Some(left.clone())
        );
        // An update keeps what the record said, and forgets it once that version is chosen again.
        let update = Mode::Update {
            channel: None,
            force: false,
            recreate: false,
        };
        assert_eq!(
            gone_back_from(
                &update,
                Some(&left),
                Some(&target),
                Some(&"1.4.0".to_string())
            ),
            Some(left.clone())
        );
        assert_eq!(
            gone_back_from(&update, Some(&left), Some(&target), Some(&left)),
            None
        );
        // A rollback whose left version could not be named keeps the record's.
        assert_eq!(
            gone_back_from(&rollback, Some(&left), None, Some(&target)),
            Some(left)
        );
    }

    fn saved(current: Option<&str>, previous: Option<&str>) -> record::ChannelRecord {
        record::ChannelRecord {
            channel: Some("stable".to_string()),
            current: current.map(str::to_string),
            previous: previous.map(str::to_string),
            ..record::ChannelRecord::default()
        }
    }

    /// A record with an update prepared for `channel`, built from base id `base` with overlay hash `env`.
    fn prepared(channel: &str, base: &str, env: Option<&str>) -> record::ChannelRecord {
        record::ChannelRecord {
            staged: Some("intentic-sandbox-env-abc:0123456789ab".to_string()),
            staged_base: Some(base.to_string()),
            staged_env: env.map(str::to_string),
            staged_channel: Some(channel.to_string()),
            staged_version: Some("1.4.2".to_string()),
            ..saved(Some("ghcr.io/intentic/sandbox:stable"), None)
        }
    }

    #[test]
    fn a_recreate_keeps_the_side_it_finds_and_stamps_the_one_it_is_missing() {
        let here = Side::new("linux", Some("archlinux"));
        // From before HOST_PLATFORM: the side doing the recreate adopts it.
        let adopted = restamp(None, &here);
        assert_eq!(adopted.add_platform.as_deref(), Some("linux"));
        assert_eq!(adopted.env.as_deref(), Some("archlinux"));
        assert_eq!(adopted.side, here);
        // From before HOST_ENV, on this side's platform: the environment is filled in.
        let platform_only = restamp(Some(&Side::new("linux", None)), &here);
        assert_eq!(platform_only.add_platform, None);
        assert_eq!(platform_only.side.wire(), "linux/archlinux");
        // Another side's, stamped whole: kept exactly, and HOST_ENV put back since the contract drops it.
        let theirs = restamp(Some(&Side::new("linux", Some("ubuntu"))), &here);
        assert_eq!(theirs.env.as_deref(), Some("ubuntu"));
        assert_eq!(theirs.side.wire(), "linux/ubuntu");
        // Another platform without an environment: never given this side's.
        let windows = restamp(Some(&Side::new("windows", None)), &here);
        assert_eq!((windows.add_platform, windows.env), (None, None));
        let args = stamp_args("x", &theirs);
        assert!(args.contains(&"dev.intentic.side=linux/ubuntu".to_string()));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-e", "HOST_ENV=ubuntu"]));
        // The engine is this recreate's own, never the old container's (a move between engines is a recreate).
        assert!(args.windows(2).any(|pair| pair
            == [
                "-e".to_string(),
                format!("HOST_ENGINE={}", crate::engine::stamp())
            ]));
        // Its slug, stamped by this recreate so an update or a move keeps it (the contract replays no such name).
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-e", "HOST_SANDBOX_SLUG=x"]));
        assert!(stamp_args("runner-omen", &theirs)
            .windows(2)
            .any(|pair| pair == ["-e", "HOST_SANDBOX_SLUG=runner-omen"]));
        assert!(
            !stamp_args("x", &restamp(Some(&Side::new("windows", None)), &here))
                .iter()
                .any(|arg| arg.starts_with("HOST_ENV="))
        );
        // A runner recreated (an update) is still labelled a runner, and a person's sandbox a sandbox.
        assert!(args.contains(&"dev.intentic.kind=sandbox".to_string()));
        assert!(
            stamp_args("runner-omen", &theirs).contains(&"dev.intentic.kind=runner".to_string())
        );
    }

    /* THE RESHAPE'S ARITHMETIC. */
    #[test]
    fn switches_edit_only_their_own_token_and_leave_the_rest_of_the_owners_list_alone() {
        assert_eq!(apply_switches("", Some(true), None), "--privileged");
        assert_eq!(
            apply_switches("--privileged", Some(true), None),
            "--privileged"
        );
        assert_eq!(
            apply_switches("--privileged --gpus=all", Some(false), None),
            "--gpus=all"
        );
        assert_eq!(
            apply_switches("--privileged", None, Some(true)),
            "--privileged --gpus=all"
        );
        // A token the owner carries that this binary knows nothing about rides on untouched.
        assert_eq!(
            apply_switches(
                "--device=/dev/net/tun --privileged",
                Some(false),
                Some(true)
            ),
            "--device=/dev/net/tun --gpus=all"
        );
        assert_eq!(apply_switches("--gpus=all", Some(false), Some(false)), "");
        assert_eq!(
            apply_switches("  --privileged   --privileged ", None, None),
            "--privileged"
        );
    }

    /* WHICH LAUNCH FAILURES ARE WORTH WAITING OUT. */
    #[test]
    fn only_a_held_port_is_worth_waiting_out_and_the_address_is_never_matched_on() {
        // Verbatim dockerd, the refusal this whole retry exists for.
        assert!(port_still_held(
            "docker: Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint intentic-sandbox-sandbox-0738cd6b5027 (c3808c38): Bind for 127.0.0.1:29293 failed: port is already allocated"
        ));
        // The same refusal for a different sandbox's port: matched on the message, so no port arithmetic here
        // has to agree with the contract's.
        assert!(port_still_held(
            "Bind for 127.0.0.1:28937 failed: port is already allocated"
        ));
        // The failures the publish-less retry is for — waiting changes none of them.
        assert!(!port_still_held(
            "docker: Error response from daemon: could not select device driver \"\" with capabilities: [[gpu]]"
        ));
        assert!(!port_still_held(
            "docker: Error response from daemon: privileged mode is incompatible with this host"
        ));
        assert!(!port_still_held(""));
    }

    #[test]
    fn a_reshape_seeds_exactly_what_was_asked_and_re_states_the_token_list_only_when_a_switch_moved(
    ) {
        let caps_only = Ask {
            memory: Some("12g".into()),
            cpus: Some(String::new()),
            ..Ask::default()
        };
        let (runtime, seeds) = reshape_seeds(&caps_only, "--gpus=all");
        // The carried list is still what the host is probed about…
        assert_eq!(runtime, "--gpus=all");
        // …but it is NOT re-stated as a seed: it replays off the old container like every other pair.
        assert_eq!(
            seeds,
            vec![
                ("SANDBOX_MEMORY".to_string(), "12g".to_string()),
                ("SANDBOX_CPUS".to_string(), String::new()),
            ]
        );

        let switch = Ask {
            privileged: Some(true),
            ..Ask::default()
        };
        let (runtime, seeds) = reshape_seeds(&switch, "--gpus=all");
        assert_eq!(runtime, "--gpus=all --privileged");
        assert_eq!(
            seeds,
            vec![(
                "SANDBOX_RUNTIME".to_string(),
                "--gpus=all --privileged".to_string()
            )]
        );

        // Withdrawing the last token seeds an EMPTY list, which is the contract's "clear", not "leave it".
        let withdraw = Ask {
            gpus: Some(false),
            ..Ask::default()
        };
        let (runtime, seeds) = reshape_seeds(&withdraw, "--gpus=all");
        assert_eq!(runtime, "");
        assert_eq!(seeds, vec![("SANDBOX_RUNTIME".to_string(), String::new())]);
    }

    #[test]
    fn a_prepared_update_for_this_channel_and_this_recipe_is_taken() {
        // The ordinary case, and the whole point: the pull and the overlay build already happened, so the
        // click is a cutover. `old` is what the container runs now; `new` is what was staged.
        assert!(staged_still_fits(
            &prepared("stable", "sha256:new", Some("deadbeef")),
            "stable",
            Some("deadbeef"),
            Some("sha256:old")
        ));
        // A stock sandbox has no overlay on either side, and absent must match absent.
        assert!(staged_still_fits(
            &prepared("stable", "sha256:new", None),
            "stable",
            None,
            Some("sha256:old")
        ));
    }

    #[test]
    fn a_prepared_update_for_a_different_channel_is_not_this_update() {
        // `ic sandbox update --channel beta` on a sandbox with a stable build staged must fetch beta. Taking
        // the staged one would move the sandbox onto a channel by the name of the one it was asked for.
        assert!(!staged_still_fits(
            &prepared("stable", "sha256:new", None),
            "beta",
            None,
            Some("sha256:old")
        ));
    }

    #[test]
    fn a_recipe_the_owner_has_re_approved_since_invalidates_what_was_staged() {
        /* The staged image bakes the overlay it was built with. */
        assert!(!staged_still_fits(
            &prepared("stable", "sha256:new", Some("deadbeef")),
            "stable",
            Some("cafebabe"),
            Some("sha256:old")
        ));
        // Approved since a STOCK prepare: still not what is staged.
        assert!(!staged_still_fits(
            &prepared("stable", "sha256:new", None),
            "stable",
            Some("cafebabe"),
            Some("sha256:old")
        ));
        // And the reverse — a recipe withdrawn after the prepare.
        assert!(!staged_still_fits(
            &prepared("stable", "sha256:new", Some("deadbeef")),
            "stable",
            None,
            Some("sha256:old")
        ));
    }

    #[test]
    fn a_sandbox_that_already_reached_the_staged_base_has_nothing_to_apply() {
        // Prepared, then updated by some other route (a second machine's flow, a hand-typed command). The
        // container is already on it, so the ordinary path runs and reports "already current" honestly
        // instead of the fast path performing a restart that changes nothing.
        assert!(!staged_still_fits(
            &prepared("stable", "sha256:same", None),
            "stable",
            None,
            Some("sha256:same")
        ));
    }

    #[test]
    fn a_record_with_nothing_staged_never_takes_the_fast_path() {
        assert!(!staged_still_fits(
            &saved(Some("img:1"), None),
            "stable",
            None,
            Some("sha256:old")
        ));
        // A base identity that could not be resolved at prepare time is not a match against the container's:
        // it is an unknown, and an unknown must not be read as "already applied".
        let unknown_base = record::ChannelRecord {
            staged_base: None,
            ..prepared("stable", "sha256:new", None)
        };
        assert!(staged_still_fits(&unknown_base, "stable", None, None));
    }

    #[test]
    fn only_a_sandbox_on_the_official_registry_is_tracked_unattended() {
        // The stock shape: base and image are the same registry ref.
        assert!(follows_registry(
            Some("ghcr.io/intentic/sandbox:stable"),
            Some("ghcr.io/intentic/sandbox:stable")
        ));
        // An overlay build: the image is local, the base it extends is the registry's.
        assert!(follows_registry(
            Some("ghcr.io/intentic/sandbox:stable"),
            Some("intentic-sandbox-env-abc:0123456789ab")
        ));
        // Any channel counts — following beta is still following the registry.
        assert!(follows_registry(
            Some("ghcr.io/intentic/sandbox:beta"),
            None
        ));
    }

    #[test]
    fn a_pinned_dev_or_rolled_back_sandbox_is_left_alone_unattended() {
        // The dev loop: staging :stable here would light an "update ready" card whose click moves a
        // deliberately-local sandbox onto the release it is dogfooding ahead of.
        assert!(!follows_registry(
            Some("intentic-sandbox:dev"),
            Some("intentic-sandbox:dev")
        ));
        // A rollback pin: the owner just fled the current release; the next one is theirs to take by hand.
        assert!(!follows_registry(
            Some("intentic-sandbox-rollback-abc:0123456789ab"),
            None
        ));
        // A custom registry, and a bare tag with no registry at all.
        assert!(!follows_registry(
            Some("registry.example.com/sandbox:v1"),
            None
        ));
        assert!(!follows_registry(None, Some("my-own-build:latest")));
        // Neither stamp: a container older than the run contract — unclassifiable, so untouched.
        assert!(!follows_registry(None, None));
        // The registry name alone, with no tag, names nothing pullable.
        assert!(!follows_registry(Some("ghcr.io/intentic/sandbox:"), None));
    }

    #[test]
    fn only_the_dogfood_base_refuses_a_registry_update() {
        // The dev loop, with and without an overlay of its own: a pull would hand it a published build, and the
        // working tree it came from would be the only way back.
        assert!(built_from_checkout(Some(DEV_TAG), Some(DEV_TAG)));
        assert!(built_from_checkout(
            Some(DEV_TAG),
            Some("intentic-sandbox-dev-env-abc:0123456789ab")
        ));
        // No base stamped at all, the shape of a bare dev run: the image itself answers.
        assert!(built_from_checkout(None, Some(DEV_TAG)));
        // NARROWER THAN follows_registry ON PURPOSE. Both of these are unpublished too, and updating off either is
        // ordinary: a rollback pin is how a rolled-back sandbox rejoins its channel, and a pinned build is a choice
        // of image rather than a checkout.
        assert!(!built_from_checkout(
            Some("intentic-sandbox-rollback-abc:0123456789ab"),
            None
        ));
        assert!(!built_from_checkout(None, Some("my-own-build:latest")));
        assert!(!built_from_checkout(
            Some("ghcr.io/intentic/sandbox:stable"),
            Some("intentic-sandbox-env-abc:0123456789ab")
        ));
        // A container older than the run contract stamps neither, and is left updatable.
        assert!(!built_from_checkout(None, None));
    }

    #[test]
    fn a_forced_update_off_a_checkout_moves_the_overlay_onto_the_registry() {
        let registry = "ghcr.io/intentic/sandbox:stable";
        // --force on a checkout build: the overlay's dev FROM is left behind, or the update rebuilds on (or tries to
        // pull) the very image it was asked to leave.
        assert_eq!(
            update_base(Some(DEV_TAG.to_string()), true, registry),
            registry
        );
        // An ordinary update moves along whatever base the overlay names.
        assert_eq!(
            update_base(
                Some("ghcr.io/intentic/sandbox:beta".to_string()),
                false,
                registry
            ),
            "ghcr.io/intentic/sandbox:beta"
        );
        // No overlay: the registry image either way.
        assert_eq!(update_base(None, false, registry), registry);
        assert_eq!(update_base(None, true, registry), registry);
    }

    #[test]
    fn a_runner_built_from_a_checkout_updates_without_being_forced() {
        let plain = Mode::Update {
            channel: None,
            force: false,
            recreate: false,
        };
        let forced = Mode::Update {
            channel: None,
            force: true,
            recreate: false,
        };
        // A person's dogfood sandbox keeps its guard: only --force leaves the checkout build behind.
        assert!(!update_leaves_checkout(&plain, false));
        assert!(update_leaves_checkout(&forced, false));
        // A runner's image is its parent's call: the Update button and the parent's own update move it.
        assert!(update_leaves_checkout(&plain, true));
    }

    #[test]
    fn a_sandbox_with_nothing_approved_stages_an_empty_overlay_and_carries_on() {
        // The stock shape: no capability enabled, no custom section, no file to copy. Every flow reads the
        // empty overlay as "nothing to re-apply", which is exactly right here.
        assert!(matches!(overlay_outcome(false, false), Overlay::Stock));
    }

    #[test]
    fn a_sandbox_that_has_a_recipe_the_copy_cannot_read_stops_the_flow_instead_of_stripping_it() {
        /* The dev loop's silent downgrade. */
        assert!(matches!(overlay_outcome(false, true), Overlay::Lost));
    }

    #[test]
    fn a_copy_that_lands_is_built_without_a_second_opinion() {
        // The evidence is only ever gathered for a copy that failed, so both answers must build the same
        // thing: an approved-but-never-built overlay carries no stamp yet, and that FIRST rebuild after an
        // approval is the one that must work.
        assert!(matches!(overlay_outcome(true, false), Overlay::Copied));
        assert!(matches!(overlay_outcome(true, true), Overlay::Copied));
    }

    /// What `previous` becomes after a swap whose bases resolved to these identities.
    fn previous_after(
        saved: &record::ChannelRecord,
        old: Option<&str>,
        new: Option<&str>,
        target: &str,
    ) -> Option<String> {
        let (previous, _, _) = versions::next_targets(
            saved,
            left_pin(old, new, "abc", None, None),
            target,
            record::MAX_KEPT,
        );
        previous.map(|pin| pin.image)
    }

    #[test]
    fn a_stock_stable_update_pins_the_replaced_image_even_though_the_names_match() {
        // :stable → :stable is string-equal on every stock update; only the ids know the image moved. The
        // string comparison this replaced recorded nothing here — every stock sandbox had no way back.
        assert_eq!(
            previous_after(
                &saved(None, None),
                Some("sha256:0123456789abcdef"),
                Some("sha256:fedcba9876543210"),
                "ghcr.io/intentic/sandbox:stable"
            )
            .as_deref(),
            Some("intentic-sandbox-rollback-abc:0123456789ab")
        );
    }

    #[test]
    fn a_rollback_pins_the_build_being_left_so_pressing_it_twice_returns_forward() {
        // Rolling back from bad build (id f…) onto the pinned good one (id 0…): `previous` becomes the
        // image being LEFT, so the next rollback goes forward again.
        assert_eq!(
            previous_after(
                &saved(
                    Some("ghcr.io/intentic/sandbox:stable"),
                    Some("intentic-sandbox-rollback-abc:0123456789ab")
                ),
                Some("sha256:fedcba9876543210"),
                Some("sha256:0123456789abcdef"),
                "intentic-sandbox-rollback-abc:0123456789ab"
            )
            .as_deref(),
            Some("intentic-sandbox-rollback-abc:fedcba987654")
        );
    }

    #[test]
    fn a_swap_that_does_not_move_the_base_leaves_the_rollback_target_alone() {
        // A rebuild (same base, new overlay) must not overwrite `previous` with the image we are already on.
        assert_eq!(
            previous_after(
                &saved(
                    Some("img:2"),
                    Some("intentic-sandbox-rollback-abc:0123456789ab")
                ),
                Some("sha256:aaaa"),
                Some("sha256:aaaa"),
                "img:2"
            )
            .as_deref(),
            Some("intentic-sandbox-rollback-abc:0123456789ab")
        );
    }

    #[test]
    fn an_unknowable_identity_keeps_the_target_rather_than_inventing_one() {
        // First-ever swap, nothing known: no target is recorded, and the daemon offers no rollback, honestly.
        assert_eq!(
            previous_after(&saved(None, None), None, Some("sha256:bbbb"), "img:new"),
            None
        );
        // A target already on record survives a swap whose identities cannot be resolved.
        assert_eq!(
            previous_after(&saved(Some("img:2"), Some("pin:1")), None, None, "img:new").as_deref(),
            Some("pin:1")
        );
    }

    #[test]
    fn the_pin_is_per_slug_and_named_by_the_images_own_id() {
        assert_eq!(
            rollback_tag("abc", "sha256:0123456789abcdef0123"),
            "intentic-sandbox-rollback-abc:0123456789ab"
        );
        // Docker prints ids both prefixed and bare — both pin to the same tag.
        assert_eq!(
            rollback_tag("abc", "0123456789abcdef0123"),
            "intentic-sandbox-rollback-abc:0123456789ab"
        );
        // A short id is not sliced past its end.
        assert_eq!(
            rollback_tag("a", "sha256:abc"),
            "intentic-sandbox-rollback-a:abc"
        );
    }

    #[test]
    fn the_environment_build_being_left_is_pinned_beside_its_base_by_its_own_id() {
        let recipe =
            "# Composed\n\nFROM ghcr.io/intentic/sandbox:stable\n\nRUN apt-get install -y jq\n";
        let applied = sha256_hex(recipe.as_bytes());
        let pin = left_pin(
            Some("sha256:0123456789abcdef"),
            Some("sha256:fedcba9876543210"),
            "abc",
            Some("1.2.0".to_string()),
            Some(LeftEnv {
                running: "sha256:aaaabbbbccccdddd",
                hash: &applied,
                recipe: Some(recipe),
            }),
        )
        .expect("a moved base leaves a pin");
        assert_eq!(pin.image, "intentic-sandbox-rollback-abc:0123456789ab");
        assert_eq!(
            pin.env_image.as_deref(),
            Some("intentic-sandbox-rollback-abc:env-aaaabbbbcccc")
        );
        // Stamped as the approved recipe re-based on the pin, which is what the daemon composes once it runs there.
        let rebased = rebase_overlay(recipe, "intentic-sandbox-rollback-abc:0123456789ab").0;
        assert_eq!(pin.env_hash.as_deref(), Some(rebased.as_str()));
        assert_ne!(rebased, applied);
    }

    #[test]
    fn a_recipe_changed_since_the_build_keeps_the_hash_it_ran_with_and_a_stock_sandbox_pins_no_environment(
    ) {
        assert_eq!(
            pinned_env_hash("ran-with", Some("FROM x\nRUN newer\n"), "pin:1"),
            "ran-with"
        );
        assert_eq!(pinned_env_hash("ran-with", None, "pin:1"), "ran-with");
        // A stock container runs its base itself: nothing beside it to pin.
        let stock = left_pin(
            Some("sha256:0123456789abcdef"),
            Some("sha256:fedcba9876543210"),
            "abc",
            None,
            Some(LeftEnv {
                running: "sha256:0123456789abcdef",
                hash: "h",
                recipe: None,
            }),
        )
        .expect("a moved base leaves a pin");
        assert_eq!((stock.env_image, stock.env_hash), (None, None));
        assert_eq!(
            left_pin(Some("sha256:0123"), Some("sha256:4567"), "abc", None, None)
                .and_then(|pin| pin.env_image),
            None
        );
    }

    #[test]
    fn a_rollback_onto_a_pinned_environment_build_leaves_one_too_so_pressing_it_twice_goes_forward()
    {
        // On c's environment build (base f…), going back to b's pinned pair: c's pair becomes `previous`, its
        // environment build named by its own id, so the next rollback runs it again rather than rebuilding.
        let left = left_pin(
            Some("sha256:fedcba9876543210"),
            Some("sha256:0123456789abcdef"),
            "abc",
            Some("1.3.0".to_string()),
            Some(LeftEnv {
                running: "sha256:cccc00000000ffff",
                hash: "hash-c",
                recipe: None,
            }),
        );
        let saved = record::ChannelRecord {
            current: Some("ghcr.io/intentic/sandbox:stable".to_string()),
            ..record::ChannelRecord::default()
        }
        .with_previous(Some(&Pin {
            image: "intentic-sandbox-rollback-abc:0123456789ab".to_string(),
            version: Some("1.2.0".to_string()),
            env_image: Some("intentic-sandbox-rollback-abc:env-bbbb00000000".to_string()),
            env_hash: Some("hash-b".to_string()),
        }));
        let (previous, _, _) = versions::next_targets(
            &saved,
            left,
            "intentic-sandbox-rollback-abc:0123456789ab",
            record::MAX_KEPT,
        );
        let previous = previous.expect("the build being left is the way forward");
        assert_eq!(previous.image, "intentic-sandbox-rollback-abc:fedcba987654");
        assert_eq!(
            previous.env_image.as_deref(),
            Some("intentic-sandbox-rollback-abc:env-cccc00000000")
        );
        assert_eq!(previous.env_hash.as_deref(), Some("hash-c"));
    }

    #[test]
    fn the_overlay_base_is_the_first_from_past_any_comments() {
        assert_eq!(
            overlay_base(
                "# a note\n\nFROM ghcr.io/intentic/sandbox:stable\nRUN apt-get install -y jq\n"
            )
            .as_deref(),
            Some("ghcr.io/intentic/sandbox:stable")
        );
        // `FROM x AS builder` names x, not the stage alias.
        assert_eq!(
            overlay_base("FROM ghcr.io/intentic/sandbox:1.2.3 AS base\n").as_deref(),
            Some("ghcr.io/intentic/sandbox:1.2.3")
        );
        // A commented-out FROM is not a FROM.
        assert_eq!(overlay_base("# FROM evil:latest\nRUN true\n"), None);
        assert_eq!(overlay_base(""), None);
    }

    #[test]
    fn an_overlay_may_only_extend_an_official_base_the_dev_tag_or_its_own() {
        // Official releases, any tag.
        assert!(base_is_allowed(
            "ghcr.io/intentic/sandbox:stable",
            None,
            None
        ));
        assert!(base_is_allowed(
            "ghcr.io/intentic/sandbox:1.2.3",
            None,
            None
        ));
        // The dogfood tag, so the dev loop and the rebuild loop are not mutually exclusive.
        assert!(base_is_allowed(DEV_TAG, None, None));
        // This container's own stamped base — the case that lets an already-extended sandbox rebuild.
        assert!(base_is_allowed(
            "intentic-sandbox-env-abc:0123456789ab",
            Some("intentic-sandbox-env-abc:0123456789ab"),
            None
        ));
    }

    #[test]
    fn the_rollback_pin_is_an_allowed_base_only_when_the_host_record_names_it() {
        // The rollback pre-step rewrites the FROM to the record's target; the record is host-side, so the
        // rewritten base is trusted — but only during a rollback that actually named it.
        assert!(base_is_allowed(
            "intentic-sandbox-rollback-abc:0123456789ab",
            None,
            Some("intentic-sandbox-rollback-abc:0123456789ab")
        ));
        assert!(!base_is_allowed(
            "intentic-sandbox-rollback-abc:0123456789ab",
            None,
            None
        ));
    }

    #[test]
    fn an_overlay_may_not_swap_the_base_for_an_image_of_its_choosing() {
        // The whole point of the check: the overlay lives on a volume the AGENT can write.
        assert!(!base_is_allowed("alpine:latest", None, None));
        assert!(!base_is_allowed(
            "evil.example.com/backdoor:latest",
            Some("ghcr.io/intentic/sandbox:stable"),
            None
        ));
        // A tagless official reference is refused rather than resolving to :latest.
        assert!(!base_is_allowed("ghcr.io/intentic/sandbox", None, None));
        assert!(!base_is_allowed("ghcr.io/intentic/sandbox:", None, None));
        // Near-misses on the registry path must not pass as official.
        assert!(!base_is_allowed(
            "ghcr.io/intentic/sandbox-evil:stable",
            None,
            None
        ));
        assert!(!base_is_allowed(
            "ghcr.io/notintentic/sandbox:stable",
            None,
            None
        ));
        // A different sandbox's env image is not this one's base.
        assert!(!base_is_allowed(
            "intentic-sandbox-env-other:abc",
            Some("intentic-sandbox-env-mine:abc"),
            None
        ));
    }

    #[test]
    fn rewrites_only_the_first_from() {
        let overlay = "# comment\nFROM ghcr.io/intentic/sandbox:stable\nRUN apt-get install -y jq\nFROM scratch AS second\n";
        let rewritten = rewrite_from(overlay, "intentic-sandbox:dev");
        assert!(rewritten.contains("FROM intentic-sandbox:dev\n"));
        assert!(rewritten.contains("FROM scratch AS second"));
        assert!(rewritten.ends_with('\n'));
    }

    /// Both modes that move an overlay onto another image, since the hash each stamps is the one the daemon will
    /// recompute from the base it left the container on — not the bytes it was handed.
    #[test]
    fn a_rebase_pins_the_hash_of_the_overlay_as_the_new_base_leaves_it() {
        let approved = "# Composed\n\nFROM ghcr.io/intentic/sandbox:stable\n\nRUN npm install -g posthog-cli\n";
        for base in [DEV_TAG, "intentic-sandbox-prev-demo:0e2a1f"] {
            let (hash, rebased) = rebase_overlay(approved, base);
            assert_eq!(overlay_base(&rebased).as_deref(), Some(base));
            assert_eq!(hash, sha256_hex(rebased.as_bytes()));
            assert_ne!(hash, sha256_hex(approved.as_bytes()));
        }

        // Every sandbox the app offers the checkout rebuild on already sits on the dev base (the daemon gates that
        // button on it), so there the rebase is the identity and the two hashes cannot disagree.
        let (hash, rebased) = rebase_overlay(approved, DEV_TAG);
        let again = rebase_overlay(&rebased, DEV_TAG);
        assert_eq!(again.0, hash);
        assert_eq!(again.1, rebased);
    }

    #[test]
    fn a_failed_swap_ends_on_where_the_sandbox_stands_not_where_it_was_meant_to() {
        assert_eq!(
            restored_line(&Restored::Answering, false, "abc"),
            "\n       Your previous sandbox was restored and answers again — the update did not take."
        );
        // The restored container down too, named with the reason the wait found.
        let why = "its daemon keeps crashing: netd restarted it 3 times in the last ten minutes, each time after Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'ssh2'";
        let line = restored_line(&Restored::Down(why.to_string()), false, "abc");
        assert!(
            line.contains(&format!("does not come up either: {why}.")),
            "{line}"
        );
        assert!(line.contains("`ic sandbox doctor abc`"), "{line}");
        assert!(!line.contains("restored and answers"), "{line}");
        // A dev sandbox's previous container runs the same checkout code: the code is named, with both ways out.
        let dev = restored_line(&Restored::Down(why.to_string()), true, "abc");
        assert!(
            dev.contains("the compiled trees from your checkout"),
            "{dev}"
        );
        assert!(
            dev.contains("`sh _sandbox/sandbox/scripts/dev-restart.sh abc`"),
            "{dev}"
        );
        assert!(dev.contains("`pnpm rebuild:sandbox abc`"), "{dev}");
        // Nothing to put back says nothing more: where it could not, the restore said so itself.
        assert_eq!(restored_line(&Restored::NotPut, true, "abc"), "");
    }

    #[test]
    fn the_sandbox_is_told_which_verb_moves_it_and_between_which_versions() {
        let update = Mode::Update {
            channel: None,
            force: false,
            recreate: false,
        };
        assert_eq!(
            intent_of(&update, "stable", Some("1.315.0"), Some("1.316.0")),
            (
                Action::Update,
                "`ic sandbox update`: from 1.315.0 to 1.316.0 (channel stable).".to_string()
            )
        );
        let (action, said) = intent_of(
            &Mode::Rollback { to: None },
            "stable",
            Some("1.316.0"),
            None,
        );
        assert_eq!(action, Action::Swap);
        assert_eq!(
            said,
            "`ic sandbox rollback`: from 1.316.0 back to the new image."
        );
        let reshape = Mode::Reshape(Ask {
            memory: Some("12g".to_string()),
            cpus: Some(String::new()),
            ..Ask::default()
        });
        let (action, said) = intent_of(&reshape, "stable", Some("1.316.0"), Some("1.316.0"));
        assert_eq!(action, Action::Reshape);
        assert_eq!(
            said,
            "`ic sandbox reshape`: recreated on 1.316.0 with memory 12g, cpus default."
        );
        let (action, said) = intent_of(
            &Mode::Rebuild {
                hash: "0123456789abcdef".to_string(),
            },
            "stable",
            None,
            Some("1.316.0"),
        );
        assert_eq!(action, Action::Rebuild);
        assert!(said.contains("0123456789ab on 1.316.0"), "{said}");
    }

    /* A sandbox stuck on 1.338.0 under 1.344.0 (2026-10): a prepare rebuilt its overlay's tag on the new base, the
    containerd image store took the running build's record with it, and "the pull moved nothing" was read as "already
    current" on every update after that. */
    #[test]
    fn a_base_that_cannot_be_named_is_current_only_on_proof() {
        let pulled = "sha256:new";
        // The running image IS the tag's, or its layers show it is built on it.
        assert!(unnamed_base_is_current(Some(pulled), pulled, None));
        assert!(unnamed_base_is_current(
            Some("sha256:overlay"),
            pulled,
            Some(true)
        ));
        // Built on something else, an image that cannot be inspected any more, or a container that cannot be read:
        // not current, whatever the pull said.
        assert!(!unnamed_base_is_current(
            Some("sha256:overlay"),
            pulled,
            Some(false)
        ));
        assert!(!unnamed_base_is_current(Some("sha256:gone"), pulled, None));
        assert!(!unnamed_base_is_current(None, pulled, None));
    }

    #[test]
    fn the_build_a_sandbox_container_runs_is_pinned_before_its_tag_is_rebuilt() {
        let named = "sha256:694100c0598c0000";
        // The live container, or the one a swap parked, runs what the tag names: that build is kept.
        assert!(runs_build(named, &[Some(named.to_string()), None]));
        assert!(runs_build(
            named,
            &[Some("sha256:other".to_string()), Some(named.to_string())]
        ));
        // A tag naming a build no container of this sandbox runs is the build's own business.
        assert!(!runs_build(
            named,
            &[Some("sha256:other".to_string()), None]
        ));
        assert!(!runs_build(named, &[None, None]));
        // Under the very tag an update's rollback pin gives it, which tidy already knows as a pin of this sandbox.
        let pin = rollback_env_tag("sandbox-0c785df85d3a", named);
        assert_eq!(
            pin,
            "intentic-sandbox-rollback-sandbox-0c785df85d3a:env-694100c0598c"
        );
        assert_eq!(
            crate::sandbox::tidy::owner_of(&pin),
            Some(("sandbox-0c785df85d3a".to_string(), true))
        );
    }
}
