use std::collections::BTreeMap;

use serde_json::Value;

use crate::sandbox::identity;

/* WHETHER A NEW BUILD CAN GO INTO THE RUNNING CONTAINER, decided from what Docker says of both images.

Only when the new build is the running one with layers added on top. That is the usual shape of an approved change:
the base is the same image, every step the sandbox already ran is the same step (BuildKit's cache hands back the very
same layers for it), and the owner's new blocks come after them. Then the files the container lacks are exactly the new
layers' files, and putting them in place is all a recreate from the new build would have changed on disk.

Anything else waits for Rebuild, which recreates the container: a block edited or removed in the middle (the layers below
the new ones differ), a new base image, a runtime flag the overlay asks for (`--privileged` and `--gpus` are given when
the container is created), or a change to how the container starts (its entrypoint, command, user, working directory,
declared volumes or stop signal). The reason comes back in words, for the owner. */

/// What a live apply compares of one image: its layers by content (Docker's diff ids, bottom first) and its config.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Image {
    pub id: String,
    pub layers: Vec<String>,
    pub config: Value,
}

impl Image {
    /// One object of `docker image inspect`'s answer.
    pub fn from_inspect(value: &Value) -> Option<Image> {
        let layers: Vec<String> = value["RootFS"]["Layers"]
            .as_array()?
            .iter()
            .filter_map(|layer| layer.as_str().map(str::to_string))
            .collect();
        Some(Image {
            id: value["Id"].as_str()?.to_string(),
            layers,
            config: value["Config"].clone(),
        })
    }

    /// The image's `ENV`, as `NAME=value` entries.
    pub fn env(&self) -> Vec<String> {
        strings(&self.config["Env"])
    }

    /// The base this build was made on, by the label ic's overlay builds carry (identity.rs).
    fn base_id(&self) -> Option<&str> {
        self.config["Labels"][identity::BASE_ID_LABEL]
            .as_str()
            .filter(|id| !id.is_empty())
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.as_str().map(str::to_string))
        .collect()
}

/// What to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Put these layers (diff ids, in order) into the container; none when the new build only changes `ENV`.
    Apply { layers: Vec<String> },
    /// Leave it to Rebuild, for this reason.
    Refuse(String),
}

/// The image config fields that decide how a container starts, which only a recreate can change, with the owner's word
/// for each.
pub(crate) const START_FIELDS: [(&str, &str); 6] = [
    ("Entrypoint", "its entrypoint"),
    ("Cmd", "its start command"),
    ("User", "the user it runs as"),
    ("WorkingDir", "its working directory"),
    ("Volumes", "the volumes it declares"),
    ("StopSignal", "its stop signal"),
];

/// An absent field and an empty one say the same: Docker writes `null`, `""` and `[]` for nothing set.
pub(crate) fn settled(value: &Value) -> Value {
    match value {
        Value::String(text) if text.is_empty() => Value::Null,
        Value::Array(items) if items.is_empty() => Value::Null,
        Value::Object(fields) if fields.is_empty() => Value::Null,
        other => other.clone(),
    }
}

/// The runtime flags `# intentic:runtime` lines ask for, each once, in the order first asked.
pub fn runtime_tokens(lines: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    for line in lines.lines() {
        let Some(rest) = line.strip_prefix("# intentic:runtime ") else {
            continue;
        };
        for token in rest.split_whitespace() {
            if !tokens.iter().any(|seen| seen == token) {
                tokens.push(token.to_string());
            }
        }
    }
    tokens
}

/// The decision, pure over both images and the runtime flags each asks for: `running_runtime` what the container was
/// created with (its SANDBOX_OVERLAY_RUNTIME), `new_runtime` what the new overlay's directive lines ask for.
pub fn decide(
    running: &Image,
    new: &Image,
    running_runtime: &[String],
    new_runtime: &[String],
) -> Verdict {
    let mut was: Vec<&String> = running_runtime.iter().collect();
    let mut asks: Vec<&String> = new_runtime.iter().collect();
    was.sort();
    was.dedup();
    asks.sort();
    asks.dedup();
    if was != asks {
        let said = |tokens: &[&String]| {
            if tokens.is_empty() {
                "none".to_string()
            } else {
                tokens
                    .iter()
                    .map(|t| t.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            }
        };
        return Verdict::Refuse(format!(
            "the runtime flags it asks for change ({} now, {} after), and those are given only when the container is created",
            said(&was),
            said(&asks)
        ));
    }
    for (field, words) in START_FIELDS {
        if settled(&running.config[field]) != settled(&new.config[field]) {
            return Verdict::Refuse(format!(
                "it changes {words}, which only a new container takes"
            ));
        }
    }
    if let (Some(was), Some(now)) = (running.base_id(), new.base_id()) {
        if was != now {
            return Verdict::Refuse(
                "it is built on a different base image than the one this sandbox runs".to_string(),
            );
        }
    }
    if !identity::is_built_on(&new.layers, &running.layers) {
        return Verdict::Refuse(
            "the new build does not add to the one running: a step this sandbox already runs was changed or removed, or Docker ran it again instead of reusing its cached layers"
                .to_string(),
        );
    }
    Verdict::Apply {
        layers: new.layers[running.layers.len()..].to_vec(),
    }
}

/// Names a recipe's `ENV` never decides for a running sandbox: the run contract's own, which the container was started
/// with.
const RESERVED_PREFIXES: [&str; 3] = ["SANDBOX_", "INTENTIC_", "HOST_"];

fn pairs(entries: &[String]) -> BTreeMap<&str, &str> {
    entries
        .iter()
        .filter_map(|entry| entry.split_once('='))
        .collect()
}

/// The `ENV` values the new build sets that processes started in the running container should see from now on: every
/// name the new image sets to something other than the image the container was created from set (`created`), unless the
/// container was started with its own value for it (a `docker run -e` wins over an image's `ENV` in a recreate too).
/// With `created` unknown, the container's own environment stands in for it. Pure.
pub fn env_changes(
    created: Option<&[String]>,
    container: &[String],
    new: &[String],
) -> BTreeMap<String, String> {
    let created = created.map(pairs);
    let container = pairs(container);
    let mut changes = BTreeMap::new();
    for (name, value) in pairs(new) {
        if RESERVED_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
        {
            continue;
        }
        let had = container.get(name).copied();
        let changed = match &created {
            Some(created) => {
                let image_had = created.get(name).copied();
                image_had != Some(value) && (had.is_none() || had == image_had)
            }
            None => had != Some(value),
        };
        if changed {
            changes.insert(name.to_string(), value.to_string());
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn image(layers: &[&str], config: Value) -> Image {
        Image {
            id: format!("sha256:{}", layers.len()),
            layers: layers.iter().map(|l| l.to_string()).collect(),
            config,
        }
    }

    fn config() -> Value {
        json!({ "Entrypoint": ["/entry"], "Cmd": null, "User": "", "WorkingDir": "/", "Labels": { identity::BASE_ID_LABEL: "sha256:base" } })
    }

    #[test]
    fn appended_layers_are_applied_in_order() {
        let running = image(&["a", "b"], config());
        let new = image(&["a", "b", "c", "d"], config());
        assert_eq!(
            decide(&running, &new, &[], &[]),
            Verdict::Apply {
                layers: vec!["c".to_string(), "d".to_string()]
            }
        );
    }

    #[test]
    fn the_same_layers_apply_nothing_but_still_apply() {
        let running = image(&["a", "b"], config());
        assert_eq!(
            decide(&running, &running.clone(), &[], &[]),
            Verdict::Apply { layers: vec![] }
        );
    }

    #[test]
    fn a_step_changed_below_the_new_ones_is_refused() {
        let running = image(&["a", "b", "c"], config());
        for layers in [
            &["a", "x", "c", "d"][..],
            &["a", "b"][..],
            &["a", "c", "d"][..],
        ] {
            let verdict = decide(&running, &image(layers, config()), &[], &[]);
            assert!(
                matches!(verdict, Verdict::Refuse(ref why) if why.contains("changed or removed")),
                "{layers:?}: {verdict:?}"
            );
        }
    }

    #[test]
    fn a_new_base_is_refused_by_its_label() {
        let running = image(&["a"], config());
        let mut moved = config();
        moved["Labels"][identity::BASE_ID_LABEL] = json!("sha256:other");
        let verdict = decide(&running, &image(&["a", "b"], moved), &[], &[]);
        assert!(
            matches!(verdict, Verdict::Refuse(ref why) if why.contains("different base")),
            "{verdict:?}"
        );
    }

    #[test]
    fn a_runtime_flag_change_is_refused_and_order_does_not_count() {
        let running = image(&["a"], config());
        let new = image(&["a", "b"], config());
        let gpus = vec!["--gpus=all".to_string()];
        let both = vec!["--privileged".to_string(), "--gpus=all".to_string()];
        assert!(
            matches!(decide(&running, &new, &[], &gpus), Verdict::Refuse(ref why) if why.contains("runtime flags"))
        );
        assert!(matches!(
            decide(&running, &new, &both, &gpus),
            Verdict::Refuse(_)
        ));
        let reversed = vec!["--gpus=all".to_string(), "--privileged".to_string()];
        assert!(matches!(
            decide(&running, &new, &both, &reversed),
            Verdict::Apply { .. }
        ));
    }

    #[test]
    fn a_change_to_how_the_container_starts_is_refused() {
        let running = image(&["a"], config());
        for (field, value) in [
            ("Entrypoint", json!(["/other"])),
            ("Cmd", json!(["sh"])),
            ("User", json!("agent")),
            ("WorkingDir", json!("/work")),
            ("Volumes", json!({ "/data": {} })),
            ("StopSignal", json!("SIGINT")),
        ] {
            let mut changed = config();
            changed[field] = value;
            let verdict = decide(&running, &image(&["a", "b"], changed), &[], &[]);
            assert!(
                matches!(verdict, Verdict::Refuse(_)),
                "{field}: {verdict:?}"
            );
        }
        // Nothing set reads the same however Docker spells it.
        let mut spelled = config();
        spelled["Cmd"] = json!([]);
        spelled["User"] = Value::Null;
        assert!(matches!(
            decide(&running, &image(&["a", "b"], spelled), &[], &[]),
            Verdict::Apply { .. }
        ));
    }

    #[test]
    fn runtime_tokens_are_read_off_directive_lines_once_each() {
        let overlay = "FROM x\n# intentic:runtime --privileged\nRUN true\n# intentic:runtime --privileged --gpus=all\n#intentic:runtime --nope";
        assert_eq!(runtime_tokens(overlay), vec!["--privileged", "--gpus=all"]);
    }

    fn list(entries: &[&str]) -> Vec<String> {
        entries.iter().map(|e| e.to_string()).collect()
    }

    #[test]
    fn env_changes_are_the_new_images_own_unless_the_container_set_them() {
        let created = list(&["PATH=/usr/bin", "LANG=C", "KEEP=1"]);
        let container = list(&[
            "PATH=/usr/bin",
            "LANG=pl_PL",
            "KEEP=1",
            "SANDBOX_IMAGE=a",
            "TOKEN=t",
        ]);
        let new = list(&[
            "PATH=/opt/tool/bin:/usr/bin",
            "LANG=en_US",
            "KEEP=1",
            "JAVA_HOME=/opt/jdk",
            "SANDBOX_IMAGE=b",
            "TOKEN=image",
        ]);
        let changes = env_changes(Some(&created), &container, &new);
        assert_eq!(
            changes,
            BTreeMap::from([
                ("JAVA_HOME".to_string(), "/opt/jdk".to_string()),
                ("PATH".to_string(), "/opt/tool/bin:/usr/bin".to_string()),
            ])
        );
        // Without the image the container was created from, the container's own values stand in for it.
        let guessed = env_changes(None, &container, &new);
        assert!(
            guessed.contains_key("LANG")
                && guessed.contains_key("TOKEN")
                && !guessed.contains_key("KEEP")
        );
    }
}
