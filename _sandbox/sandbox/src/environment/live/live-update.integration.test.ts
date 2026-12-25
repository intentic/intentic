import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptLiveUpdate } from "./live-update.js";

/* The values a release put in without a new container moves, as the marker ic leaves says them: believed only when the
   switch-over finished and it moved them from what this process started with. */

const STARTED = { SANDBOX_PREVIOUS_IMAGE: "rollback:old", PATH: "/usr/bin" };
const marker = (more: Record<string, unknown> = {}): string =>
    JSON.stringify({
        format: 1,
        state: "done",
        image: "ghcr.io/intentic/sandbox:stable",
        env: { SANDBOX_PREVIOUS_IMAGE: "rollback:new", SANDBOX_BASE_DIGEST: "sha256:new", SANDBOX_CHANNEL: "stable" },
        was: { SANDBOX_PREVIOUS_IMAGE: "rollback:old", SANDBOX_BASE_DIGEST: null, SANDBOX_CHANNEL: null },
        ...more,
    });

const NODE_OPTIONS = "--require /tmp/x.js";

test.each<[string, string | undefined, Record<string, string>, Record<string, string>]>([
    ["moves the rollback target, the digest and the channel", marker(), STARTED, { SANDBOX_PREVIOUS_IMAGE: "rollback:new", SANDBOX_BASE_DIGEST: "sha256:new", SANDBOX_CHANNEL: "stable" }],
    ["takes no other name", marker({ env: { NODE_OPTIONS, SANDBOX_BASE_DIGEST: "sha256:new" }, was: { NODE_OPTIONS: null, SANDBOX_BASE_DIGEST: null } }), STARTED, { SANDBOX_BASE_DIGEST: "sha256:new" }],
    ["is nothing when it is not there", undefined, STARTED, {}],
    ["is nothing when it is torn", '{"format":1,"state":"do', STARTED, {}],
    ["is nothing while the switch-over is under way", marker({ state: "switching" }), STARTED, {}],
    ["is nothing when it moved another container's value", marker(), { ...STARTED, SANDBOX_PREVIOUS_IMAGE: "other:x" }, {}],
    ["is nothing when it says a value was unset that is set", marker(), { ...STARTED, SANDBOX_BASE_DIGEST: "sha256:set" }, {}],
    ["is nothing when it does not say what it moved from", marker({ was: {} }), STARTED, {}],
])("the marker %s", async (_what, text, started, moved) => {
    const path = join(mkdtempSync(join(tmpdir(), "live-update-")), "live-update.json");
    if (text !== undefined) {
        writeFileSync(path, text);
    }
    const env = { ...started };
    expect(await adoptLiveUpdate(env, path)).toEqual(moved);
    expect(env).toEqual({ ...started, ...moved });
});
