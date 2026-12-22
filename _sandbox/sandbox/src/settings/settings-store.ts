import { SETTINGS_HISTORY } from "@intentic/sandbox-contract/schemas/settings-history";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { followsOrigin, handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import type { Pin } from "../compliance/org-pins.js";
import { pinDefault } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { stateRelPath } from "../state-paths.js";
import { subscribeWorkspaceChanges } from "../workspace/watch/workspace-watch.js";

// The sandbox-owned agent-settings manifest (<workspace>/.intentic/config/settings.json). Mirrors the automations
// store: a small JSON file the /settings routes edit and streamAgent reads. No secrets, so not on the denylist.
// It holds only what differs from the defaults (`sparse`): `get` fills in the rest, so a key the file names was chosen,
// and a new default reaches every sandbox that never chose. Until 2026-12-21 every save wrote all of them; such a file is
// pruned as it is read (`wholeSavesPruned` in SETTINGS_HISTORY) and written so by its next save.

// Its conversions are the contract's (SETTINGS_HISTORY), shared with a sandbox.toml's [settings] table, then this file's
// own: the project map turned on for new sandboxes on 2026-11-04, and a file from before that does not name it keeps it
// off. Here, not in the shared list, so a new sandbox's sandbox.toml that leaves it out gets the new default. A file
// never written at all is earlier-defaults-step.ts's. Night hours had a pin like it for one release (2026-12-19), until
// every sandbox took them on (2026-12-20, `nightHours.daily` in SETTINGS_HISTORY).
export const settingsDocument = defineDocument({
    path: stateRelPath(".intentic/config/settings.json"),
    schema: SandboxSettingsSchema,
    // allow(stored-history): the nightHours pin is retired; the off it wrote converts to the new default like any stored `on`
    history: [...SETTINGS_HISTORY, pinDefault("workspaceMap", false)],
    sparse: true,
});

// What a write found and what it left, both as `get` answers them.
export interface SettingsWrite {
    readonly before: SandboxSettings;
    readonly after: SandboxSettings;
}

export interface SandboxSettingsStore {
    readonly get: () => Promise<SandboxSettings>;
    // `get` plus whether the value stands in for a file this build could not read; boot acts on nothing it did not read.
    readonly load: () => Promise<{ readonly settings: SandboxSettings; readonly unreadable: boolean }>;
    // Every setting at once: one the given settings hold at its default is no longer chosen.
    readonly set: (settings: SandboxSettings) => Promise<SettingsWrite>;
    // Changes the fields `change` answers and no other, worked out from the settings as they stand under the file's own
    // queue, so a save made meanwhile is never written over; none writes nothing.
    readonly patch: (change: (current: SandboxSettings) => Partial<SandboxSettings>) => Promise<SettingsWrite>;
    // Hears every write once it is down; answers the unsubscribe. What a pass that acts by a setting (the resume pass's
    // answers to a wall) re-reads on, instead of on its next beat (2026-10-20).
    readonly onSet: (listener: () => void) => () => void;
}

// A HANDS-OFF SANDBOX'S RULES STAND (sandbox-mode.ts): while `mode` says hands-off, the land, version and back-up rules
// are in the table and switched on, and following the remote is on (followsOrigin), whatever the file holds, so the
// land, its version commit, the back-up push, the follow and the Agent tab all read one set of settings. On a read only
// in what is handed back, never written to the file: settings.json is tracked, and an uncommitted edit to it in the main
// tree reads as the owner's own and refuses the next land. A save writes them down, unless they would take the list
// past what the schema holds (a hand-edited file already at its limit), where the read keeps applying them instead of
// the write failing. Before the organisation's pins on both paths, so a pin on the rules still wins.
const asRun = (settings: SandboxSettings): SandboxSettings => {
    if (settings.mode !== "hands-off") {
        return settings;
    }
    const rules = handsOffRules(settings.rules);
    const followOrigin = followsOrigin(settings.mode, settings.followOrigin);
    return rules === settings.rules && followOrigin === settings.followOrigin ? settings : { ...settings, rules, followOrigin };
};

const asWritten = (settings: SandboxSettings): SandboxSettings => {
    const run = asRun(settings);
    return run === settings || SandboxSettingsSchema.safeParse(run).success ? run : settings;
};

// `pin` is the organisation's (compliance/org-pins.ts): with it, every read is the file with the organisation's pinned values
// applied, a read that finds the file looser writes the pinned values back, and every write is stored pinned. Without
// it (a personal sandbox's composition still passes one; a policy-less pin changes nothing) the file is read as is.
export const fileSandboxSettingsStore = (path: string, pin?: Pin<SandboxSettings>, warn?: (message: string, error: Error) => void): SandboxSettingsStore => {
    const file = openDocument(settingsDocument, path, {
        // Unknown keys reported rather than a bare parse: this is the manifest a person is most likely to open and
        // edit, and a misspelled flag would otherwise be stripped in silence and simply never take effect.
        unknownKeys: true,
        // Applied when the file is absent or unreadable. The defaults live on the schema, so parsing an empty object is the schema's OWN answer for "nothing was written
        // yet" rather than a second copy of the shape that could drift from it. A manifest that predates a flag
        // keeps every pick it DOES carry, the missing key reads as that flag's default.
        fallback: () => SandboxSettingsSchema.parse({}),
        // The one manifest the owner edits by hand: a version this build cannot parse is theirs to fix, never replaced.
        onUnreadable: "refuse",
    });
    // The pinned value, converging the file in the background when it was found looser. The convergence re-pins what the
    // file holds by then, under the file's own queue, so it can never write back a value a save replaced meanwhile.
    const pinned = async (stored: SandboxSettings, unreadable: boolean): Promise<SandboxSettings> => {
        if (pin === undefined) {
            return asRun(stored);
        }
        const outcome = await pin(asRun(stored));
        if (outcome.loosened.length > 0 && !unreadable) {
            void file.update(outcome.reapply).catch((error: Error) => warn?.("settings: writing the organisation's pinned values back failed", error));
        }
        return outcome.value;
    };
    const written = new Set<() => void>();
    const patch: SandboxSettingsStore["patch"] = async (change) => {
        let before = asRun(await file.read());
        // The pins are asked for before the queue is taken, since asking waits; what they hold is applied inside it.
        const held = pin === undefined ? (settings: SandboxSettings) => settings : (await pin(before)).reapply;
        let asked = before;
        let after = before;
        await file.update((stored) => {
            before = held(asRun(stored));
            const fields = change(before);
            asked = Object.keys(fields).length === 0 ? before : asWritten({ ...before, ...fields });
            after = held(asked);
            return asked === before ? stored : after;
        });
        if (asked !== before) {
            // As a read does of the file: a write that asked for something looser than the pins is recorded, and held to them.
            await pin?.(asked);
            for (const listener of written) {
                listener();
            }
        }
        return { before, after };
    };
    return {
        get: async () => {
            const { value, unreadable } = await file.state();
            return pinned(value, unreadable);
        },
        load: async () => {
            const { value, unreadable } = await file.state();
            return { settings: await pinned(value, unreadable), unreadable };
        },
        set: (settings) => patch(() => settings),
        patch,
        onSet: (listener) => {
            written.add(listener);
            return () => {
                written.delete(listener);
            };
        },
    };
};

/**
 * Every save through the store and every edit of settings.json the workspace watcher sees (a hand edit, an agent's), for
 * a reader that must notice a change however it came, at once rather than on a beat. Answers the unsubscribe.
 */
export const onSettingsFileChange = (store: Pick<SandboxSettingsStore, "onSet">, listener: () => void): (() => void) => {
    const stops = [
        store.onSet(listener),
        subscribeWorkspaceChanges((paths) => {
            if (paths.includes(settingsDocument.path)) {
                listener();
            }
        }),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
