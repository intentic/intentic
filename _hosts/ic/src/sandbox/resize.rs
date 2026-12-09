use std::time::Duration;

use crate::docker;
use crate::sandbox::containment::{self, InUse, Leaf, Resized};
use crate::sandbox::recreate;
use crate::shape::{self, Shape};
use crate::util::Result;

/* THE CAPS CHANGED LIVE (2026-12-09). A memory cap and a CPU count are numbers the kernel takes at once, as the swap is, so
`ic sandbox shape … --when now` changes them in the running sandbox with `docker update` instead of recreating it for a
minute. Nothing about the container's env changes, so the shape it runs with is kept where the swap's is: the override
file inside it (containment.rs `override_json`), which every later read of the shape takes over the env, and which every
recreate carries into the env of the container it makes (recreate.rs, connect.rs `with_caps_env`). docker keeps the
updated caps itself across its own restarts of the container.

The values docker is updated to are the ones a restart would give it: the image's own run contract is asked for the run
line of the new shape (recreate.rs `planned_run`, the check a shape saved for later already passes) and `--memory`,
`--memory-swap` and `--cpus` are read off it, so the contract's bounds (a cap held to the machine, a floor, the cores the
engine has) and its swap arithmetic (`--memory-swap` is the cap PLUS the swap, the 2026-11-05 bound) are its own, never a
copy. Inside, the sandbox follows its cap by itself: its keeper (daemon-cgroup.ts) reads the root's memory.max on every
pass, a minute apart, and re-derives the workload leaf's wall and the default swap from it; ic writes the leaf's new
bounds at once besides, as it does for the swap.

Docker does NOT refuse a cap below what a container uses: it takes the update and the kernel reclaims, swaps and kills (a
throwaway container given 200 MiB under 400 MiB of tmpfs died on 2026-12-09, `docker update` answering 0). So a cap that is
lowered is checked against the working set first, and one too close to it is applied by a restart instead, which starts
the sandbox's work afresh under it. */

const GIB: u64 = 1024 * 1024 * 1024;

/// How long `docker update` may take: it writes a few cgroup files, so a docker that has not answered in this long is
/// treated as a refusal, and the restart that follows sets every value whatever it did.
const UPDATE_LIMIT: Duration = Duration::from_secs(30);

/// Why a change of the caps was not made in the running sandbox, which is then restarted onto it instead.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fallback {
    /// The image's run line names no memory cap for docker to be updated to.
    NoCap,
    /// Every core was asked for, and the engine did not say how many it has.
    CoresUnknown,
    /// The sandbox runs in a microVM, whose memory is sized when it boots.
    MicroVm,
    /// The lowered cap leaves less than the headroom above what the sandbox uses now (`leaf`: its work, against the wall
    /// its workload leaf would have).
    Tight { used: u64, limit: u64, leaf: bool },
    /// The cap is lowered and what the sandbox uses now could not be read.
    UsageUnknown,
    /// docker refused the update, or did not answer it.
    Refused(String),
    /// The running sandbox would not take the override that keeps the new caps for its next restart.
    Unkept,
}

impl Fallback {
    /// Why, in words, for the line that says the sandbox is restarted instead.
    pub fn words(&self) -> String {
        match self {
            Fallback::NoCap => {
                "its image's run line sets no memory cap to change it to".to_string()
            }
            Fallback::CoresUnknown => {
                "the Docker engine did not say how many cores it has".to_string()
            }
            Fallback::MicroVm => {
                "it runs in a microVM, whose memory is fixed when it starts".to_string()
            }
            Fallback::Tight {
                used,
                limit,
                leaf: false,
            } => format!(
                "it uses {} now, too close to the {} it would have",
                gib_words(*used),
                gib_words(*limit)
            ),
            Fallback::Tight {
                used,
                limit,
                leaf: true,
            } => format!(
                "its work uses {} now, too close to the {} its work would have",
                gib_words(*used),
                gib_words(*limit)
            ),
            Fallback::UsageUnknown => {
                "what it uses now could not be read, and a lower cap could stop what runs in it"
                    .to_string()
            }
            Fallback::Refused(said) => match said.trim() {
                "" => "Docker would not change it".to_string(),
                said => format!("Docker would not change it: {said}"),
            },
            Fallback::Unkept => "it did not take the record that keeps the new values".to_string(),
        }
    }
}

fn gib_words(bytes: u64) -> String {
    let gib = bytes as f64 / GIB as f64;
    if (gib - gib.round()).abs() < 0.05 {
        format!("{} GiB", gib.round() as u64)
    } else {
        format!("{gib:.1} GiB")
    }
}

/// The value of `flag` on a run line, spelled `--flag value` or `--flag=value`; the first one. Pure.
pub fn flag_value<'a>(argv: &'a [String], flag: &str) -> Option<&'a str> {
    let attached = format!("{flag}=");
    argv.iter().enumerate().find_map(|(at, arg)| {
        if arg == flag {
            argv.get(at + 1).map(String::as_str)
        } else {
            arg.strip_prefix(attached.as_str())
        }
    })
}

/// docker's spelling of a size (`12g`, `512m`, `1024k`, `1073741824`, a trailing `b` allowed) in bytes. Pure.
pub fn bytes_of(spelled: &str) -> Option<u64> {
    let spelled = spelled.trim().to_ascii_lowercase();
    let spelled = spelled.strip_suffix('b').unwrap_or(&spelled);
    let (digits, unit) = match spelled.char_indices().last()? {
        (at, 'k') => (&spelled[..at], 1024),
        (at, 'm') => (&spelled[..at], 1024 * 1024),
        (at, 'g') => (&spelled[..at], GIB),
        _ => (spelled, 1),
    };
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u64>().ok()?.checked_mul(unit)
}

/// The memory cap a run line sets, in bytes. Pure.
pub fn planned_cap(planned: &[String]) -> Option<u64> {
    flag_value(planned, "--memory").and_then(bytes_of)
}

/// The `docker update` flags that take a running container from `running`'s caps to `target`'s, read off `planned`, the
/// run line the image's contract answered for `target`. `swap_gib` is the swap the target holds its work to (the owner's
/// number, or the default for the new cap); `engine_cpus` the cores the engine has, when known. Pure.
///
/// The memory flags ride when the memory or the swap moved, always together: docker refuses a `--memory` above the
/// container's `--memory-swap`, and the pair is the contract's own (the cap, and the cap plus the swap). An image whose
/// contract sets no `--memory-swap` gets ic's sum, the bound a recreate's `swap_stamp` would hold its work to. The CPUs
/// ride when they moved; back to every core, docker has no "none" for an update (`--cpus 0` changes nothing, and a
/// `--cpu-quota -1` beside the NanoCpus docker keeps lets the next `docker restart` drop a later `--cpus`, seen on
/// 2026-12-09), so they are set to every core the engine has, which bounds nothing.
pub fn update_args(
    planned: &[String],
    running: &Shape,
    target: &Shape,
    swap_gib: u64,
    engine_cpus: Option<u64>,
) -> std::result::Result<Vec<String>, Fallback> {
    let mut args: Vec<String> = Vec::new();
    if running.memory != target.memory || running.swap != target.swap {
        let (Some(memory), Some(cap)) = (flag_value(planned, "--memory"), planned_cap(planned))
        else {
            return Err(Fallback::NoCap);
        };
        let memory_swap = flag_value(planned, "--memory-swap")
            .map(str::to_string)
            .unwrap_or_else(|| cap.saturating_add(swap_gib.saturating_mul(GIB)).to_string());
        args.extend([
            "--memory".to_string(),
            memory.to_string(),
            "--memory-swap".to_string(),
            memory_swap,
        ]);
    }
    if running.cpus != target.cpus {
        let cpus = match flag_value(planned, "--cpus") {
            Some(cpus) => cpus.to_string(),
            None => engine_cpus
                .filter(|cores| *cores >= 1)
                .ok_or(Fallback::CoresUnknown)?
                .to_string(),
        };
        args.extend(["--cpus".to_string(), cpus]);
    }
    Ok(args)
}

/// The room a cgroup keeps below a lowered limit, over what it uses now: 1 GiB, or an eighth of the limit where that is
/// more. Enough for the next build or test run to start without the kernel reclaiming at once. Pure.
pub fn headroom(limit: u64) -> u64 {
    (limit / 8).max(GIB)
}

/// Whether lowering the cap from `from` to `to` bytes leaves what runs room: the sandbox's working set under the new cap,
/// and its work's under the wall its workload leaf would have (containment.rs `workload_memory_max`), each with
/// [`headroom`] to spare. A raise, or a cap that stays, always fits. Pure.
pub fn lowering_fits(
    from: u64,
    to: u64,
    in_use: Option<InUse>,
) -> std::result::Result<(), Fallback> {
    if from == 0 || to >= from {
        return Ok(());
    }
    let Some(InUse {
        root: Some(root),
        workload,
    }) = in_use
    else {
        return Err(Fallback::UsageUnknown);
    };
    if root.saturating_add(headroom(to)) > to {
        return Err(Fallback::Tight {
            used: root,
            limit: to,
            leaf: false,
        });
    }
    let wall = containment::workload_memory_max(to);
    match workload {
        Some(work) if work.saturating_add(headroom(wall)) > wall => Err(Fallback::Tight {
            used: work,
            limit: wall,
            leaf: true,
        }),
        _ => Ok(()),
    }
}

/// What a live change of the caps did: the swap it holds the sandbox's work to now, and what became of the leaf's bound.
pub struct Applied {
    pub swap_gib: u64,
    pub leaf: Leaf,
}

/// Change the caps of the RUNNING `container` from `running` to `target` with no restart: the run line the image answers
/// for `target`, the flags read off it, what the sandbox uses when the cap goes down, `docker update`, then the override
/// and the bounds inside. `Ok(Err(why))` when it should be restarted onto `target` instead, with nothing changed that the
/// restart would not set again: docker is updated only after every check, and the restart recreates the container from
/// `target` whatever an update that failed left. `Err` when the image refused the shape, which a restart would too.
pub fn apply(
    slug: &str,
    container: &str,
    running: &Shape,
    target: &Shape,
) -> Result<std::result::Result<Applied, Fallback>> {
    if docker::inspect(container, "{{.HostConfig.Runtime}}")
        .is_some_and(|runtime| runtime.contains("kata"))
    {
        return Ok(Err(Fallback::MicroVm));
    }
    let planned = recreate::planned_run(slug, target)?;
    let from = docker::inspect(container, "{{.HostConfig.Memory}}")
        .and_then(|bytes| bytes.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let to = planned_cap(&planned);
    let swap_gib = match (containment::asked_swap_gib(target), to) {
        (Some(gib), _) => gib,
        (None, Some(cap)) => shape::default_swap_gib(cap),
        (None, None) => match containment::default_swap_inside(container) {
            Some(gib) => gib,
            None => return Ok(Err(Fallback::NoCap)),
        },
    };
    let every_core = target.cpus.is_none()
        && running.cpus != target.cpus
        && flag_value(&planned, "--cpus").is_none();
    let engine_cpus = every_core.then(engine_cpus).flatten();
    let args = match update_args(&planned, running, target, swap_gib, engine_cpus) {
        Ok(args) => args,
        Err(why) => return Ok(Err(why)),
    };
    let resized = match (args.iter().any(|arg| arg == "--memory"), to) {
        (true, Some(to)) if to != from => Some(Resized { from, to }),
        _ => None,
    };
    if let Some(Resized { from, to }) = resized {
        if to < from {
            if let Err(why) = lowering_fits(from, to, containment::in_use(container)) {
                return Ok(Err(why));
            }
        }
    }
    let mut update: Vec<&str> = vec!["update"];
    update.extend(args.iter().map(String::as_str));
    update.push(container);
    match docker::ask(&update, UPDATE_LIMIT) {
        docker::Asked::Said(_) => {}
        docker::Asked::Refused(said) => return Ok(Err(Fallback::Refused(said))),
        docker::Asked::Silent => {
            return Ok(Err(Fallback::Refused(format!(
                "it did not answer within {} seconds",
                UPDATE_LIMIT.as_secs()
            ))))
        }
    }
    Ok(
        match containment::write_live(container, target, swap_gib, resized) {
            Some(leaf) => Ok(Applied { swap_gib, leaf }),
            None => Err(Fallback::Unkept),
        },
    )
}

/// The cores the engine has (`docker info`'s NCPU). None when it did not say.
fn engine_cpus() -> Option<u64> {
    docker::ask(&["info", "--format", "{{.NCPU}}"], Duration::from_secs(15))
        .said()?
        .trim()
        .parse::<u64>()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(flags: &[&str]) -> Vec<String> {
        let mut argv: Vec<String> = ["run", "-d", "--name", "intentic-sandbox-work"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        argv.extend(flags.iter().map(|s| s.to_string()));
        argv.push("ghcr.io/intentic/sandbox:stable".to_string());
        argv
    }

    fn shape(memory: Option<&str>, cpus: Option<&str>, swap: Option<&str>) -> Shape {
        Shape {
            memory: memory.map(str::to_string),
            cpus: cpus.map(str::to_string),
            swap: swap.map(str::to_string),
            ..Shape::default()
        }
    }

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_run_line_is_read_in_both_spellings_and_docker_sizes_in_bytes() {
        let planned = line(&["--memory", "16g", "--memory-swap=20g", "--cpus", "4"]);
        assert_eq!(flag_value(&planned, "--memory"), Some("16g"));
        assert_eq!(flag_value(&planned, "--memory-swap"), Some("20g"));
        assert_eq!(flag_value(&planned, "--cpus"), Some("4"));
        assert_eq!(flag_value(&planned, "--gpus"), None);
        assert_eq!(planned_cap(&planned), Some(16 * GIB));
        assert_eq!(bytes_of("512m"), Some(512 * 1024 * 1024));
        assert_eq!(bytes_of("1073741824"), Some(GIB));
        assert_eq!(bytes_of("2GB"), Some(2 * GIB));
        for bad in ["", "g", "1.5g", "-1g", "12x"] {
            assert_eq!(bytes_of(bad), None, "{bad}");
        }
    }

    /* THE SWAP ARITHMETIC: docker's --memory-swap is the cap PLUS the swap, as the contract and every recreate size it. */
    #[test]
    fn a_memory_change_takes_the_contracts_cap_and_its_cap_plus_swap_together() {
        let running = shape(Some("12g"), None, None);
        // The contract's own pair, as it answered for 16 GiB with the default swap (a quarter, at most 4: 16 + 4).
        let planned = line(&["--memory", "16g", "--memory-swap", "20g"]);
        assert_eq!(
            update_args(&planned, &running, &shape(Some("16g"), None, None), 4, None),
            Ok(strings(&["--memory", "16g", "--memory-swap", "20g"]))
        );
        // The swap moving alone with the CPUs re-states the cap beside the new sum, which is how docker takes the sum.
        let planned = line(&["--memory", "12g", "--memory-swap", "14g", "--cpus", "4"]);
        assert_eq!(
            update_args(
                &planned,
                &running,
                &shape(Some("12g"), Some("4"), Some("2g")),
                2,
                None
            ),
            Ok(strings(&[
                "--memory",
                "12g",
                "--memory-swap",
                "14g",
                "--cpus",
                "4"
            ]))
        );
        // An image whose contract sets no --memory-swap: ic's own sum, the cap plus the swap the leaf is held to.
        let planned = line(&["--memory", "8g"]);
        assert_eq!(
            update_args(&planned, &running, &shape(Some("8g"), None, None), 2, None),
            Ok(strings(&[
                "--memory",
                "8g",
                "--memory-swap",
                &(10 * GIB).to_string()
            ]))
        );
        // A run line with no cap at all cannot be updated to: restart.
        assert_eq!(
            update_args(
                &line(&[]),
                &running,
                &shape(Some("8g"), None, None),
                2,
                None
            ),
            Err(Fallback::NoCap)
        );
    }

    #[test]
    fn a_cpus_change_touches_no_memory_and_every_core_is_the_engines_count() {
        let running = shape(Some("12g"), Some("4"), None);
        let planned = line(&["--memory", "12g", "--memory-swap", "15g", "--cpus", "8"]);
        assert_eq!(
            update_args(
                &planned,
                &running,
                &shape(Some("12g"), Some("8"), None),
                3,
                None
            ),
            Ok(strings(&["--cpus", "8"]))
        );
        // Back to every core: the contract sets no --cpus, and docker has no "none" for an update.
        let planned = line(&["--memory", "12g", "--memory-swap", "15g"]);
        let every_core = shape(Some("12g"), None, None);
        assert_eq!(
            update_args(&planned, &running, &every_core, 3, Some(16)),
            Ok(strings(&["--cpus", "16"]))
        );
        assert_eq!(
            update_args(&planned, &running, &every_core, 3, None),
            Err(Fallback::CoresUnknown)
        );
    }

    /* THE FALLBACK: a cap lowered below what runs, plus room to spare, is a restart. */
    #[test]
    fn a_lower_cap_goes_live_only_with_room_above_what_the_sandbox_uses() {
        let used = |root: u64, workload: u64| {
            Some(InUse {
                root: Some(root),
                workload: Some(workload),
            })
        };
        // A raise never needs a reading.
        assert_eq!(lowering_fits(12 * GIB, 16 * GIB, None), Ok(()));
        assert_eq!(lowering_fits(12 * GIB, 12 * GIB, None), Ok(()));
        // 18 -> 12 GiB with 6 GiB in use (4 of it the work's): 1.5 GiB of headroom under 12, and the work's 9 GiB wall.
        assert_eq!(
            lowering_fits(18 * GIB, 12 * GIB, used(6 * GIB, 4 * GIB)),
            Ok(())
        );
        // 11 GiB in use: past 12 less its headroom of 1.5.
        assert_eq!(
            lowering_fits(18 * GIB, 12 * GIB, used(11 * GIB, 8 * GIB)),
            Err(Fallback::Tight {
                used: 11 * GIB,
                limit: 12 * GIB,
                leaf: false
            })
        );
        // The whole box fits, but the work would meet its new wall (12 GiB less the daemon's 3 GiB: 9) at once.
        assert_eq!(
            lowering_fits(18 * GIB, 12 * GIB, used(9 * GIB, 8 * GIB + GIB / 2)),
            Err(Fallback::Tight {
                used: 8 * GIB + GIB / 2,
                limit: 9 * GIB,
                leaf: true
            })
        );
        // An image without a workload leaf is judged on the whole box alone.
        assert_eq!(
            lowering_fits(
                18 * GIB,
                12 * GIB,
                Some(InUse {
                    root: Some(6 * GIB),
                    workload: None
                })
            ),
            Ok(())
        );
        // Unread, a lower cap is not risked.
        assert_eq!(
            lowering_fits(18 * GIB, 12 * GIB, None),
            Err(Fallback::UsageUnknown)
        );
        assert_eq!(
            lowering_fits(18 * GIB, 12 * GIB, Some(InUse::default())),
            Err(Fallback::UsageUnknown)
        );
        assert_eq!(headroom(4 * GIB), GIB);
        assert_eq!(headroom(32 * GIB), 4 * GIB);
        assert!(Fallback::Tight {
            used: 11 * GIB,
            limit: 12 * GIB,
            leaf: false
        }
        .words()
        .contains("uses 11 GiB now, too close to the 12 GiB"));
    }
}
