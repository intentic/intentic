import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayCtx } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { FILES_SCOPE, FILES_UNREADABLE_NOTICE, slackAppManifest } from "./app-manifest.js";
import { FILES_TOLD_FILE, tellFilesUnreadable } from "./files-notice.js";

test("an app that was never allowed to read files has its owner told once, and one that was, or that Slack says nothing of, never", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "slack-files-notice-"));
    const told: string[] = [];
    const ctx = unstubbed<GatewayCtx>("ctx", {
        api: unstubbed<GatewayCtx["api"]>("api", { stateDir }),
        daemon: unstubbed<GatewayCtx["daemon"]>("daemon", { failure: async (detail) => void told.push(detail) }),
    });
    const current = slackAppManifest().oauth_config.scopes.bot;
    const older = current.filter((scope) => scope !== FILES_SCOPE);
    try {
        await tellFilesUnreadable(ctx, "xoxb-current", current);
        await tellFilesUnreadable(ctx, "xoxb-silent", undefined);
        expect(told).toEqual([]);
        for (const token of ["xoxb-first", "xoxb-first", "xoxb-second", "xoxb-first"]) {
            await tellFilesUnreadable(ctx, token, older);
        }
        expect(told).toEqual([FILES_UNREADABLE_NOTICE, FILES_UNREADABLE_NOTICE]);
        expect(await readFile(join(stateDir, FILES_TOLD_FILE), "utf8")).not.toContain("xoxb-");
    } finally {
        await rm(stateDir, { recursive: true, force: true });
    }
});
