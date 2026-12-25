import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { publishCiFeed } from "../../seams/ci-feed-bus.js";
import { ciFeedRoute } from "./ci-feed.js";

const JOB: CiFeedEvent = { kind: "job", repo: "web", host: "github", project: "acme/web", runId: 7, job: "publish", branch: "main", sha: "abc", status: "success", url: "u" };

test("the feed opens with a comment, says each frame as one data line in order, and a keep-alive while nothing moves", async () => {
    const app = new Hono<AppEnv>();
    app.get("/ci/feed", ciFeedRoute(20));
    const response = await app.request("/ci/feed");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const { value: opening } = await reader.read();
    expect(opening).toBe(": ci feed\n\n");
    const failed: CiFeedEvent = { ...JOB, job: "verify", status: "failed" };
    publishCiFeed(JOB);
    publishCiFeed(failed);
    let said = "";
    await waitFor(async () => {
        said += (await reader.read()).value ?? "";
        expect(said).toContain(": keep-alive\n\n");
        expect(said.replaceAll(": keep-alive\n\n", "")).toBe(`data: ${JSON.stringify(JOB)}\n\ndata: ${JSON.stringify(failed)}\n\n`);
    }, SETTLES);
    await reader.cancel();
});
