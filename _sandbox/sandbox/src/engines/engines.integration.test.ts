import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { subscribeRuntimeChanges } from "../system/runtime-watch.js";
import { forgetUpstream } from "./engine-channel.js";
import { engineDescriptor } from "./engine-descriptors.js";
import { forgetEngineResolution, noteEngineServing, onEngineCarryOver } from "./engine-resolve.js";
import { activateVersion, engineVersionDir, readEngineState } from "./engine-store.js";
import { type EngineHost, type EngineInstaller, enginesView, revertEngine, setChannel, updateAllEngines, updateEngine } from "./engines.js";

// Pins when the lifecycle installs something and when it deliberately does not, with the download itself faked.

const host = (root: string): EngineHost => ({
    workspace: { root },
    logger: { info: () => undefined, warn: () => undefined } as unknown as EngineHost["logger"],
});

const jsonResponse = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });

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
test("a blessed version the image already bakes installs nothing", async () => {
    const baked = await engineDescriptor("opencode").baked();
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: baked } } })));

    const install = installer();
    expect(await updateEngine(host(workspace), "opencode", undefined, install)).toBeUndefined();
    expect(install.calls).toEqual([]);
});

test("a blessed version the image does not have is taken", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));

    const install = installer();
    expect(await updateEngine(host(workspace), "opencode", undefined, install)).toEqual({
        ok: true,
        version: "9.9.9",
        source: "store",
        fromNextTurn: true,
    });
    expect(install.calls).toEqual(["9.9.9"]);
    expect((await readEngineState("opencode")).active).toBe("9.9.9");
});

// Must report the same fact the resolver serves to a turn, not just what's convenient for the row.
test("the view reports what is running and where it came from", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
    const install = installer();
    await updateEngine(host(workspace), "opencode", undefined, install);
    forgetEngineResolution();

    const view = await enginesView(host(workspace));
    const row = view.engines.find((engine) => engine.id === "opencode");
    expect(row?.running).toEqual({ version: "9.9.9", source: "store" });
    expect(row?.blessed).toBe("9.9.9");
    expect(row?.offered).toBeUndefined();
    expect(view.listSource).toBe("https://example.test/engines.json");
});

// A long-lived process (the translator) keeps the copy it was spawned on until it restarts; the card names that copy,
// and keeps offering the selected one, rather than claiming a version nothing is running yet.
test("the view reports a live process's copy over the store's pointer", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
    await updateEngine(host(workspace), "opencode", undefined, installer());
    forgetEngineResolution();
    noteEngineServing("opencode", { id: "opencode", version: "9.9.8", source: "store", paths: {} });

    try {
        const row = (await enginesView(host(workspace))).engines.find((engine) => engine.id === "opencode");
        expect(row?.running).toEqual({ version: "9.9.8", source: "store" });
        expect(row?.offered).toEqual({ version: "9.9.9", blessed: true });
    } finally {
        noteEngineServing("opencode", undefined);
    }
    const row = (await enginesView(host(workspace))).engines.find((engine) => engine.id === "opencode");
    expect(row?.running).toEqual({ version: "9.9.9", source: "store" });
});

// The translator's state on 2026-12-19: the press installed the new version and moved the pointer, but the proxy waited
// for an idle daemon that never came, so the card kept offering the version and every press after answered "nothing to
// do". The press now carries the live process over, and says what it moved to.
test("an Update the store already holds moves a live process still on the old copy onto it", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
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
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { codex: { blessed: "9.9.9" }, "opencode-v2": { blessed: "9.9.9" } } })));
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
    await waitFor(() => expect(refuse).toBeDefined());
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

// Immediate because the image's copy is already on the machine; no check has to run first.
test("switching an engine to the image drops the store's version at once", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
    await updateEngine(host(workspace), "opencode", undefined, installer());

    await setChannel(host(workspace), "opencode", { kind: "image" });

    expect((await readEngineState("opencode")).active).toBeUndefined();
    forgetEngineResolution();
    const row = (await enginesView(host(workspace))).engines.find((engine) => engine.id === "opencode");
    expect(row?.running.source).toBe("image");
});

test("a revert returns to the version kept behind the current one", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.8" } } })));
    const install = installer();
    await updateEngine(host(workspace), "opencode", { version: "9.9.8" }, install);
    await updateEngine(host(workspace), "opencode", { version: "9.9.9" }, install);

    expect(await revertEngine(host(workspace), "opencode")).toEqual({ ok: true, version: "9.9.8", source: "store", fromNextTurn: true });
    expect((await readEngineState("opencode")).active).toBe("9.9.8");
});

// The owner's revert sticks: the daily check (the channel's own target) does not put back the version they went back
// from while it is still the blessed one, and choosing it again by hand does.
test("a version the owner went back from is not installed again until they choose it", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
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
    stubGlobal(
        "fetch",
        jest.fn(async (url: string) =>
            new URL(url).host === "registry.npmjs.org"
                ? jsonResponse({ versions: { "2.0.0": {}, "2.2.0": {}, "2.5.0": {} } })
                : jsonResponse({ engines: { "opencode-v2": { blessed: "2.0.0" } } }),
        ),
    );

    const install = installer();
    await updateEngine(host(workspace), "opencode", { floor: "2.2.0" }, install);
    expect(install.calls).toEqual(["2.2.0"]);
});

test("a floor nothing published satisfies is refused rather than approximated", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ versions: { "2.0.0": {} } })));
    const install = installer();
    await expect(updateEngine(host(workspace), "opencode", { floor: "3.0.0" }, install)).rejects.toThrow("at or above 3.0.0");
    expect(install.calls).toEqual([]);
});

test("the view reports when an install is in flight", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
    let finishInstall: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
        finishInstall = resolve;
    });
    const install: EngineInstaller = jest.fn(async (_id, version) => {
        await pending;
        writeStoreCopy(version);
        await activateVersion("opencode", version);
        return { ok: true as const, version, reused: false };
    });

    const updatePromise = updateEngine(host(workspace), "opencode", undefined, install);

    const viewWhileInstalling = await enginesView(host(workspace));
    const rowWhileInstalling = viewWhileInstalling.engines.find((engine) => engine.id === "opencode");
    expect(rowWhileInstalling?.installing).toBe(true);

    finishInstall();
    await updatePromise;

    const viewAfter = await enginesView(host(workspace));
    const rowAfter = viewAfter.engines.find((engine) => engine.id === "opencode");
    expect(rowAfter?.installing).toBeUndefined();
});

// The card holds no clock: an install's start and end are its only feed, whoever started it.
test("an install announces its start and its end on the runtime feed", async () => {
    stubGlobal("fetch", jest.fn().mockResolvedValue(jsonResponse({ engines: { "opencode-v2": { blessed: "9.9.9" } } })));
    const frames: string[][] = [];
    const unsubscribe = subscribeRuntimeChanges((domains) => frames.push(domains));
    let finishInstall: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
        finishInstall = resolve;
    });
    const install: EngineInstaller = jest.fn(async (_id, version) => {
        await pending;
        writeStoreCopy(version);
        await activateVersion("opencode", version);
        return { ok: true as const, version, reused: false };
    });
    try {
        const updatePromise = updateEngine(host(workspace), "opencode", undefined, install);
        await waitFor(() => expect(frames).toEqual([["engines"]]));
        finishInstall();
        await updatePromise;
        await waitFor(() => expect(frames).toEqual([["engines"], ["engines"]]));
    } finally {
        unsubscribe();
    }
});
