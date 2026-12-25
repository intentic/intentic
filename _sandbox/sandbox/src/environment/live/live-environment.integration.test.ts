import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testConfig } from "../../env.config.testing.js";
import { runningBuild } from "../overlay.js";
import { type EnvChange, followLiveEnvironment, liveAppliedAtMs } from "./live-environment.js";

/* The marker a live apply leaves in the container: believed only for the container it was written into, and its ENV handed
   to what the daemon starts from now on, never a name the daemon keeps to itself. */

const marker = (more: Record<string, unknown> = {}): string =>
    JSON.stringify({ format: 1, hash: "new", from: "old", image: "intentic-sandbox-env-work:abc", at: 5_000, env: { TOOL_HOME: "/opt/tool" }, ...more });

// A daemon starting in a container created with the overlay `createdHash` and holding `text` for a marker: what it takes
// itself to run, the environment its children get, and what the tmux server is told.
const booted = async (text: string | undefined, createdHash = "old") => {
    const path = join(mkdtempSync(join(tmpdir(), "live-environment-")), "live-environment.json");
    if (text !== undefined) {
        writeFileSync(path, text);
    }
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const told: EnvChange[] = [];
    const follow = followLiveEnvironment({
        createdHash,
        logger: { info: () => undefined, warn: () => undefined },
        path,
        env,
        tmux: async (change) => void told.push(change),
    });
    await follow.looked;
    const running = () => runningBuild({ ...testConfig.sandbox, environmentHash: createdHash }).overlay;
    const seen = { running: running(), at: liveAppliedAtMs(), env, told };
    follow.stop();
    return { ...seen, stopped: running() };
};

test("a daemon in a live-applied container counts the new build as running, and hands on its ENV but no name it keeps to itself", async () => {
    const env = {
        TOOL_HOME: "/opt/tool",
        PATH: "/opt/tool/bin:/usr/bin",
        CONNECT_TOKEN: "leak",
        SANDBOX_ENVIRONMENT_HASH: "forged",
        INTENTIC_LOG_DIR: "/tmp",
        HOST_GPU: "x",
        "BAD-NAME": "x",
    };
    const adopted = { TOOL_HOME: "/opt/tool", PATH: "/opt/tool/bin:/usr/bin" };
    expect(await booted(marker({ env }))).toEqual({ running: "new", at: 5_000, env: adopted, told: [{ set: adopted, restored: {} }], stopped: "old" });
    // A stock container was created with no overlay, which the marker says as null.
    expect((await booted(marker({ from: null }), "")).running).toBe("new");
});

test.each([
    ["none", undefined],
    ["another container's", marker({ from: "other" })],
    ["a stock container's", marker({ from: null })],
    ["one cut short", marker().slice(0, 20)],
    ["one of another format", marker({ format: 2 })],
])("a marker that is %s changes nothing", async (_what, text) => {
    expect(await booted(text)).toEqual({ running: "old", at: undefined, env: { PATH: "/usr/bin" }, told: [], stopped: "old" });
});
