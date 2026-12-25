import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_SDK_EXPORTS } from "./engine-descriptors.js";
import { forgetEngineResolution } from "./engine-resolve.js";
import { activateVersion, deactivate, engineVersionDir, readEngineState } from "./engine-store.js";
import { claudeCliPath, forgetClaudeSdk, refreshClaudeSdk, sdk } from "./claude-sdk.js";

// The loader decides which SDK copy every turn runs on. A store copy is taken whole (JS + CLI binary from one prefix);
// a bad copy (missing an export the daemon calls) is refused permanently rather than failing mid-turn.

// What a stand-in store copy's `query` answers: its version, and the binary it was told to spawn.
interface StandInSdk {
    readonly query: (params: { readonly prompt: string }) => { readonly version: string; readonly binary: string | undefined };
}

const packagesOf = (version: string): string => join(engineVersionDir("claude", version), "node_modules", "@anthropic-ai");
const binaryOf = (version: string): string => join(packagesOf(version), `claude-agent-sdk-${process.platform}-${process.arch}`, "claude");

const activateStoreSdk = async (version: string, exports: readonly string[]): Promise<void> => {
    const pkgDir = join(packagesOf(version), "claude-agent-sdk");
    mkdirSync(pkgDir, { recursive: true });
    mkdirSync(join(binaryOf(version), ".."), { recursive: true });
    writeFileSync(binaryOf(version), "#!/bin/sh\necho fixture\n", { mode: 0o755 });
    const valueOf = (name: string): string =>
        name === "query" ? `(params) => ({ version: "${version}", binary: params.options.pathToClaudeCodeExecutable })` : `["${version}"]`;
    writeFileSync(join(pkgDir, "sdk.mjs"), `${exports.map((name) => `export const ${name} = ${valueOf(name)};`).join("\n")}\n`);
    await activateVersion("claude", version);
    forgetEngineResolution();
};

let imageBinary: string | undefined;

beforeEach(() => {
    process.env["INTENTIC_ENGINES_DIR"] = mkdtempSync(join(tmpdir(), "claude-sdk-"));
    forgetEngineResolution();
    forgetClaudeSdk();
    imageBinary = claudeCliPath();
});

test("an active store version supplies both halves from the one prefix, and dropping it returns to the image's copy", async () => {
    await activateStoreSdk("0.3.999", CLAUDE_SDK_EXPORTS);
    expect(await refreshClaudeSdk()).toEqual({ source: "store", version: "0.3.999" });
    expect(claudeCliPath()).toBe(binaryOf("0.3.999"));
    // Named on every session, so the SDK never runs its own pick, whose diagnostic report waits on every worker thread.
    expect((sdk() as unknown as StandInSdk).query({ prompt: "hi" })).toEqual({ version: "0.3.999", binary: binaryOf("0.3.999") });

    await deactivate("claude");
    forgetEngineResolution();
    expect(await refreshClaudeSdk()).toEqual({ source: "image" });
    expect(claudeCliPath()).toBe(imageBinary);
});

// Quarantined rather than skipped, or the same failed import would be paid and logged once per turn forever, since the
// daemon calls these names on every turn.
test("a version missing an export the daemon calls is refused and recorded", async () => {
    await activateStoreSdk(
        "0.3.998",
        CLAUDE_SDK_EXPORTS.filter((name) => name !== "getSessionMessages"),
    );
    expect(await refreshClaudeSdk()).toEqual({ source: "image" });
    const state = await readEngineState("claude");
    expect(state.active).toBeUndefined();
    expect(state.quarantined[0]?.reason).toContain("getSessionMessages");
    expect(sdk().query).toBeTypeOf("function");
});
