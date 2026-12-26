import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activateVersion, collectGarbage, deactivate, engineDiskBytes, engineVersionDir, installedVersions, quarantineVersion, readEngineState } from "./engine-store.js";

// What the state file means: what runs, what going back means, and what this daemon has refused.

const AT = "2026-09-01T00:00:00.000Z";

beforeEach(() => {
    process.env["INTENTIC_ENGINES_DIR"] = mkdtempSync(join(tmpdir(), "engine-store-"));
});

test("the version a store version replaces becomes the way back, kept through a return to the image", async () => {
    await activateVersion("claude", "0.3.250");
    await activateVersion("claude", "0.3.250");
    // Going back from the first one means "stop using the store".
    expect(await readEngineState("claude")).toEqual({ active: "0.3.250", quarantined: [] });
    await activateVersion("claude", "0.3.257");
    expect(await readEngineState("claude")).toEqual({ active: "0.3.257", previous: "0.3.250", quarantined: [] });
    await deactivate("claude");
    expect(await readEngineState("claude")).toEqual({ previous: "0.3.250", quarantined: [] });
});

test("quarantining the running version falls back to the image, and activating it again clears the refusal", async () => {
    await activateVersion("claude", "0.3.257");
    await quarantineVersion("claude", "0.3.257", "would not launch", AT);
    expect(await readEngineState("claude")).toEqual({ quarantined: [{ version: "0.3.257", reason: "would not launch", at: AT }] });
    await activateVersion("claude", "0.3.257");
    expect(await readEngineState("claude")).toEqual({ active: "0.3.257", quarantined: [] });
});

// A third, older version is the one nobody would choose back to.
test("collection keeps what runs and what going back means, and nothing else", async () => {
    for (const name of ["0.3.240", "0.3.250", "0.3.257"]) {
        mkdirSync(engineVersionDir("claude", name), { recursive: true });
    }
    await activateVersion("claude", "0.3.250");
    await activateVersion("claude", "0.3.257");
    await collectGarbage("claude");
    expect((await installedVersions("claude")).toSorted()).toEqual(["0.3.250", "0.3.257"]);
});

test("the space engines take is every file of every version kept, and a version removed by hand counts no more", async () => {
    for (const [name, size] of [["0.3.250", 10], ["0.3.257", 200]] as const) {
        const dir = join(engineVersionDir("claude", name), "node_modules", "claude");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "cli.js"), "x".repeat(size));
        writeFileSync(join(engineVersionDir("claude", name), "package.json"), "{}");
    }
    expect(await engineDiskBytes("claude")).toBe(214);
    expect(await engineDiskBytes("claude")).toBe(214);
    rmSync(engineVersionDir("claude", "0.3.250"), { recursive: true });
    expect(await engineDiskBytes("claude")).toBe(202);
    expect(await engineDiskBytes("codex")).toBe(0);
});
