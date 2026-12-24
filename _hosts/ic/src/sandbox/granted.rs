//! WHAT THIS COMPUTER GAVE A SANDBOX, AND WHAT A RECIPE MAY ASK BESIDE IT.
//!
//! A recipe names the privileges its tools need (`# intentic:runtime --privileged`), and it is a file on the sandbox's
//! own volume. The owner reviews one by its hash, which `ic sandbox rebuild` is handed; an update, a rollback, a dev
//! rebuild and a restart build or read whatever the volume holds then, with nobody reading it. Those keep the
//! privileges the container was started with here and add none.

use serde_json::Value;

use crate::docker;
use crate::sandbox::at_rest;
use crate::ui;

const PREFIX: &str = "# intentic:runtime ";

/// The privileges a container was started with.
#[derive(Debug, Default, PartialEq)]
pub struct Granted {
    pub privileged: bool,
    pub gpus: bool,
    /// Capabilities, without docker's `CAP_`.
    pub caps: Vec<String>,
    /// Device nodes, by their path on this computer.
    pub devices: Vec<String>,
    /// Those its run line named, whether or not this computer could give them: a GPU that was missing that day is
    /// asked for again.
    pub named: Vec<String>,
}

/// A recipe without the privileges it may not bring, and those.
#[derive(Debug, PartialEq)]
pub struct Kept {
    pub recipe: String,
    pub withheld: Vec<String>,
}

const STARTED_WITH: &str = "{{.HostConfig.Privileged}}\n{{json .HostConfig.CapAdd}}\n{{json .HostConfig.Devices}}\n{{json .HostConfig.DeviceRequests}}";

/// What `container` was started with, as docker holds it. A container that cannot be read was granted nothing.
pub fn of_container(container: &str) -> Granted {
    let mut granted = started_with(&docker::inspect(container, STARTED_WITH).unwrap_or_default());
    if let Ok(env) = docker::given_env_nul(container) {
        for name in ["SANDBOX_OVERLAY_RUNTIME", "SANDBOX_RUNTIME"] {
            let line = at_rest::env_value(&env, name).unwrap_or_default();
            granted
                .named
                .extend(line.split_whitespace().map(str::to_string));
        }
    }
    granted
}

/// The four lines [`of_container`] asks for.
fn started_with(said: &str) -> Granted {
    let lines: Vec<&str> = said.lines().collect();
    let [privileged, caps, devices, requests, ..] = lines[..] else {
        return Granted::default();
    };
    Granted {
        privileged: privileged.trim() == "true",
        gpus: list(requests)
            .iter()
            .filter_map(|request| request["Capabilities"].as_array())
            .flatten()
            .filter_map(Value::as_array)
            .flatten()
            .any(|one| one == "gpu"),
        caps: list(caps)
            .iter()
            .filter_map(Value::as_str)
            .map(|name| name.strip_prefix("CAP_").unwrap_or(name).to_string())
            .collect(),
        devices: list(devices)
            .iter()
            .filter_map(|device| device["PathOnHost"].as_str())
            .map(str::to_string)
            .collect(),
        named: Vec::new(),
    }
}

fn list(json: &str) -> Vec<Value> {
    serde_json::from_str(json).unwrap_or_default()
}

impl Granted {
    /// Whether `token` asks for nothing the container did not have. A privileged one had every capability and device
    /// node; its GPUs are a request of their own.
    pub fn holds(&self, token: &str) -> bool {
        let has = |list: &[String], one: &str| list.iter().any(|held| held == one);
        if has(&self.named, token) {
            return true;
        }
        match token {
            "--privileged" => self.privileged,
            "--gpus=all" => self.gpus,
            _ => {
                if let Some(cap) = token.strip_prefix("--cap-add=") {
                    self.privileged || has(&self.caps, cap)
                } else if let Some(device) = token.strip_prefix("--device=") {
                    self.privileged || has(&self.devices, device)
                } else {
                    false
                }
            }
        }
    }

    /// The recipe as it may be built and run beside what was granted. One that asks for nothing new comes back byte for
    /// byte, and so with the hash it had. One that does has another hash, which is how the sandbox's own daemon sees
    /// that its recipe is not the one in force, and offers it for approval.
    pub fn keep(&self, recipe: &str) -> Kept {
        let mut lines: Vec<String> = Vec::new();
        let mut withheld: Vec<String> = Vec::new();
        for line in recipe.split('\n') {
            let Some(asked) = line.strip_prefix(PREFIX) else {
                lines.push(line.to_string());
                continue;
            };
            let (held, refused): (Vec<&str>, Vec<&str>) = asked
                .split_whitespace()
                .partition(|token| self.holds(token));
            if refused.is_empty() {
                lines.push(line.to_string());
            } else if !held.is_empty() {
                lines.push(format!("{PREFIX}{}", held.join(" ")));
            }
            for token in refused {
                if !withheld.iter().any(|one| one == token) {
                    withheld.push(token.to_string());
                }
            }
        }
        if withheld.is_empty() {
            return Kept {
                recipe: recipe.to_string(),
                withheld,
            };
        }
        Kept {
            recipe: lines.join("\n"),
            withheld,
        }
    }
}

impl Kept {
    /// Says what was left out of a recipe, and how the owner gives it.
    pub fn say(&self, slug: &str) {
        if self.withheld.is_empty() {
            return;
        }
        ui::warn(&format!(
            "the environment of {slug} asks for {}, which this sandbox was never given on this computer, so it runs without it. If it is yours: approve it on the Environment card and run the command it shows.",
            self.withheld.join(" ")
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::World;

    const PLAIN: &str = "false\nnull\n[]\n[]";

    fn texts(list: &[&str]) -> Vec<String> {
        list.iter().map(|one| one.to_string()).collect()
    }

    #[test]
    fn a_recipe_that_asks_for_nothing_new_comes_back_byte_for_byte() {
        let granted = Granted {
            privileged: true,
            named: texts(&["--gpus=all"]),
            ..Granted::default()
        };
        for recipe in [
            "",
            "FROM x\nRUN y",
            "FROM x\r\n# intentic:runtime --privileged\r\nRUN y\n\n",
            "FROM x\n# intentic:runtime   --privileged\t--gpus=all \n# intentic:runtime \n#intentic:runtime --other\nRUN y\n",
        ] {
            let kept = granted.keep(recipe);
            assert_eq!(kept.recipe, recipe);
            assert!(kept.withheld.is_empty(), "{kept:?}");
        }
    }

    #[test]
    fn a_privilege_the_sandbox_never_had_is_left_out_of_its_recipe_and_the_rest_stands() {
        let recipe = "FROM x\n# intentic:runtime --gpus=all --privileged\n# intentic:runtime --privileged\nRUN y\n";
        let gpus = Granted {
            gpus: true,
            ..Granted::default()
        };
        assert_eq!(
            gpus.keep(recipe),
            Kept {
                recipe: "FROM x\n# intentic:runtime --gpus=all\nRUN y\n".to_string(),
                withheld: texts(&["--privileged"]),
            }
        );
        assert_eq!(
            Granted::default().keep(recipe),
            Kept {
                recipe: "FROM x\nRUN y\n".to_string(),
                withheld: texts(&["--gpus=all", "--privileged"]),
            }
        );
        // The run contract splits on what JavaScript calls a space, U+FEFF among them: two readers could disagree.
        let kept = gpus.keep("FROM x\n# intentic:runtime --gpus=all\u{FEFF}--privileged\n");
        assert_eq!(kept.recipe, "FROM x\n");
        assert_eq!(kept.withheld.len(), 1);
    }

    #[test]
    fn what_docker_says_of_a_container_is_what_it_was_granted() {
        let granted = started_with(
            r#"false
["SYS_ADMIN","CAP_NET_ADMIN"]
[{"PathOnHost":"/dev/net/tun","PathInContainer":"/dev/net/tun"}]
[{"Driver":"","Count":-1,"Capabilities":[["gpu"]]}]"#,
        );
        assert_eq!(
            granted,
            Granted {
                gpus: true,
                caps: texts(&["SYS_ADMIN", "NET_ADMIN"]),
                devices: texts(&["/dev/net/tun"]),
                ..Granted::default()
            }
        );
        for token in ["--gpus=all", "--cap-add=NET_ADMIN", "--device=/dev/net/tun"] {
            assert!(granted.holds(token), "{token}");
        }
        for token in [
            "--privileged",
            "--cap-add=ALL",
            "--device=/dev/sda",
            "--pid=host",
            "",
        ] {
            assert!(!granted.holds(token), "{token}");
        }
        // A privileged container has every device and capability; the GPUs are asked for by themselves.
        let whole = started_with("true\nnull\nnull\nnull");
        for token in [
            "--privileged",
            "--cap-add=NET_ADMIN",
            "--device=/dev/net/tun",
        ] {
            assert!(whole.holds(token), "{token}");
        }
        assert!(!whole.holds("--gpus=all"));
        assert_eq!(started_with(PLAIN), Granted::default());
        // An answer that is no answer grants nothing.
        for said in ["", "true", "Error: No such object", "true\nnull"] {
            assert_eq!(started_with(said), Granted::default(), "{said:?}");
        }
    }

    #[test]
    fn a_gpu_that_was_missing_when_it_started_is_still_the_sandboxs_to_ask_for() {
        let world = World::new();
        world.docker.said("inspect", format!("{PLAIN}\n"));
        world.environment(
            &[
                "SANDBOX_GPU=unsupported",
                "SANDBOX_OVERLAY_RUNTIME=--gpus=all",
            ],
            &["PATH=/bin"],
        );
        assert!(of_container("c").holds("--gpus=all"));
        assert!(!of_container("c").holds("--privileged"));
    }

    #[test]
    fn an_image_that_says_what_it_was_granted_is_not_believed() {
        // `ENV SANDBOX_OVERLAY_RUNTIME=…` in a recipe the sandbox wrote.
        for name in ["SANDBOX_OVERLAY_RUNTIME", "SANDBOX_RUNTIME"] {
            let world = World::new();
            world.docker.said("inspect", format!("{PLAIN}\n"));
            let said = format!("{name}=--privileged");
            world.environment(&["A=1"], &["PATH=/bin", &said]);
            assert_eq!(of_container("c"), Granted::default(), "{name}");
        }
        // Nor is anybody's word taken when the two cannot be told apart.
        let world = World::new();
        world.docker.said("inspect", format!("{PLAIN}\n"));
        world.environment(&["SANDBOX_RUNTIME=--privileged"], &[]);
        world.docker.refused(
            "image inspect --format {{range .Config.Env}}",
            "no such image",
        );
        assert_eq!(of_container("c"), Granted::default());
    }
}
