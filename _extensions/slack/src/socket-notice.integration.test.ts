import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayCtx } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { socketModeAsleepNotice } from "./app-manifest.js";
import { TOLD_FILE, tellSocketModeAsleep } from "./socket-notice.js";

test("each app on Socket Mode is told once, however often the sandbox wakes, and no token is written down", async () => {
    const url = "https://sandbox.example/door/intentic.slack/events?wake=s3cret";
    const stateDir = await mkdtemp(join(tmpdir(), "slack-socket-notice-"));
    const told: string[] = [];
    const ctx = unstubbed<GatewayCtx>("ctx", {
        api: unstubbed<GatewayCtx["api"]>("api", { stateDir, sleep: unstubbed<GatewayCtx["api"]["sleep"]>("sleep", { wakeUrl: async () => url }) }),
        daemon: unstubbed<GatewayCtx["daemon"]>("daemon", { failure: async (detail) => void told.push(detail) }),
    });
    try {
        for (const token of ["xapp-1-A1-first", "xapp-1-A1-first", "xapp-1-A2-second", "xapp-1-A1-first"]) {
            await tellSocketModeAsleep(ctx, token);
        }
        expect(told).toEqual([socketModeAsleepNotice(url), socketModeAsleepNotice(url)]);
        expect(await readFile(join(stateDir, TOLD_FILE), "utf8")).not.toContain("xapp-");
    } finally {
        await rm(stateDir, { recursive: true, force: true });
    }
});
