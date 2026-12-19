import { dirname, join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import type { PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { z } from "zod";
import { privacyShieldDocument } from "../privacy/privacy-policy.js";
import { newestRunDocument } from "../store/newest-run.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { NIGHT_HOURS_BEFORE_ON, settingsDocument } from "./settings-store.js";

// New sandboxes start with the privacy shield masking and the project map (2026-11-04), and with night hours on
// (2026-12-19); a sandbox that ran before either change keeps what it had. A file that names a key keeps its value, and
// one that does not reads the old default (settings-store.ts pins it; a policy without `mode` reads off anyway). What
// neither covers is a file never written, which reads as the new answer: so a sandbox whose newest-run stamp names a
// release from before a change, and never wrote one of these files, gets the old values written down once, here. A
// sandbox stamped with no release (a first boot, or only ever run by a dev build) is read as new.
//
// The release each change shipped after. The decision cannot wait for the stamp to move, since the first boot of a newer
// release moves it; it is written down on that boot instead, after which the file exists and the step settles.
const SHIELD_AND_MAP_BEFORE = "1.394.0";
const NIGHT_HOURS_BEFORE = "1.461.0";

const StampSchema = z.object({ version: z.string().optional().catch(undefined) });

const stampVersion = (text: string | undefined): string | undefined => (text === undefined ? undefined : parseJsonWith(text, StampSchema)?.version);

const ranBefore = (version: string | undefined, cutOff: string): boolean => version !== undefined && version !== "0.0.0" && !isNewer(version, cutOff);

const spelled = (value: Partial<SandboxSettings> | Partial<PrivacyShieldPolicy>): string => `${JSON.stringify(value, undefined, 2)}\n`;

const current = SandboxSettingsSchema.parse({});

export const earlierDefaultsStep = defineStep({
    id: "earlier-defaults-2026-11",
    describe: "writes down the privacy shield, project map and night hours defaults a sandbox from before them ran on, where it never saved them",
    plan: async ({ roots, read, kind }) => {
        const version = stampVersion(await read(join(roots.workspace, newestRunDocument.path)));
        const map = ranBefore(version, SHIELD_AND_MAP_BEFORE);
        const night = ranBefore(version, NIGHT_HOURS_BEFORE);
        if (!map && !night) {
            return undefined;
        }
        // A pin reads any key a file leaves out as its old value, so a settings file written here names both keys: the old
        // one where the sandbox ran before that change, today's default where it did not (pinned-defaults.integration.test.ts).
        const owed = [
            {
                path: join(roots.workspace, settingsDocument.path),
                text: spelled({ workspaceMap: map ? false : current.workspaceMap, nightHours: night ? NIGHT_HOURS_BEFORE_ON : current.nightHours }),
                changes: [...(map ? ["keeps the project map off"] : []), ...(night ? ["keeps night hours off"] : [])],
            },
            ...(map ? [{ path: join(roots[privacyShieldDocument.root], privacyShieldDocument.path), text: spelled({ mode: "off" }), changes: ["keeps the privacy shield off"] }] : []),
        ];
        const writes = new Map<string, string>();
        const changes: string[] = [];
        for (const file of owed) {
            // Only into a folder that is there: a step writes no directories, and a sandbox without the folder never ran
            // far enough to hold a setting.
            if ((await read(file.path)) === undefined && (await kind(dirname(file.path))) === "directory") {
                writes.set(file.path, file.text);
                changes.push(...file.changes);
            }
        }
        return writes.size === 0 ? undefined : { changes, writes };
    },
});
