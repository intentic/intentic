import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../env.config.js";
import { adoptableEnv, createEnvAdoption, type EnvChange, followLiveEnvironment, liveAppliedAtMs, liveEnvironmentNow, liveEnvironmentOf, readLiveEnvironment } from "./live-environment.js";
import { runningBuild } from "../overlay.js";

/* The marker a live apply leaves in the container: believed only for the container it was written into, and its ENV
   handed to what the daemon starts from now on, never a name the daemon keeps to itself. */

// SAFETY: runningBuild reads these four fields and nothing else of a container's config.
const SANDBOX = { baseImage: "ghcr.io/intentic/sandbox:stable", image: "", baseDigest: "", environmentHash: "" } as Config["sandbox"];

const marker = (more: Record<string, unknown> = {}): string =>
    JSON.stringify({ format: 1, hash: "new", from: "old", image: "intentic-sandbox-env-work:abc", at: 5_000, env: { TOOL_HOME: "/opt/tool" }, ...more });

test("a marker naming the overlay this container was created with is believed", () => {
    expect(liveEnvironmentOf(marker(), "old")).toMatchObject({ hash: "new", env: { TOOL_HOME: "/opt/tool" } });
    // A stock container's: created with no overlay, which the marker says as null.
    expect(liveEnvironmentOf(marker({ from: null }), "")).toMatchObject({ hash: "new" });
});

test("a marker from a container created from another overlay, cut short, or of another format is not", () => {
    expect(liveEnvironmentOf(marker(), "other")).toBeUndefined();
    expect(liveEnvironmentOf(marker({ from: null }), "old")).toBeUndefined();
    expect(liveEnvironmentOf(marker().slice(0, 20), "old")).toBeUndefined();
    expect(liveEnvironmentOf(marker({ format: 2 }), "old")).toBeUndefined();
    expect(liveEnvironmentOf(undefined, "old")).toBeUndefined();
});

test("the build's ENV reaches children, never a secret, a daemon-only name or one the daemon stamps itself", () => {
    expect(
        adoptableEnv({
            TOOL_HOME: "/opt/tool",
            PATH: "/opt/tool/bin:/usr/bin",
            CONNECT_TOKEN: "leak",
            SANDBOX_ENVIRONMENT_HASH: "forged",
            INTENTIC_LOG_DIR: "/tmp",
            HOST_GPU: "x",
            "BAD-NAME": "x",
        }),
    ).toEqual({ TOOL_HOME: "/opt/tool", PATH: "/opt/tool/bin:/usr/bin" });
});

test("adoption sets what the marker asks for, and gives a name back its own value once no marker names it", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", KEEP: "1" };
    const adopt = createEnvAdoption(env);
    expect(adopt({ PATH: "/opt/tool/bin:/usr/bin", TOOL_HOME: "/opt/tool" })).toEqual({
        set: { PATH: "/opt/tool/bin:/usr/bin", TOOL_HOME: "/opt/tool" },
        restored: {},
    });
    expect(env).toEqual({ PATH: "/opt/tool/bin:/usr/bin", KEEP: "1", TOOL_HOME: "/opt/tool" });
    // The same marker read again changes nothing.
    expect(adopt({ PATH: "/opt/tool/bin:/usr/bin", TOOL_HOME: "/opt/tool" })).toEqual({ set: {}, restored: {} });
    expect(adopt({})).toEqual({ set: {}, restored: { PATH: "/usr/bin", TOOL_HOME: undefined } });
    expect(env).toEqual({ PATH: "/usr/bin", KEEP: "1" });
});

test("a daemon starting inside a live-applied container adopts the marker at once, counts it as running, and tells tmux what moved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "live-environment-"));
    const logger = { info: () => undefined, warn: () => undefined };
    try {
        const path = join(dir, "lib", "live-environment.json");
        const env: NodeJS.ProcessEnv = {};
        const told: EnvChange[] = [];
        const tmux = async (change: EnvChange): Promise<void> => {
            told.push(change);
        };
        const none = followLiveEnvironment({ createdHash: "old", logger, path, env, tmux });
        await none.looked;
        none.stop();
        expect(env).toEqual({});
        expect(liveEnvironmentNow("old")).toBeUndefined();

        writeFileSync(path, marker());
        expect((await readLiveEnvironment("old", path))?.hash).toBe("new");
        const live = followLiveEnvironment({ createdHash: "old", logger, path, env, tmux });
        await live.looked;
        expect(env).toEqual({ TOOL_HOME: "/opt/tool" });
        expect(told).toEqual([{ set: { TOOL_HOME: "/opt/tool" }, restored: {} }]);
        expect(liveEnvironmentNow("old")?.hash).toBe("new");
        expect(liveEnvironmentNow("other")).toBeUndefined();
        expect(liveAppliedAtMs()).toBe(5_000);
        expect(runningBuild({ ...SANDBOX, environmentHash: "old" }).overlay).toBe("new");
        live.stop();
        // Stopped, it is forgotten: a container that no longer follows it reads as running what it was created from.
        expect(runningBuild({ ...SANDBOX, environmentHash: "old" }).overlay).toBe("old");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
