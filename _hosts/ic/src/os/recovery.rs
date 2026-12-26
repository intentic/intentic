use std::time::Duration;

use serde_json::{json, Value};

use super::base;
use crate::util::Result;

/* THE DISK'S RECOVERY KEY, for the day this machine's TPM cannot unlock its disk (a new board, changed Secure Boot
settings). The base (base.rs) makes it at install, keeps it and never forgets it. It gives the key to root, and for
anyone else it writes it on the machine's own screen, so there `show` as the owner answers where to look. */

/// How long the base may take to answer.
const LIMIT: Duration = Duration::from_secs(10);

/// The volume the key opens, as the base names it.
const VOLUME: &str = "intentic-data";

/// `ic os recovery show [--json]`.
pub fn show(json: bool) -> Result<()> {
    #[cfg(target_os = "linux")]
    if super::screen::from_an_agent() {
        crate::util::bail!("Disk recovery is available only to the owner at the machine.");
    }
    if json {
        crate::ui::send_human_to_stderr();
    }
    // Only an encrypted disk has one; the base answers no key when it put it on the machine's screen instead.
    let key = if base::question("Status")?["guard"] == "nothing" {
        None
    } else {
        let said = base::told(&json!("RecoveryKey"), LIMIT)?;
        let Some(key) = said["RecoveryKey"]["key"].as_str() else {
            crate::ui::done("The disk's recovery key is on this machine's own screen now.");
            return Ok(());
        };
        Some(key.to_string())
    };
    if json {
        super::emit_json(&answer(key.as_deref()));
        return Ok(());
    }
    crate::ui::report("Disk recovery", None);
    let Some(key) = key else {
        crate::ui::note("This machine has no saved disk recovery key.");
        return Ok(());
    };
    crate::ui::note("The disk's recovery key, for the day this machine's TPM cannot unlock it:");
    // Whole on its own line, to copy.
    crate::ui::fields(&[(format!("Recovery key ({VOLUME})"), key)]);
    crate::ui::note(
        "Write it down and keep it away from the machine. This machine keeps it, and shows it again when the paper is lost.",
    );
    Ok(())
}

/// `{recoveryKeys: [{volume, key}]}`, empty on a machine whose disk opens by itself. Pure.
fn answer(key: Option<&str>) -> Value {
    let keys: Vec<Value> = key
        .map(|key| json!({ "volume": VOLUME, "key": key }))
        .into_iter()
        .collect();
    json!({ "recoveryKeys": keys })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_contract_example_is_the_shape_made_here() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        let examples = golden["recovery"].as_array().expect("recovery examples");
        assert_eq!(examples.len(), 2);
        for example in examples {
            assert_eq!(&answer(example["recoveryKeys"][0]["key"].as_str()), example);
        }
    }
}
