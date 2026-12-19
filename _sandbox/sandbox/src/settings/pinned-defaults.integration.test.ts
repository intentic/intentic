import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import pino from "pino";
import { stateSteps } from "../bootstrap/state-registry.js";
import { clearNewestRun, newestRunDocument } from "../store/newest-run.js";
import { convergeState, resetStateStatus, type StateRoots } from "../store/evolution/state-convergence.js";
import { fileSandboxSettingsStore, settingsDocument } from "./settings-store.js";

// Every key the settings file pins (a default turned on for new sandboxes, `pinDefault` in its history) reads its old
// value on a sandbox that ran a release up to the change and never saved settings, and the new default on one that ran
// a later release, after the registered boot steps, whatever other pins exist. A pin reads any key a file leaves out as
// its old value, so a boot step that writes a file naming one pinned key and not another moves the other's cut-off too:
// the lean-builds change (2026-12) nearly turned the project map off for every sandbox made between 1.394.0 and 1.437.0
// that way. Adding a pin means adding the release it shipped after here, which the type below makes a compile error to
// forget.
type PinnedKey = Extract<(typeof settingsDocument.history)[number], { kind: "pinDefault" }>["key"];
const SHIPPED_AFTER = { workspaceMap: "1.394.0", nightHours: "1.461.0" } as const satisfies Record<PinnedKey, string>;

const pinned = settingsDocument.history.flatMap((conversion) => (conversion.kind === "pinDefault" ? [{ key: conversion.key, old: conversion.value }] : []));
const current: Record<string, unknown> = SandboxSettingsSchema.parse({});

const nextRelease = (version: string): string => {
    const [major, minor] = version.split(".").map(Number);
    return `${major}.${(minor ?? 0) + 1}.0`;
};

const logger = pino({ level: "silent" });
const made: string[] = [];
afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A sandbox that last ran `stamp` (none: a first boot) and never saved settings, booted through every registered step.
const booted = async (stamp: string | undefined): Promise<Record<string, unknown>> => {
    const base = await mkdtemp(join(tmpdir(), "pinned-defaults-"));
    made.push(base);
    const roots: StateRoots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "work", "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    if (stamp !== undefined) {
        const stampPath = join(roots.workspace, newestRunDocument.path);
        await mkdir(dirname(stampPath), { recursive: true });
        await writeFile(stampPath, `${JSON.stringify({ version: stamp, engine: 120 })}\n`);
    }
    const settingsPath = join(roots.workspace, settingsDocument.path);
    await mkdir(dirname(settingsPath), { recursive: true });
    await convergeState({ roots, version: "999.0.0", logger, mayWrite: true, documents: [], steps: stateSteps() });
    return { ...(await fileSandboxSettingsStore(settingsPath).get()) };
};

test("every pinned settings key names the release its new default shipped after", () => {
    const keys: string[] = pinned.map(({ key }) => key);
    expect(keys.toSorted()).toEqual(Object.keys(SHIPPED_AFTER).toSorted());
});

describe.each(pinned)("pinned key $key", ({ key, old }) => {
    const cutOff: string = SHIPPED_AFTER[key];

    test("a sandbox from up to the change that never saved settings keeps the old value", async () => {
        expect((await booted(cutOff))[key]).toEqual(old);
    });

    test("a sandbox from the next release that never saved settings reads the new default", async () => {
        expect((await booted(nextRelease(cutOff)))[key]).toEqual(current[key]);
    });

    test("a first boot reads the new default", async () => {
        expect((await booted(undefined))[key]).toEqual(current[key]);
    });
});
