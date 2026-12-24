use crate::docker;
use crate::logfile::Log;
use crate::sandbox::{identity, recreate};
use crate::ui;
use crate::util::{bail, Result};

/* THE RUN CONTRACT STAYS WITH THE IMAGE — this module is a caller, never an author. Whose word a run line is, for an
image a sandbox's own recipe built, is `author`'s to say. */

pub struct RunRequest<'a> {
    pub image: &'a str,
    pub slug: &'a str,
    pub base_image: &'a str,
    pub channel: Option<&'a str>,
    pub previous_image: Option<&'a str>,
    pub environment_hash: Option<&'a str>,
    /// The overlay's `# intentic:runtime` directive lines, verbatim — validated inside the image.
    pub runtime: Option<&'a str>,
    /// Extra -v specs, newline-separated (the /agent-auth replay, dev compiled-tree binds).
    pub mounts: Option<&'a str>,
    /// Resolvers, space-separated (fresh public resolvers dodge negatively-cached tunnel NXDOMAINs).
    pub dns: Option<&'a str>,
    /// A sandbox definition (sandbox.toml), base64 in one line: the image emits it as
    /// SANDBOX_DEFINITION_SEED and the daemon seeds an empty workspace from it on first boot. Base64 because
    /// this argv is quoted into logs, and a raw multi-line TOML there is noise pretending to be structure.
    pub definition_b64: Option<&'a str>,
}

/// One of the owner's standing asks, handed to the probe once (see `run_command_argv`). An EMPTY value is an
/// instruction too: it clears the ask, back to whatever the contract derives — the shape `ic sandbox reshape
/// … default` produces and nothing else does.
pub type Seed = (String, String);

/// The `docker run … sandbox run-command …` argv that ASKS the image for its run command. Split from the
/// call below so it can be asserted without a docker daemon: this is the highest-risk, least-observable
/// logic in the binary — every flag here decides something about the container that is then invisible
/// (a dropped `--environment-hash` produces a sandbox that boots, serves, and reports its overlay as not
/// applied; a dropped `--dns` silently strips a restricted network's resolvers).
fn run_command_argv(
    request: &RunRequest,
    no_local_publish: bool,
    unsupported: &[String],
    seeds: &[Seed],
) -> Vec<String> {
    run_command_argv_as(request, no_local_publish, unsupported, seeds, "json", &[])
}

/// The same question in another `--format`, with the flags only that format reads after it (`compose_command`).
fn run_command_argv_as(
    request: &RunRequest,
    no_local_publish: bool,
    unsupported: &[String],
    seeds: &[Seed],
    format: &str,
    format_flags: &[String],
) -> Vec<String> {
    let mut args: Vec<String> = ["run", "-i", "--rm"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    /* One-time seeds pass owner limits and directives to the probe. */
    for (name, value) in seeds {
        args.push("-e".to_string());
        args.push(format!("{name}={value}"));
    }
    args.extend(
        [
            "--entrypoint",
            "intentic",
            request.image,
            "sandbox",
            "run-command",
        ]
        .iter()
        .map(|s| s.to_string()),
    );
    let mut flag = |name: &str, value: &str| {
        args.push(name.to_string());
        args.push(value.to_string());
    };
    flag("--slug", request.slug);
    flag("--image", request.image);
    flag("--base-image", request.base_image);
    if let Some(channel) = request.channel {
        flag("--channel", channel);
    }
    if let Some(previous) = request.previous_image {
        flag("--previous-image", previous);
    }
    if let Some(hash) = request.environment_hash {
        flag("--environment-hash", hash);
    }
    if let Some(runtime) = request.runtime {
        flag("--runtime", runtime);
    }
    if let Some(mounts) = request.mounts {
        flag("--mounts", mounts);
    }
    if let Some(dns) = request.dns {
        flag("--dns", dns);
    }
    if let Some(definition) = request.definition_b64 {
        flag("--definition-b64", definition);
    }
    args.push("--format".to_string());
    args.push(format.to_string());
    args.extend(format_flags.iter().cloned());
    if no_local_publish {
        args.push("--no-local-publish".to_string());
    }
    // `--unsupported=…` attached, omitted when empty: its values ARE docker flags, and a CLI reading
    // `--unsupported --gpus=all` sees an unknown flag rather than a value.
    if !unsupported.is_empty() {
        args.push(format!("--unsupported={}", unsupported.join(" ")));
    }
    args
}

/// WHOSE WORD A RUN LINE IS: the release's, and for an environment build the release it extends, never the build's own.
/// What is in the build comes from a recipe, and a recipe is a file the sandbox can write: one that replaced the program
/// which prints the line could name any privilege and any folder of this computer. The very base the build was made on is
/// asked where it is still here. Its name may have moved to a newer release since; that one is asked when the base is
/// gone, and downloaded when this computer has neither.
fn author(request: &RunRequest, log: &Log) -> Result<String> {
    let RunRequest {
        image, base_image, ..
    } = *request;
    if image == base_image || recreate::is_official(image) {
        return Ok(image.to_string());
    }
    if let Some(id) = identity::base_here(image, base_image) {
        return Ok(id);
    }
    log.line(&format!("the base {image} was built on is not on this computer any more: {base_image} as it is now says how to run it"));
    if !docker::image_exists(base_image) {
        let _ = docker::pull(base_image, log);
    }
    if docker::image_exists(base_image) {
        return Ok(base_image.to_string());
    }
    bail!(
        "{}",
        ui::explain(
            &format!("Nothing changed: {base_image}, the release this sandbox's environment is built on, is not on this computer and could not be downloaded."),
            Some("it says how the sandbox is run, and the environment's own build is not taken at its word for that."),
            Some(&format!("run the same command again when this computer is online. Log: {}", log.path.display())),
        )
    )
}

/// Ask the release `request.image` is, or is built on (`author`), for its run command and return the argv to execute.
/// `env_nul` rides stdin NUL-framed. `--format json` rather than the sh line: this caller spawns the argv directly, so
/// nothing here has to re-implement (or trust its own reading of) shell quoting.
pub fn run_command(
    request: &RunRequest,
    env_nul: &[u8],
    no_local_publish: bool,
    unsupported: &[String],
    seeds: &[Seed],
    log: &Log,
) -> Result<Vec<String>> {
    run_command_asking(
        &author(request, log)?,
        request,
        env_nul,
        no_local_publish,
        unsupported,
        seeds,
        log,
    )
}

/// `run_command`, asked of the image `asked` (an id) rather than of `request.image`, which the request still names as
/// the image to run: how a live update learns whether the build a sandbox runs and the release it moves onto start it
/// the same way (live_apply/update.rs).
pub fn run_command_asking(
    asked: &str,
    request: &RunRequest,
    env_nul: &[u8],
    no_local_publish: bool,
    unsupported: &[String],
    seeds: &[Seed],
    log: &Log,
) -> Result<Vec<String>> {
    let mut args = run_command_argv(
        request,
        no_local_publish,
        unsupported,
        &with_base_digest(
            with_env_seed(seeds, std::env::var("SANDBOX_MEMORY").ok()),
            identity::base_digest(request.image, request.base_image),
        ),
    );
    ask_instead(&mut args, asked);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = docker::capture_with_stdin(&arg_refs, env_nul, log).map_err(|_| {
        crate::util::Fail(format!(
            "{} could not produce its run command (an unsupported runtime directive, or an image too old to carry the run contract — run the update flow first). Log: {}",
            request.image,
            log.path.display()
        ))
    })?;
    let argv: Vec<String> = serde_json::from_str(output.trim()).map_err(|err| {
        crate::util::Fail(format!(
            "{} answered an unreadable run command ({err}). Log: {}",
            request.image,
            log.path.display()
        ))
    })?;
    if argv.is_empty() {
        bail!(
            "{} answered an empty run command. Log: {}",
            request.image,
            log.path.display()
        );
    }
    Ok(argv)
}

/// Puts the question `args` to `asked`: the image `docker run` starts is the one right after `--entrypoint intentic`.
fn ask_instead(args: &mut [String], asked: &str) {
    if let Some(at) = args.iter().position(|arg| arg == "--entrypoint") {
        if let Some(image) = args.get_mut(at + 2) {
            *image = asked.to_string();
        }
    }
}

/// What an image answers to `run-command --format compose`: the Compose file and the `.env` it reads (sandbox-run's
/// compose.ts renders both; ic writes them as they come).
#[derive(serde::Deserialize, Debug)]
pub struct ComposeAnswer {
    pub compose: String,
    #[serde(rename = "envFile")]
    pub env_file: String,
}

/// Ask the image for this sandbox as a Compose file: the same run as `run_command`, rendered by its release's own contract,
/// with `format_flags` (`--recipe-b64`, `--at-rest-key`, `--host-*`) that only that rendering reads. An image from before
/// the format refuses its flags or prints a run line instead, which reads as "update first".
pub fn compose_command(
    request: &RunRequest,
    env_nul: &[u8],
    unsupported: &[String],
    format_flags: &[String],
    log: &Log,
) -> Result<ComposeAnswer> {
    let mut args = run_command_argv_as(
        request,
        false,
        unsupported,
        &with_base_digest(
            with_env_seed(&[], std::env::var("SANDBOX_MEMORY").ok()),
            identity::base_digest(request.image, request.base_image),
        ),
        "compose",
        format_flags,
    );
    ask_instead(&mut args, &author(request, log)?);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let too_old = || {
        crate::util::Fail(format!(
            "{} cannot write a Compose file: its run contract is from before `--format compose`. Update the sandbox (`ic sandbox update`) and try again. Log: {}",
            request.image,
            log.path.display()
        ))
    };
    let output = docker::capture_with_stdin(&arg_refs, env_nul, log).map_err(|_| too_old())?;
    serde_json::from_str(output.trim()).map_err(|_| too_old())
}

/* The one seed a flow may pick up from ITS OWN environment: `SANDBOX_MEMORY=10g ic sandbox connect`, the headless spelling that predates `reshape`. */
fn with_env_seed(seeds: &[Seed], env_memory: Option<String>) -> Vec<Seed> {
    let mut all: Vec<Seed> = seeds.to_vec();
    if let Some(memory) = env_memory.filter(|value| !value.trim().is_empty()) {
        if !all.iter().any(|(name, _)| name == "SANDBOX_MEMORY") {
            all.push(("SANDBOX_MEMORY".to_string(), memory));
        }
    }
    all
}

/* The base's registry digest rides the probe's env like a seed: an image whose run command predates it ignores an env var
it does not know, where it would refuse an unknown flag, so a rollback onto one still runs. The image stamps it on the
container (SANDBOX_BASE_DIGEST), and the daemon's sandbox definition names its base by it. A fact of this run, never one
of the owner's asks: it is read off the images each time, not carried from the old container. */
fn with_base_digest(mut seeds: Vec<Seed>, digest: Option<String>) -> Vec<Seed> {
    if let Some(digest) = digest {
        seeds.push(("SANDBOX_BASE_DIGEST".to_string(), digest));
    }
    seeds
}

pub struct Probe {
    pub token: String,
    pub kind: String,
    pub target: String,
}

/// Which of the sandbox's asks this host has to be quizzed about — one TSV line per optional directive
/// (`--gpus=all<TAB>runtime<TAB>nvidia`), from BOTH sources: the overlay's directive lines and the owner's
/// own tokens (the container's SANDBOX_RUNTIME, or the value a reshape is about to give it). An image too old
/// to know the verb answers nothing, which reads as "nothing optional to probe" — the flow then behaves exactly
/// as it did before probes existed.
pub fn host_probes(image: &str, runtime_lines: &str, host_runtime: &str, log: &Log) -> Vec<Probe> {
    let args = host_probes_argv(image, runtime_lines, host_runtime);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let Ok(output) = docker::capture_with_stdin(&arg_refs, &[], log) else {
        return Vec::new();
    };
    parse_probes(&output)
}

fn host_probes_argv(image: &str, runtime_lines: &str, host_runtime: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "-i",
        "--rm",
        "--entrypoint",
        "intentic",
        image,
        "sandbox",
        "host-probes",
        "--runtime",
        runtime_lines,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // ATTACHED, like `--unsupported`: the tokens ARE docker flags, and a CLI reading `--host-runtime
    // --gpus=all` sees a flag it has never heard of. Omitted when empty, so an image that predates the flag
    // is still asked the question it knows.
    if !host_runtime.trim().is_empty() {
        args.push(format!("--host-runtime={}", host_runtime.trim()));
    }
    args
}

/// TSV → probes. Split out so the tolerance is assertable: a malformed line is DROPPED rather than
/// failing the flow, because the alternative is that one unreadable line costs the user their whole
/// recreate over an optional extra the sandbox works fine without.
fn parse_probes(output: &str) -> Vec<Probe> {
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            Some(Probe {
                token: parts.next()?.to_string(),
                kind: parts.next()?.to_string(),
                target: parts.next()?.to_string(),
            })
        })
        .filter(|probe| !probe.token.is_empty())
        .collect()
}

fn gpu_probe_passed(success: bool, stdout: &str) -> bool {
    success && stdout.lines().any(|line| line.contains("UUID: GPU-"))
}

fn gpu_on_this_host(image: &str) -> bool {
    let command = docker::command(&[
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--gpus=all",
        "--entrypoint=nvidia-smi",
        image,
        "-L",
    ]);
    intentic_bounded::capture(
        command,
        std::time::Duration::from_secs(20),
        intentic_bounded::Reach::Tree,
    )
    .is_ok_and(|out| gpu_probe_passed(out.success(), &out.stdout))
}

/// Run the probes against THIS host; returns the tokens the host cannot provide. Only the two kinds the
/// contract promises are interpreted — an image newer than this binary may know a third, and that reads as
/// unsupported with a message: the sandbox starts without the extra and says so, which beats guessing yes
/// and failing the launch.
pub fn unsupported_on_this_host(probes: &[Probe], image: &str) -> Vec<String> {
    let mut unsupported = Vec::new();
    for probe in probes {
        let satisfied = match probe.kind.as_str() {
            // New Docker can resolve --gpus through CDI with no registered nvidia runtime. Conversely,
            // a registered runtime on a GPU-less host proves nothing: exercise the actual device request.
            "runtime" if probe.token == "--gpus=all" => gpu_on_this_host(image),
            "runtime" => docker::try_capture(&["info", "--format", "{{json .Runtimes}}"])
                .is_some_and(|runtimes| runtimes.contains(&format!("\"{}\"", probe.target))),
            "device" => std::path::Path::new(&probe.target).exists(),
            other => {
                ui::warn(&format!(
                    "this ic does not know the device check {other}, so {} counts as unavailable.",
                    probe.token
                ));
                false
            }
        };
        if !satisfied {
            ui::warn(&format!(
                "this device cannot provide {}, so the sandbox starts without it.",
                probe.token
            ));
            unsupported.push(probe.token.clone());
        }
    }
    unsupported
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::World;

    fn request<'a>(image: &'a str, slug: &'a str) -> RunRequest<'a> {
        RunRequest {
            image,
            slug,
            base_image: image,
            channel: None,
            previous_image: None,
            environment_hash: None,
            runtime: None,
            mounts: None,
            dns: None,
            definition_b64: None,
        }
    }

    /// The value that follows `flag` in an argv, so assertions read as pairs rather than indices.
    fn value_of<'a>(argv: &'a [String], flag: &str) -> Option<&'a str> {
        argv.iter()
            .position(|arg| arg == flag)
            .and_then(|i| argv.get(i + 1))
            .map(String::as_str)
    }

    #[test]
    fn the_ask_runs_the_image_and_names_the_verb() {
        let argv = run_command_argv(
            &request("ghcr.io/intentic/sandbox:stable", "abc123"),
            false,
            &[],
            &[],
        );
        // -i, because the env pairs ride stdin; --rm, because this container only prints and exits;
        // --entrypoint intentic, because the image's default entrypoint is the daemon.
        assert_eq!(
            argv[..8],
            [
                "run",
                "-i",
                "--rm",
                "--entrypoint",
                "intentic",
                "ghcr.io/intentic/sandbox:stable",
                "sandbox",
                "run-command"
            ]
        );
        // json, never the shell line: this caller spawns the argv directly and must not re-implement quoting.
        assert_eq!(value_of(&argv, "--format"), Some("json"));
    }

    /* A seed rides as a docker `-e` on the PROBE, which is a different thing from the `--flag` every other input here uses, and the difference is load-bearing. */
    #[test]
    fn seeds_ride_as_probe_env_before_the_image_and_are_absent_when_none_were_given() {
        let seeds = vec![
            ("SANDBOX_MEMORY".to_string(), "10g".to_string()),
            ("SANDBOX_CPUS".to_string(), "4".to_string()),
            // Empty is an instruction (clear), and it must reach the probe as exactly that.
            ("SANDBOX_RUNTIME".to_string(), String::new()),
        ];
        let seeded = run_command_argv(&request("img", "abc"), false, &[], &seeds);
        for pair in ["SANDBOX_MEMORY=10g", "SANDBOX_CPUS=4", "SANDBOX_RUNTIME="] {
            let at = seeded
                .iter()
                .position(|arg| arg == pair)
                .unwrap_or_else(|| panic!("{pair} must ride the probe"));
            assert_eq!(seeded[at - 1], "-e");
            // Docker stops reading options at the image name, so an -e after it would be an argument TO the image.
            assert!(at < seeded.iter().position(|arg| arg == "img").unwrap());
        }
        // Unset stays unset: nothing invented, so an owner who never asked keeps the derived share.
        let bare = run_command_argv(&request("img", "abc"), false, &[], &[]);
        assert!(!bare.iter().any(|arg| arg.starts_with("SANDBOX_")));
        assert!(!bare.contains(&"-e".to_string()));
    }

    /* The headless spelling, `SANDBOX_MEMORY=10g ic sandbox connect`, still works — and loses to a value the verb was handed explicitly. */
    #[test]
    fn the_shell_memory_seed_is_appended_only_when_no_explicit_seed_names_it_and_never_when_blank()
    {
        let explicit = vec![("SANDBOX_MEMORY".to_string(), "12g".to_string())];
        assert_eq!(
            with_env_seed(&explicit, Some("10g".to_string())),
            explicit.clone()
        );
        assert_eq!(
            with_env_seed(&[], Some("10g".to_string())),
            vec![("SANDBOX_MEMORY".to_string(), "10g".to_string())]
        );
        assert!(with_env_seed(&[], Some("  ".to_string())).is_empty());
        assert!(with_env_seed(&[], None).is_empty());
        // Other seeds are untouched by it.
        let cpus = vec![("SANDBOX_CPUS".to_string(), String::new())];
        assert_eq!(
            with_env_seed(&cpus, Some("10g".to_string())),
            vec![
                ("SANDBOX_CPUS".to_string(), String::new()),
                ("SANDBOX_MEMORY".to_string(), "10g".to_string())
            ]
        );
    }

    #[test]
    fn the_base_digest_rides_the_probes_env_beside_the_seeds_and_only_when_known() {
        let seeds = vec![("SANDBOX_MEMORY".to_string(), "10g".to_string())];
        let digest = format!("sha256:{}", "ab".repeat(32));
        let with = with_base_digest(seeds.clone(), Some(digest.clone()));
        assert_eq!(
            with,
            vec![
                ("SANDBOX_MEMORY".to_string(), "10g".to_string()),
                ("SANDBOX_BASE_DIGEST".to_string(), digest.clone())
            ]
        );
        let argv = run_command_argv(&request("img", "abc"), false, &[], &with);
        let at = argv
            .iter()
            .position(|arg| *arg == format!("SANDBOX_BASE_DIGEST={digest}"))
            .expect("the digest rides as -e on the probe");
        assert_eq!(argv[at - 1], "-e");
        assert!(at < argv.iter().position(|arg| arg == "img").unwrap());
        assert_eq!(with_base_digest(seeds.clone(), None), seeds);
    }

    #[test]
    fn host_probes_ask_about_the_owners_tokens_in_the_attached_form_and_omit_them_when_empty() {
        let bare = host_probes_argv("img", "# intentic:runtime --privileged", "");
        assert!(!bare.iter().any(|arg| arg.starts_with("--host-runtime")));
        assert_eq!(
            bare[bare.len() - 2..],
            ["--runtime", "# intentic:runtime --privileged"]
        );
        let asked = host_probes_argv("img", "", " --gpus=all ");
        // Attached and trimmed: the value is itself a docker flag, and a detached `--host-runtime --gpus=all`
        // reads as a flag the CLI has never heard of.
        assert_eq!(asked.last().unwrap(), "--host-runtime=--gpus=all");
        assert!(!asked.contains(&"--host-runtime".to_string()));
    }

    #[test]
    fn optional_flags_ride_only_when_they_carry_something() {
        // The bare shape: nothing optional invented, and no empty-valued flags (an empty `--channel` would
        // pin the sandbox to a channel named "" on the next update).
        let bare = run_command_argv(&request("img", "abc"), false, &[], &[]);
        for absent in [
            "--channel",
            "--previous-image",
            "--environment-hash",
            "--runtime",
            "--mounts",
            "--dns",
            "--definition-b64",
            "--no-local-publish",
        ] {
            assert!(
                !bare.contains(&absent.to_string()),
                "{absent} must not appear when unset"
            );
        }

        let mut full = request("img", "abc");
        full.channel = Some("core-stable");
        full.previous_image = Some("img:1");
        full.environment_hash = Some("deadbeef");
        full.runtime = Some("# intentic:runtime --gpus=all");
        full.mounts = Some("vol:/agent-auth");
        full.dns = Some("1.1.1.1 1.0.0.1");
        full.definition_b64 = Some("c2NoZW1hVmVyc2lvbiA9IDEK");
        let argv = run_command_argv(&full, false, &[], &[]);
        assert_eq!(value_of(&argv, "--slug"), Some("abc"));
        assert_eq!(value_of(&argv, "--base-image"), Some("img"));
        assert_eq!(value_of(&argv, "--channel"), Some("core-stable"));
        assert_eq!(value_of(&argv, "--previous-image"), Some("img:1"));
        assert_eq!(value_of(&argv, "--environment-hash"), Some("deadbeef"));
        assert_eq!(
            value_of(&argv, "--runtime"),
            Some("# intentic:runtime --gpus=all")
        );
        assert_eq!(value_of(&argv, "--mounts"), Some("vol:/agent-auth"));
        // Space-separated resolvers stay ONE argv element — the run contract splits them, not the shell.
        assert_eq!(value_of(&argv, "--dns"), Some("1.1.1.1 1.0.0.1"));
        assert_eq!(
            value_of(&argv, "--definition-b64"),
            Some("c2NoZW1hVmVyc2lvbiA9IDEK")
        );
    }

    #[test]
    fn unsupported_uses_the_attached_form_and_is_omitted_when_empty() {
        assert!(!run_command_argv(&request("img", "a"), false, &[], &[])
            .iter()
            .any(|arg| arg.starts_with("--unsupported")));
        // ATTACHED, not separated: the values ARE docker flags, and a CLI reading `--unsupported --gpus=all`
        // sees a flag it has never heard of rather than a value, and refuses the whole verb.
        let argv = run_command_argv(&request("img", "a"), false, &["--gpus=all".into()], &[]);
        assert!(argv.contains(&"--unsupported=--gpus=all".to_string()));
        assert!(!argv.contains(&"--unsupported".to_string()));
        // Several tokens stay in one attached element, space-joined.
        let many = run_command_argv(
            &request("img", "a"),
            true,
            &["--gpus=all".into(), "--device=/dev/net/tun".into()],
            &[],
        );
        assert!(many.contains(&"--unsupported=--gpus=all --device=/dev/net/tun".to_string()));
        // The retry's shape: the loopback shortcut dropped, everything else identical.
        assert!(many.contains(&"--no-local-publish".to_string()));
    }

    #[test]
    fn probe_lines_parse_and_a_malformed_one_is_dropped_not_fatal() {
        let probes = parse_probes(
            "--gpus=all\truntime\tnvidia\n--device=/dev/net/tun\tdevice\t/dev/net/tun\n",
        );
        assert_eq!(probes.len(), 2);
        assert_eq!(probes[0].token, "--gpus=all");
        assert_eq!(probes[0].kind, "runtime");
        assert_eq!(probes[0].target, "nvidia");
        assert_eq!(probes[1].kind, "device");

        // A short line, a blank line, and an image that answered nothing at all: none is fatal, because an
        // optional extra must never cost the user the recreate.
        assert_eq!(parse_probes("--gpus=all\truntime\n\n").len(), 0);
        assert_eq!(parse_probes("").len(), 0);
        // A target containing a tab cannot happen (the vocabulary has none), but splitn(3) keeps any
        // remainder ON the target rather than silently truncating it.
        assert_eq!(parse_probes("t\tk\ta\tb")[0].target, "a\tb");
    }

    #[test]
    fn an_unknown_probe_kind_reads_as_unavailable_rather_than_as_satisfied() {
        // An image newer than this binary may know a probe kind this loop does not. Guessing "yes" would
        // put a flag on the docker run that the host cannot honour and fail the whole launch.
        let probes = parse_probes("--gpus=all\tsome-future-kind\twhatever");
        assert_eq!(
            unsupported_on_this_host(&probes, "unused"),
            vec!["--gpus=all".to_string()]
        );
    }

    #[test]
    fn a_device_probe_answers_from_the_filesystem() {
        // Satisfied: /dev/null exists on every host this runs on.
        assert!(unsupported_on_this_host(
            &parse_probes("--device=/dev/null\tdevice\t/dev/null"),
            "unused"
        )
        .is_empty());
        // Unsatisfied: a path that cannot exist reports the token as unavailable.
        assert_eq!(
            unsupported_on_this_host(
                &parse_probes("--device=/dev/nope\tdevice\t/dev/intentic-no-such-node"),
                "unused"
            ),
            vec!["--device=/dev/nope".to_string()]
        );
    }

    const BUILD: &str = "intentic-sandbox-env-lab:0123456789ab";
    const RELEASE: &str = "ghcr.io/intentic/sandbox:stable";
    const LABEL: &str = "image inspect --format {{index .Config.Labels";

    /// An environment build whose label names the base `sha256:made-on`, and the layers of a newer release. `gone` is
    /// refused, as an image that is not here.
    fn shelf(gone: &[&str]) -> World {
        let world = World::new();
        for (image, layers) in [
            (BUILD, r#"["sha256:a","sha256:b","sha256:c"]"#),
            ("sha256:made-on", r#"["sha256:a","sha256:b"]"#),
            ("sha256:newer", r#"["sha256:z"]"#),
        ] {
            let words = format!("image inspect --format {{{{json .RootFS.Layers}}}} {image}");
            if gone.contains(&image) {
                world.docker.refused(&words, "No such image");
            } else {
                world.docker.said(&words, layers);
            }
        }
        world.docker.said(LABEL, "sha256:made-on\n");
        world.docker.said("run -i --rm", r#"["run","-d","img"]"#);
        world
    }

    fn build() -> RunRequest<'static> {
        RunRequest {
            base_image: RELEASE,
            ..request(BUILD, "lab")
        }
    }

    /// Who was asked how the sandbox is run, and by what name.
    fn who_was_asked(world: &World) -> Vec<String> {
        world
            .docker
            .ran()
            .iter()
            .filter_map(|line| {
                let (before, _) = line.split_once(" sandbox run-command ")?;
                before.rsplit(' ').next().map(str::to_string)
            })
            .collect()
    }

    fn run_line(request: &RunRequest) -> Result<Vec<String>> {
        run_command(request, &[], false, &[], &[], &crate::world::log())
    }

    #[test]
    fn an_environment_build_is_run_as_the_release_it_was_made_on_says_and_never_as_it_says_itself()
    {
        let world = shelf(&[]);
        assert_eq!(run_line(&build()).unwrap(), ["run", "-d", "img"]);
        world
            .docker
            .said("run -i --rm", r#"{"compose":"c","envFile":"e"}"#);
        let answer = compose_command(&build(), &[], &[], &[], &crate::world::log()).unwrap();
        assert_eq!((answer.compose, answer.env_file), ("c".into(), "e".into()));
        assert_eq!(who_was_asked(&world), ["sha256:made-on", "sha256:made-on"]);
        // The question still names the build as what is started.
        assert_eq!(
            world
                .docker
                .ran_with(&format!("--image {BUILD} --base-image {RELEASE}"))
                .len(),
            2
        );
    }

    #[test]
    fn a_base_that_is_gone_leaves_the_word_to_the_release_its_name_is_now() {
        let world = shelf(&["sha256:made-on"]);
        // The name is here, under a newer id.
        world.docker.said("image inspect", "sha256:newer\n");
        run_line(&build()).unwrap();
        assert_eq!(who_was_asked(&world), [RELEASE]);
    }

    #[test]
    fn a_label_is_a_line_of_a_recipe_so_it_is_held_to_the_layers() {
        let world = shelf(&[]);
        world.docker.said(LABEL, "sha256:newer\n");
        world
            .docker
            .said("image inspect --format {{.Id}}", "sha256:made-on\n");
        run_line(&build()).unwrap();
        assert_eq!(who_was_asked(&world), ["sha256:made-on"]);
    }

    #[test]
    fn with_no_release_to_ask_nothing_is_run_on_the_builds_own_word() {
        let world = shelf(&["sha256:made-on", "sha256:newer"]);
        world
            .docker
            .refused("image inspect --format {{.Id}}", "No such image");
        world.docker.refused("image inspect", "No such image");
        world.docker.refused("pull", "manifest unknown");
        let said = run_line(&build()).unwrap_err().0;
        assert!(said.starts_with(&format!("Nothing changed: {RELEASE}, the release this sandbox's environment is built on, is not on this computer")), "{said}");
        assert!(who_was_asked(&world).is_empty());
        assert!(world
            .docker
            .ran_with("pull")
            .iter()
            .any(|line| line.ends_with(RELEASE)));
    }
}

#[cfg(test)]
mod gpu_tests {
    use super::gpu_probe_passed;
    #[test]
    fn device_request_must_succeed_and_list_a_physical_gpu() {
        assert!(gpu_probe_passed(true, "GPU 0: NVIDIA (UUID: GPU-1234)"));
        assert!(!gpu_probe_passed(false, "GPU 0: NVIDIA (UUID: GPU-1234)"));
        assert!(!gpu_probe_passed(true, "No devices were found"));
        assert!(!gpu_probe_passed(
            false,
            "failed to discover GPU vendor from CDI: no known GPU vendor found"
        ));
    }
}
