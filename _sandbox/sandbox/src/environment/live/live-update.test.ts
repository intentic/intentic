import { liveUpdateEnvOf } from "./live-update.js";

/* The values a release put in without a new container moves (the rollback target, the base's digest), as the marker ic
   leaves says them: believed only when the switch-over finished and it moved them from what this process started with. */

const STARTED = { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:old", PATH: "/usr/bin" };
const marker = (more: Record<string, unknown> = {}): string =>
    JSON.stringify({
        format: 1,
        state: "done",
        image: "ghcr.io/intentic/sandbox:stable",
        env: { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:new", SANDBOX_BASE_DIGEST: "sha256:new", SANDBOX_CHANNEL: "stable" },
        was: { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:old", SANDBOX_BASE_DIGEST: null, SANDBOX_CHANNEL: null },
        ...more,
    });

describe("liveUpdateEnvOf", () => {
    it("moves the rollback target, the digest and the channel from the values this process started with", () => {
        expect(liveUpdateEnvOf(marker(), STARTED)).toEqual({
            SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:new",
            SANDBOX_BASE_DIGEST: "sha256:new",
            SANDBOX_CHANNEL: "stable",
        });
    });

    it("believes nothing from a switch-over still under way, a torn file or no file", () => {
        expect(liveUpdateEnvOf(marker({ state: "switching" }), STARTED)).toEqual({});
        expect(liveUpdateEnvOf('{"format":1,"state":"do', STARTED)).toEqual({});
        expect(liveUpdateEnvOf(undefined, STARTED)).toEqual({});
    });

    it("believes nothing from a marker that moved the values from other ones (another container's)", () => {
        expect(liveUpdateEnvOf(marker(), { ...STARTED, SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-other:x" })).toEqual({});
        expect(liveUpdateEnvOf(marker(), { ...STARTED, SANDBOX_BASE_DIGEST: "sha256:set" })).toEqual({});
        expect(liveUpdateEnvOf(marker({ was: {} }), STARTED)).toEqual({});
    });

    it("takes no other value, whatever the marker holds", () => {
        const text = marker({ env: { NODE_OPTIONS: "--require /tmp/x.js", SANDBOX_BASE_DIGEST: "sha256:new" }, was: { NODE_OPTIONS: null, SANDBOX_BASE_DIGEST: null } });
        expect(liveUpdateEnvOf(text, STARTED)).toEqual({ SANDBOX_BASE_DIGEST: "sha256:new" });
    });
});
