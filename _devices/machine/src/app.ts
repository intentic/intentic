import { agentException } from "@intentic/local-agent";
import { buildApplication, text_en } from "@stricli/core";
import { commands } from "./commands.js";
import { MACHINE_VERSION } from "./version.js";

// The intentic-machine CLI: `device setup` (redeem a device card's pairing and stay connected at login),
// `sync setup` (redeem a sync pairing made in Devices and keep a folder + ports mirrored), then the shared
// residency: `run` (the one background agent for both), `status`, `upgrade`, `uninstall`, and `sandbox`, ic's own
// verbs for this machine's sandboxes. Command names map to kebab-case flags per stricli's scanner.
export const app = buildApplication(commands, {
        name: "intentic-machine",
        // `--version`/`-v` is what a person types; the `version` command stays because the release build and `upgrade`
        // parse its bare string, which a flag's framing would break.
        versionInfo: { currentVersion: MACHINE_VERSION },
        scanner: { caseStyle: "allow-kebab-for-camel" },
        // A failure reads as the sentence the command threw, not as frames inside a compiled binary (agentException).
        // Every local command ends a throw as the protocol's stop itself (cli-ui.ts, buildCommand); this is only the
        // fallback for one that escapes it, in the same `error: ` words the desktop app reads.
        localization: {
            text: {
                ...text_en,
                formatException: agentException,
                exceptionWhileRunningCommand: (exc: unknown) => `error: ${agentException(exc)}`,
            },
        },
    },
);
