import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { forgetUpstream } from "./engine-channel.js";
import { engineDescriptor } from "./engine-descriptors.js";
import { forgetEngineResolution, noteEngineServing, onEngineCarryOver } from "./engine-resolve.js";
import { activateVersion, engineVersionDir, readEngineState } from "./engine-store.js";
import { checkEngines, type EngineHost, type EngineInstaller, enginesView, revertEngine, setChannel, updateAllEngines, updateEngine } from "./engines.js";

// Pins when the lifecycle installs something and when it deliberately does not, with the download itself faked.

const host = (root: string): EngineHost => ({
    workspace: { root },
    logger: { info: () => undefined, warn: () => undefined } as unknown as EngineHost["logger"],
});

const bless = (engines: Readonly<Record<string, { readonly blessed: string | undefined }>>): void => stubGlobal("fetch", async () => Response.json({ engines }));

// A store copy of opencode; its descriptor asks only for a binary, keeping this about the lifecycle, not npm.
const writeStoreCopy = (version: string): void => {
    const binDir = join(engineVersionDir("opencode", version), "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "opencode"), "#!/bin/sh\necho fixture\n", { mode: 0o755 });
};

const installer = (): EngineInstaller & { calls: string[] } => {
    const calls: string[] = [];
    const install = jest.fn(async (_id: "claude" | "codex" | "cursor" | "opencode" | "translator", version: string) => {
        calls.push(version);
        writeStoreCopy(version);
        await activateVersion("opencode", version);
        forgetEngineResolution("opencode");
        return { ok: true as const, version, reused: false };
    });
    return Object.assign(install as unknown as EngineInstaller, { calls });
};

let workspace: string;

beforeEach(() => {
    process.env["INTENTIC_ENGINES_DIR"] = mkdtempSync(join(tmpdir(), "engines-lifecycle-"));
    workspace = mkdtempSync(join(tmpdir(), "engines-workspace-"));
    forgetEngineResolution();
    forgetUpstream();
    process.env["INTENTIC_ENGINES_LIST_URL"] = "https://example.test/engines.json";
});

afterEach(() => {
    unstubAllGlobals();
    delete process.env["INTENTIC_ENGINES_LIST_URL"];
    forgetUpstream();
});

// On a fresh sandbox the blessed version already is what the image bakes; comparing against the store instead would
// reinstall it on every box.
test("a blessed version the image already bakes installs nothing, and one it does not have is taken", async () => {
    const install = installer();
    bless({ "opencode-v2": { blessed: await engineDescriptor("opencode").baked() } });
    expect(await updateEngine(host(workspace), "opencode", undefined, install)).toBeUndefined();
    expect(install.calls).toEqual([]);

    forgetUpstream();
    bless({ "opencode-v2": { blessed: "9.9.9" } });
    expect(await updateEngine(host(workspace), "opencode", undefined, install)).toEqual({
        ok: true,
        version: "9.9.9",
        source: "store",
        fromNextTurn: true,
    });
    expect(install.calls).toEqual(["9.9.9"]);
    expect((await readEngineState("opencode")).active).toBe("9.9.9");
});

// The translator's state on 2026-12-19: the press installed the new version and moved the pointer, but the proxy waited
// for an idle daemon that never came, so the card kept offering the version and every press after answered "nothing to
// do". The press now carries the live process over, and says what it moved to.
test("an Update the store already holds moves a live process still on the old copy onto it", async () => {
    bless({ "opencode-v2": { blessed: "9.9.9" } });
    const install = installer();
    await updateEngine(host(workspace), "opencode", { version: "9.9.8" }, install);
    noteEngineServing("opencode", { id: "opencode", version: "9.9.8", source: "store", paths: {} });
    const carried: string[] = [];
    const stop = onEngineCarryOver("opencode", async () => {
        const selected = (await readEngineState("opencode")).active;
        if (selected === undefined || selected === carried.at(-1)) {
            return false;
        }
        carried.push(selected);
        noteEngineServing("opencode", { id: "opencode", version: selected, source: "store", paths: {} });
        return true;
    });
    try {
        // The first press: installs, and the process follows at once rather than when no turn is running.
        expect((await updateEngine(host(workspace), "opencode", undefined, install))?.version).toBe("9.9.9");
        expect(carried).toEqual(["9.9.9"]);

        // The state the card was stuck in: selected, not serving. The press moves it without installing again.
        noteEngineServing("opencode", { id: "opencode", version: "9.9.8", source: "store", paths: {} });
        carried.length = 0;
        forgetEngineResolution();
        const stuck = (await enginesView(host(workspace))).engines.find((engine) => engine.id === "opencode");
        expect(stuck?.offered).toEqual({ version: "9.9.9", blessed: true });
        expect(await updateEngine(host(workspace), "opencode", undefined, install)).toEqual({
            ok: true,
            version: "9.9.9",
            source: "store",
            fromNextTurn: true,
        });
        expect(install.calls).toEqual(["9.9.8", "9.9.9"]);
        expect(carried).toEqual(["9.9.9"]);
        const row = (await enginesView(host(workspace))).engines.find((engine) => engine.id === "opencode");
        expect(row?.running).toEqual({ version: "9.9.9", source: "store" });
        expect(row?.offered).toBeUndefined();

        // A revert is the owner's word too: the copy it leaves stops serving now.
        await revertEngine(host(workspace), "opencode");
        expect(carried).toEqual(["9.9.9", "9.9.8"]);
    } finally {
        stop();
        noteEngineServing("opencode", undefined);
    }
});

// "Update all" is the daemon's own batch, not a page's loop: every engine it will reach reads installing from the
// start, in every window, one refusal does not stop the rest, and a second ask while it runs gets the same end.
test("update all marks the whole batch installing, carries on past a refusal, and answers a second ask with the same end", async () => {
    bless({ codex: { blessed: "9.9.9" }, "opencode-v2": { blessed: "9.9.9" } });
    const opencode = installer();
    let refuse: (() => void) | undefined;
    const install: EngineInstaller = async (id, version) => {
        if (id === "codex") {
            await new Promise<void>((resolve) => {
                refuse = resolve;
            });
            return { ok: false, version, reason: "codex 9.9.9 would not launch", quarantined: false };
        }
        return await opencode(id, version);
    };

    const first = updateAllEngines(host(workspace), install);
    const second = updateAllEngines(host(workspace), install);
    await waitFor(() => expect(refuse).toEqual(expect.any(Function)));
    const during = (await enginesView(host(workspace))).engines.filter((engine) => engine.installing === true).map((engine) => engine.id);
    expect(during).toEqual(["codex", "opencode"]);

    refuse?.();
    const outcome = await first;
    expect(await second).toBe(outcome);
    expect(outcome).toEqual({ updated: ["opencode"], failed: [{ id: "codex", error: "codex 9.9.9 would not launch" }] });
    expect(opencode.calls).toEqual(["9.9.9"]);
    forgetEngineResolution();
    expect((await enginesView(host(workspace))).engines.some((engine) => engine.installing === true)).toBe(false);
});

test("a batch that could not read what is on offer does not answer the next press", async () => {
    const unreadable: EngineHost = {
        logger: host(workspace).logger,
        get workspace(): { readonly root: string } {
            throw new Error("the workspace is gone");
        },
    };
    await expect(updateAllEngines(unreadable, installer())).rejects.toThrow("the workspace is gone");
    bless({});
    expect(await updateAllEngines(host(workspace), installer())).toEqual({ updated: [], failed: [] });
});

// The owner's revert sticks: the daily check (the channel's own target) does not put back the version they went back
// from while it is still the blessed one, and choosing it again by hand does.
test("a version the owner went back from is not installed again until they choose it", async () => {
    bless({ "opencode-v2": { blessed: "9.9.9" } });
    const install = installer();
    await updateEngine(host(workspace), "opencode", { version: "9.9.8" }, install);
    await updateEngine(host(workspace), "opencode", undefined, install);
    expect(install.calls).toEqual(["9.9.8", "9.9.9"]);

    await revertEngine(host(workspace), "opencode");
    expect(await updateEngine(host(workspace), "opencode", undefined, install)).toBeUndefined();
    expect(install.calls).toEqual(["9.9.8", "9.9.9"]);
    const reverted = await readEngineState("opencode");
    expect(reverted.active).toBe("9.9.8");
    expect(reverted.quarantined.map((entry) => entry.version)).toEqual(["9.9.9"]);

    await updateEngine(host(workspace), "opencode", { version: "9.9.9" }, install);
    const chosen = await readEngineState("opencode");
    expect(chosen.active).toBe("9.9.9");
    expect(chosen.quarantined).toEqual([]);
});

// The update-anyway path: the caller holds a floor, not a version, since a turn just died on it.
test("a floor is resolved to the lowest published version that clears it", async () => {
    stubGlobal("fetch", async (url: string) =>
        Response.json(url.startsWith("https://registry.npmjs.org/") ? { versions: { "2.0.0": {}, "2.2.0": {}, "2.5.0": {} } } : { engines: { "opencode-v2": { blessed: "2.0.0" } } }),
    );
    const install = installer();
    await updateEngine(host(workspace), "opencode", { floor: "2.2.0" }, install);
    expect(install.calls).toEqual(["2.2.0"]);
});

// The check fetched all nine engines on every sandbox, 2.3 GB on one with nothing connected (engines.ts WantedEngines).
test("the check brings a wanted engine to its channel, and one the owner set a channel for, and fetches no other", async () => {
    const install = installer();
    bless({ "opencode-v2": { blessed: "9.9.9" }, muse: { blessed: "9.9.9" } });
    expect(await checkEngines(host(workspace), async () => new Set(), install)).toBe(0);
    expect(install.calls).toEqual([]);

    expect(await checkEngines(host(workspace), async () => new Set(["opencode"] as const), install)).toBe(1);
    expect(install.calls).toEqual(["9.9.9"]);

    await setChannel(host(workspace), "opencode", { kind: "pinned", version: "9.9.8" });
    await checkEngines(host(workspace), async () => new Set(), install);
    expect(install.calls).toEqual(["9.9.9", "9.9.8"]);
});
