import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "../app.js";
import { clientFor, errorCode, proven } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { workloadStamp } from "../seams/workload-stamp.js";

// The agent's `backlogs` command against the daemon's own routes, beside a person at the editor: what each may do to a list.

const BIN = join(packageRoot(import.meta.url), "bin", "backlogs");
const DIR = mkdtempSync(join(tmpdir(), "backlogs-cli-"));
const TOKEN = join(DIR, "agent.token");
writeFileSync(TOKEN, "agent-secret\n");

const composed = services({ auth: { authorize: async () => proven("ada@acme.dev", "owner") } });
const app = createApp(composed);
const person = clientFor(app, { bearer: "person" }).backlogs;

let server: Server;
beforeAll(async () => {
    server = createServer(getRequestListener(app.fetch));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const run = (args: readonly string[], stdin = ""): Promise<{ readonly code: number | null; readonly stdout: string }> =>
    new Promise((resolve) => {
        // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
        const { port } = server.address() as AddressInfo;
        const env = { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "for-9", ...workloadStamp("for-9") };
        const child = spawn("node", [BIN, ...args], { env });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout }));
        child.stdin.end(stdin);
    });

const LIST = { id: "videos", title: "Videos", brief: "Watch it.", batch: 5, order: "oldest" } as const;

test("a script adds what it found, an agent records what came of each as itself, and a person answers and sets the pace", async () => {
    expect(await run([])).toEqual({ code: 0, stdout: "There is no backlog.\n" });
    await person.save(LIST);

    const lines = [
        { id: "v1", title: "First", url: "https://example.com/v1", group: "talks", at: "2026-07-02T00:00:00Z" },
        { id: "v2", title: "Second", at: Date.UTC(2026, 7, 1), rank: 3 },
        { id: "v3", title: "Third" },
    ];
    expect((await run(["add", "videos"], lines.map((line) => JSON.stringify(line)).join("\n"))).stdout).toBe("3 added, 0 on the list already.\n");
    const file = join(DIR, "items.json");
    writeFileSync(file, JSON.stringify([lines[0], { id: "v4", title: "Fourth" }]));
    expect((await run(["add", "videos", file])).stdout).toBe("1 added, 1 on the list already.\n");

    expect(await run(["settle", "videos", "v1", "v2", "ask", "--why", "Worth a post?"])).toMatchObject({ code: 0, stdout: "2 recorded as ask.\n" });
    expect(await person.items({ id: "videos", state: "ask", limit: 10 })).toMatchObject({ total: 2, items: [{ id: "v1", note: "Worth a post?", conversationId: "for-9" }, { id: "v2" }] });
    expect(await run(["settle", "videos", "v9", "done", "--why", "x"])).toEqual({ code: 1, stdout: "0 recorded as done. Not on the list: v9.\n" });

    await person.answer({ id: "videos", items: ["v2"], go: false });
    const listed = await person.pace({ id: "videos", pace: { kind: "daily", at: "08:40" }, group: "talks" });
    expect(listed).toMatchObject({ pace: { kind: "daily", at: "08:40" }, group: "talks", counts: { ask: 1, waiting: 0 }, nextAt: expect.any(Number) });
    const { stdout } = await run([]);
    expect(stdout).toContain('videos  "Videos"  one batch a day at 08:40, only talks');
    expect(stdout).toContain("0 waiting, 1 for the owner, 0 done, 0 nothing to do");
    expect((await run(["show", "videos", "--state", "nothing"])).stdout).toMatch(/nothing\s+2026-08-01 {2}v2 {2}Second\n\s+Worth a post\?\n1 in all\.\n$/u);
});

test("an agent's token makes no list, sets no pace and answers nothing for a person; what is not there is said", async () => {
    const agent = async (method: string, path: string, body?: unknown): Promise<number> => {
        const headers = { "x-intentic-agent": "agent-secret", "content-type": "application/json" };
        return (await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).status;
    };
    await person.save(LIST);
    // Presses `manage` makes for a person from a turn, which this shell has none of.
    expect(await agent("POST", "/backlogs", { ...LIST, id: "mine" })).toBe(409);
    expect(await agent("POST", "/backlogs/videos/pace", { pace: { kind: "going" } })).toBe(409);
    expect(await agent("DELETE", "/backlogs/videos")).toBe(409);
    expect((await person.list()).backlogs).toMatchObject([{ id: "videos" }]);
    expect(await agent("POST", "/backlogs/videos/answer", { items: ["v1"], go: true })).toBe(403);
    expect(await agent("GET", "/backlogs/videos")).toBe(200);
    expect(await run(["add", "nowhere"], '{"id":"a","title":"A"}')).toEqual({ code: 2, stdout: 'backlogs: There is no backlog called "nowhere".\n' });
    expect(await run(["add", "videos"], "not json")).toMatchObject({ code: 2, stdout: expect.stringContaining("not JSON") });
    expect(await run(["settle", "videos", "v1", "done"])).toMatchObject({ code: 2, stdout: expect.stringContaining("--why is required") });
    expect(await errorCode(person.remove({ id: "nowhere" }))).toBe("NOT_FOUND");
});
