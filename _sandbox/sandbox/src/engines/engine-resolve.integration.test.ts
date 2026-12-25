import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activateVersion, engineVersionDir, quarantineVersion } from "./engine-store.js";
import { engineBinary, engineReady, forgetEngineResolution, resolveEngine } from "./engine-resolve.js";

// Every doubt resolves to the image's copy, since this read sits in the turn path.

const activate = async (version: string): Promise<void> => {
    mkdirSync(engineVersionDir("opencode", version), { recursive: true });
    await activateVersion("opencode", version);
};

const path = process.env["PATH"];

beforeEach(() => {
    process.env["INTENTIC_ENGINES_DIR"] = mkdtempSync(join(tmpdir(), "engine-resolve-"));
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "engine-resolve-path-"));
    forgetEngineResolution();
});

afterEach(() => {
    process.env["PATH"] = path;
    jest.useRealTimers();
});

test.each([
    ["an unused store", async () => undefined],
    ["a pointer at a directory that is gone", async () => activate("2.0.14").then(() => rmSync(engineVersionDir("opencode", "2.0.14"), { recursive: true }))],
    // The volume outlives the daemon: an OpenCode 1 copy an older daemon installed must not be spawned under this client.
    ["a major this daemon cannot drive", async () => activate("1.18.35")],
    ["a version this daemon has refused", async () => activate("2.0.14").then(() => quarantineVersion("opencode", "2.0.14", "would not run", "2026-09-01T00:00:00.000Z"))],
])("%s answers with the image", async (_name, arrange) => {
    await arrange();
    expect(await resolveEngine("opencode")).toEqual({ id: "opencode", source: "image", paths: {} });
});

// The Engines card installs into the store, never onto PATH, so a PATH-only probe read that install as missing. The
// answer is held a few seconds, so an update made outside this process reaches the next turn and not the next restart.
test("an engine installed from the store reads ready with no copy on PATH, once the held answer expires", async () => {
    jest.useFakeTimers();
    expect(await engineReady("opencode")).toBe(false);
    await activate("2.0.14");
    expect(await engineReady("opencode")).toBe(false);
    jest.setSystemTime(Date.now() + 6_000);
    expect(await engineReady("opencode")).toBe(true);
    expect(await resolveEngine("opencode")).toMatchObject({ source: "store", version: "2.0.14" });
    expect(await engineBinary("opencode")).toBe(join(engineVersionDir("opencode", "2.0.14"), "node_modules", ".bin", "opencode"));
});
