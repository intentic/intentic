use serde_json::{json, Value};

use super::base::{self, Image, Standing};
use super::policy::{self, Policy};
use super::update_trial::{self, Trials};
use super::Paths;
use crate::util::Result;

/* `ic os status`: where this machine stands, in the one shape every caller reads (_hosts/README.md). The document is a
pure function of what was read: release.json, the channel followed, what the base says of its two systems (base.rs
`Standing`), this boot's health verdict, the policy, whether dockerd has the kata runtime, and the record of the systems
staged here (update_trial.rs), settled against what the base says. */

/// `ic os status [--json]`.
pub fn run(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let paths = Paths::here();
    let release = super::release(&paths)?;
    let mut trials = update_trial::read(&paths);
    // A base that does not answer still leaves the rest worth saying: the systems come out null, as the contract's schema
    // allows for exactly this, and the reason goes to stderr.
    let standing = base::standing()
        .map_err(|err| {
            crate::ui::warn(&format!(
                "{}, so what runs and what waits is left out.",
                err.0.trim_end_matches('.')
            ))
        })
        .ok();
    if let Some(now) = &standing {
        trials.settle(now, None, crate::sandbox::now_ms());
    }
    let status = status_value(&Read {
        release,
        channel: base::followed(),
        standing,
        health: super::read_json(&paths.health()),
        policy: policy::current(),
        kata: policy::kata_available().unwrap_or(false),
        trials,
    });
    if json {
        super::emit_json(&status);
    } else {
        show(&status);
    }
    Ok(())
}

/// What the status is made of.
pub struct Read {
    pub release: Value,
    pub channel: String,
    /// None when the base did not answer.
    pub standing: Option<Standing>,
    pub health: Option<Value>,
    pub policy: Policy,
    pub kata: bool,
    pub trials: Trials,
}

/// The status document. `image` is where the releases of the channel followed come from, release.json's repository at that
/// channel. It, `edition`, `version` and `channel` are always strings (empty for what nothing says), as the contract's
/// `IntenticOsStatusSchema` reads them. `failedUpdate` is the last system that failed its first start here and was gone
/// back from, until a newer one proves itself (update_trial.rs). `keyOnPaper` is whether the owner has the disk's recovery
/// key written down: null for a disk that opens by itself. Pure.
pub fn status_value(read: &Read) -> Value {
    let release = &read.release;
    let image = release["repository"]
        .as_str()
        .map(|repository| format!("{repository}:{}", read.channel))
        .unwrap_or_default();
    let standing = read.standing.as_ref();
    let staged = deployment(standing.and_then(|now| now.staged.as_ref()));
    let queued = standing.is_some_and(|now| now.rollback_queued);
    json!({
        "os": "intentic-os",
        "edition": release["edition"].as_str().unwrap_or_default(),
        "version": release["version"].as_str().unwrap_or_default(),
        "channel": read.channel,
        "image": image,
        "booted": deployment(standing.map(|now| &now.booted)),
        "rebootRequired": !staged.is_null() || queued,
        "staged": staged,
        "rollback": deployment(standing.and_then(|now| now.rollback.as_ref())),
        "rollbackQueued": queued,
        "health": health_of(read.health.as_ref()),
        "isolation": read.policy.isolation.word(),
        "vmRuntime": read.kata,
        "failedUpdate": read
            .trials
            .shown_failure()
            .map(update_trial::failure_value)
            .unwrap_or(Value::Null),
        "keyOnPaper": standing.and_then(|now| now.key_on_paper),
    })
}

/// One system as `{image, version, digest, timestamp}`; null for none. A release does not say when it was built, so
/// `timestamp` is null, which readers know as "not said". Pure.
fn deployment(system: Option<&Image>) -> Value {
    system.map_or(Value::Null, |held| {
        json!({
            "image": held.image,
            "version": held.version,
            "digest": held.digest,
            "timestamp": null,
        })
    })
}

/// This boot's verdict as status carries it: `unknown` before `ic os health` wrote one. Pure.
fn health_of(health: Option<&Value>) -> Value {
    let verdict = health
        .and_then(|health| health["verdict"].as_str())
        .filter(|verdict| matches!(*verdict, "green" | "red"));
    match (verdict, health) {
        (Some(verdict), Some(health)) => json!({
            "verdict": verdict,
            "failed": health["failed"]
                .as_array()
                .map(|failed| failed.iter().filter(|check| check.is_string()).cloned().collect::<Vec<_>>())
                .unwrap_or_default(),
        }),
        _ => json!({ "verdict": "unknown", "failed": [] }),
    }
}

/// The status for a person.
fn show(status: &Value) {
    let word = |value: &Value| value.as_str().unwrap_or("unknown").to_string();
    let deployment = |value: &Value| {
        if value.is_null() {
            return "none".to_string();
        }
        let version = value["version"].as_str().unwrap_or("unversioned");
        match value["image"].as_str() {
            Some(image) => format!("{version} ({image})"),
            None => version.to_string(),
        }
    };
    crate::ui::report(
        &format!("Intentic OS {}", word(&status["edition"])),
        Some(&word(&status["image"])),
    );
    let mut fields = vec![
        ("Version".to_string(), word(&status["version"])),
        ("Channel".to_string(), word(&status["channel"])),
        ("Booted".to_string(), deployment(&status["booted"])),
        ("Staged".to_string(), deployment(&status["staged"])),
        ("Rollback".to_string(), deployment(&status["rollback"])),
    ];
    if status["rollbackQueued"] == true {
        fields.push(("Next start".to_string(), "the rollback".to_string()));
    }
    fields.push((
        "Reboot needed".to_string(),
        if status["rebootRequired"] == true {
            "yes"
        } else {
            "no"
        }
        .to_string(),
    ));
    if status["failedUpdate"].is_object() {
        fields.push((
            "Failed update".to_string(),
            format!(
                "{} did not start healthy and the machine went back; it is not staged again",
                status["failedUpdate"]["version"]
                    .as_str()
                    .unwrap_or("an unversioned system")
            ),
        ));
    }
    let failed: Vec<String> = status["health"]["failed"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|check| check.as_str().map(str::to_string))
        .collect();
    fields.push((
        "Health".to_string(),
        if failed.is_empty() {
            word(&status["health"]["verdict"])
        } else {
            format!(
                "{} ({})",
                word(&status["health"]["verdict"]),
                failed.join(", ")
            )
        },
    ));
    fields.push((
        "Isolation".to_string(),
        format!(
            "{}{}",
            word(&status["isolation"]),
            if status["vmRuntime"] == true {
                ", kata available"
            } else {
                ", no kata runtime"
            }
        ),
    ));
    if let Some(written) = status["keyOnPaper"].as_bool() {
        fields.push((
            "Recovery key".to_string(),
            if written {
                "written down"
            } else {
                "not written down yet: `ic os recovery show`"
            }
            .to_string(),
        ));
    }
    crate::ui::fields(&fields);
}

#[cfg(test)]
pub(crate) mod fixture {
    use crate::os::base::{Image, Standing};

    pub const OLDER: &str =
        "sha256:0000000000000000000000000000000000000000000000000000000000000000";
    pub const RUNNING: &str =
        "sha256:1111111111111111111111111111111111111111111111111111111111111111";
    pub const NEWER: &str =
        "sha256:2222222222222222222222222222222222222222222222222222222222222222";

    /// The system with this digest.
    pub fn system(digest: &str) -> Image {
        let version = match digest {
            OLDER => "2026.10.06.0",
            RUNNING => "2026.10.13.0",
            NEWER => "2026.10.14.0",
            _ => "2026.10.20.0",
        };
        Image {
            image: "https://intentic.dev/os/system:stable".to_string(),
            version: version.to_string(),
            digest: digest.to_string(),
        }
    }

    /// A machine with these digests booted, staged and kept to go back to, that has not asked its channel yet.
    pub fn stands(booted: &str, staged: Option<&str>, rollback: Option<&str>) -> Standing {
        Standing {
            booted: system(booted),
            newest: None,
            staged: staged.map(system),
            rollback: rollback.map(system),
            rollback_queued: false,
            key_on_paper: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixture::{stands, NEWER, OLDER, RUNNING};
    use super::*;
    use crate::os::policy::Isolation;

    fn read(standing: Option<Standing>) -> Read {
        Read {
            release: json!({ "name": "Intentic OS", "edition": "server", "version": "2026.10.13.0", "channel": "stable", "repository": "https://intentic.dev/os/system" }),
            channel: "stable".to_string(),
            standing,
            health: None,
            policy: Policy::default(),
            kata: true,
            trials: Trials::default(),
        }
    }

    #[test]
    fn what_was_read_becomes_the_one_shape_every_caller_reads() {
        let status = status_value(&Read {
            health: Some(json!({ "verdict": "green", "failed": [], "at": 1_791_240_330_000u64 })),
            ..read(Some(stands(RUNNING, Some(NEWER), Some(OLDER))))
        });
        assert_eq!(
            status,
            json!({
                "os": "intentic-os",
                "edition": "server",
                "version": "2026.10.13.0",
                "channel": "stable",
                "image": "https://intentic.dev/os/system:stable",
                "booted": {
                    "image": "https://intentic.dev/os/system:stable",
                    "version": "2026.10.13.0",
                    "digest": RUNNING,
                    "timestamp": null
                },
                "staged": {
                    "image": "https://intentic.dev/os/system:stable",
                    "version": "2026.10.14.0",
                    "digest": NEWER,
                    "timestamp": null
                },
                "rollback": {
                    "image": "https://intentic.dev/os/system:stable",
                    "version": "2026.10.06.0",
                    "digest": OLDER,
                    "timestamp": null
                },
                "rollbackQueued": false,
                "rebootRequired": true,
                "health": { "verdict": "green", "failed": [] },
                "isolation": "auto",
                "vmRuntime": true,
                "failedUpdate": null,
                "keyOnPaper": null
            })
        );
    }

    #[test]
    fn nothing_staged_needs_no_reboot_unless_a_rollback_is_queued() {
        let mut now = stands(RUNNING, None, Some(OLDER));
        let quiet = status_value(&Read {
            kata: false,
            ..read(Some(now.clone()))
        });
        assert_eq!(quiet["staged"], Value::Null);
        assert_eq!(quiet["rebootRequired"], json!(false));
        assert_eq!(
            quiet["health"],
            json!({ "verdict": "unknown", "failed": [] })
        );
        assert_eq!(quiet["vmRuntime"], json!(false));
        now.rollback_queued = true;
        let queued = status_value(&read(Some(now)));
        assert_eq!(queued["rollbackQueued"], json!(true));
        assert_eq!(queued["rebootRequired"], json!(true));
    }

    #[test]
    fn a_release_that_says_nothing_leaves_words_empty_and_a_red_verdict_names_its_checks() {
        let bare = status_value(&Read {
            release: json!({}),
            channel: String::new(),
            ..read(None)
        });
        for key in ["edition", "version", "channel", "image"] {
            assert_eq!(bare[key], json!(""), "{key}");
        }
        let status = status_value(&Read {
            health: Some(
                json!({ "verdict": "red", "failed": ["sandbox work is not running", 7], "at": 1 }),
            ),
            policy: Policy {
                isolation: Isolation::Vm,
                ..Policy::default()
            },
            ..read(Some(stands(RUNNING, None, None)))
        });
        assert_eq!(
            status["health"],
            json!({ "verdict": "red", "failed": ["sandbox work is not running"] })
        );
        assert_eq!(status["isolation"], json!("vm"));
        // A verdict the file does not spell right is no verdict.
        let odd = status_value(&Read {
            health: Some(json!({ "verdict": "amber", "failed": [] })),
            ..read(None)
        });
        assert_eq!(odd["health"]["verdict"], json!("unknown"));
    }

    /* THE CONTRACT'S OWN EXAMPLES (_shared/sandbox-contract/golden/intentic-os.json, which the TypeScript callers parse
    with IntenticOsStatusSchema): each one, put back into what the base, release.json, the health file and the policy would
    have said, comes out of the mapping field for field. */
    #[test]
    fn every_status_the_contract_shows_is_what_the_mapping_makes() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        let examples = golden["status"].as_array().expect("status examples");
        assert!(!examples.is_empty());
        for example in examples {
            let mut release = golden["release"].clone();
            for key in ["edition", "version", "channel"] {
                release[key] = example[key].clone();
            }
            let word = |value: &Value| value.as_str().expect("a word").to_string();
            let system = |value: &Value| {
                value.is_object().then(|| Image {
                    image: word(&value["image"]),
                    version: word(&value["version"]),
                    digest: word(&value["digest"]),
                })
            };
            let trials: Trials = match example["failedUpdate"].as_object() {
                Some(failed) => serde_json::from_value(json!({ "digests": [{
                    "digest": failed["digest"],
                    "version": failed["version"],
                    "state": "trial-failed",
                    "at": failed["at"],
                }] }))
                .expect("a failure the record can hold"),
                None => Trials::default(),
            };
            let isolation = match example["isolation"].as_str() {
                Some("vm") => Isolation::Vm,
                Some("container") => Isolation::Container,
                _ => Isolation::Auto,
            };
            let made = status_value(&Read {
                release,
                channel: word(&example["channel"]),
                standing: system(&example["booted"]).map(|booted| Standing {
                    booted,
                    newest: None,
                    staged: system(&example["staged"]),
                    rollback: system(&example["rollback"]),
                    rollback_queued: example["rollbackQueued"] == true,
                    key_on_paper: example["keyOnPaper"].as_bool(),
                }),
                health: (example["health"]["verdict"] != "unknown").then(|| {
                    let mut written = example["health"].clone();
                    written["at"] = json!(1_791_240_330_000u64);
                    written
                }),
                policy: Policy {
                    isolation,
                    ..Policy::default()
                },
                kata: example["vmRuntime"] == true,
                trials,
            });
            assert_eq!(&made, example);
        }
    }

    #[test]
    fn a_base_that_would_not_answer_leaves_the_systems_null_and_the_rest_said() {
        let status = status_value(&read(None));
        for key in ["booted", "staged", "rollback"] {
            assert_eq!(status[key], Value::Null, "{key}");
        }
        assert_eq!(status["rebootRequired"], json!(false));
        assert_eq!(
            status["image"],
            json!("https://intentic.dev/os/system:stable")
        );
        assert_eq!(status["channel"], json!("stable"));
        assert_eq!(status["edition"], json!("server"));
    }
}
