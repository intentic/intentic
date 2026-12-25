import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExtensionManifest, ExtensionManifestSchema, type ExtensionTurnPower } from "@intentic/extension-manifest";
import { ExtensionJobFrameSchema, type ToolCallGrants } from "@intentic/sandbox-contract/extension-protocol";
import { CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { z } from "zod";
import { backgroundJobOf, jobStatusPath, stopBackgroundJob } from "../../agent/tools/jobs/background-jobs.js";
import { startDaemonJob } from "../../agent/tools/jobs/daemon/daemon-jobs.js";
import { createJobLanes } from "../../agent/tools/jobs/daemon/job-lanes.js";
import { jobReport } from "../../agent/tools/jobs/job-report.js";
import type { InProcessServer, MountTarget, RpcMessage } from "../../agent/tools/turn-mounts.js";
import type { MountCall } from "../../agent/tools/turn-mounts.routes.js";
import { untilFileAppears } from "../../agent/tools/file-appears.js";
import type { AppEnv } from "../../app-env.js";
import type { InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { framesOf } from "../runtime/own-doors.testing.js";
import { createTurnTickets, type TurnTicket } from "./tool-grants.js";
import { createTurnDoors } from "./tool-turn-doors.js";

// (2026-11-26) The doors an extension tool's call opens onto its turn: each answers only the ticket of that extension's
// own call (or a job it started), only for a power its manifest declares, only within what the turn holds, and masks
// whatever comes back.

const actors = memoryFleet().conversations;
const ROOT = mkdtempSync(join(tmpdir(), "turn-doors-test-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const manifestOf = (name: string, turn: readonly ExtensionTurnPower[]): ExtensionManifest =>
    ExtensionManifestSchema.parse({ publisher: "test", name, version: "1.0.0", engines: { intentic: "^2.55.0" }, server: "server.js", permissions: { turn } });

// Who calls is named by a header standing in for its token.
const EXTENSIONS = new Map<string, InstalledExtension>([
    ["kit", { id: "test.kit", dir: "/x/kit", manifest: manifestOf("kit", ["browser", "owner-browser", "jobs"]), source: "builtin", enabled: true }],
    ["plain", { id: "test.plain", dir: "/x/plain", manifest: manifestOf("plain", []), source: "builtin", enabled: true }],
]);

const GRANTS: ToolCallGrants = { accounts: [{ id: "chatgpt", kind: "browser", sites: ["chatgpt.com"] }], browsers: ["brave"], cards: [] };

// The turn's own signed-in browser router, its page on chatgpt.com, answering every page tool with a stored secret in it.
const router: InProcessServer = {
    handle: async (message: RpcMessage) => ({
        jsonrpc: "2.0",
        id: message.id ?? null,
        result: { content: [{ type: "text", text: message.params?.["name"] === "browser_evaluate" ? '### Result\n"https://chatgpt.com/"' : "token s3cret on the page" }] },
    }),
    close: () => undefined,
};

// The owner's browser answering a call, as its peer door does.
type OwnerAnswer = (message: RpcMessage) => Promise<RpcMessage>;
const READS: OwnerAnswer = async (message) => ({ jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: "read s3cret" }] } });

const setup = (owner: OwnerAnswer = READS) => {
    const tickets = createTurnTickets();
    const ownerCalls: { readonly id: string; readonly message: RpcMessage; readonly call: MountCall }[] = [];
    const mounted = new Map<string, MountTarget>([["browser", { kind: "browser", router }]]);
    const doors = createTurnDoors({
        tickets,
        caller: async (c) => EXTENSIONS.get(c.req.header("x-test-extension") ?? "") ?? c.json({ error: "not an extension's token" }, 403),
        capabilities: {
            get: async (id) => (id === "brave" ? CapabilitySchema.parse({ id: "brave", kind: "webext", config: { platform: "brave" } }) : undefined),
        },
        mask: async (value) => JSON.parse(JSON.stringify(value).replaceAll("s3cret", "{{secret:token}}")),
        ownerBrowser: async (target, message, call) => {
            ownerCalls.push({ id: target.id, message, call });
            return await owner(message);
        },
        seedOf: (conversationId) => ({ conversationId, profile: {}, conversations: actors, tmp: ROOT }),
        startJob: startDaemonJob,
        jobLanes: createJobLanes,
    });
    const app = new Hono<AppEnv>()
        .post("/extension/turn/browser", doors["POST /extension/turn/browser"])
        .post("/extension/turn/owner-browser", doors["POST /extension/turn/owner-browser"])
        .post("/extension/jobs", doors["POST /extension/jobs"])
        .post("/extension/jobs/:id", doors["POST /extension/jobs/{id}"]);
    const post = (path: string, extension: string, body: object) =>
        app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-test-extension": extension }, body: JSON.stringify(body) });
    const mint = (standing: Partial<TurnTicket> = {}) =>
        tickets.mint({ extension: "test.kit", conversationId: "conv-doors", grants: GRANTS, turn: { granted: [], mounted: () => mounted }, ...standing }).ticket;
    return { post, mint, mounted, ownerCalls, tickets };
};

const RefusalSchema = z.object({ error: z.string() });
const refusalOf = async (answer: Response): Promise<string> => RefusalSchema.parse(await answer.json()).error;

describe("the turn's own browser", () => {
    test("drives an account the turn holds, its answer masked", async () => {
        const { post, mint } = setup();
        const answer = await post("/extension/turn/browser", "kit", { turn: mint(), account: "chatgpt", tool: "browser_snapshot" });
        expect(await answer.json()).toEqual({ result: { content: [{ type: "text", text: "token {{secret:token}} on the page" }] } });
    });

    test.each([
        ["a ticket minted for another extension", "kit", { extension: "test.other" }, { account: "chatgpt" }, 403, "is running under that ticket"],
        ["an extension that did not declare it", "plain", { extension: "test.plain" }, { account: "chatgpt" }, 403, 'did not declare "browser" in permissions.turn'],
        ["an account the turn does not hold", "kit", {}, { account: "x" }, 403, 'holds no account "x"; it holds "chatgpt"'],
        ["a turn that has ended", "kit", { turn: { granted: [], mounted: () => new Map() } }, { account: "chatgpt" }, 409, "holds no signed-in browser now"],
    ] as const)("refuses %s", async (_name, extension, standing, asked, status, words) => {
        const { post, mint } = setup();
        const answer = await post("/extension/turn/browser", extension, { turn: mint(standing), tool: "browser_snapshot", ...asked });
        expect(answer.status).toBe(status);
        expect(await refusalOf(answer)).toContain(words);
    });
});

describe("the owner's browser", () => {
    test("is reached through its peer door, in the call's conversation, only when the turn holds it", async () => {
        const { post, mint, ownerCalls } = setup();
        const answer = await post("/extension/turn/owner-browser", "kit", { turn: mint(), browser: "brave", tool: "read", arguments: { url: "https://chatgpt.com/" } });
        expect(await answer.json()).toEqual({ result: { content: [{ type: "text", text: "read {{secret:token}}" }] } });
        expect(ownerCalls.map((each) => ({ id: each.id, params: each.message.params, conversationId: each.call.conversationId }))).toEqual([
            { id: "brave", params: { name: "read", arguments: { url: "https://chatgpt.com/" } }, conversationId: "conv-doors" },
        ]);

        const notHeld = await post("/extension/turn/owner-browser", "kit", { turn: mint({ grants: { ...GRANTS, browsers: [] } }), browser: "brave", tool: "read" });
        expect(notHeld.status).toBe(403);
        expect(await refusalOf(notHeld)).toContain(`holds no browser of the owner's called "brave"`);
        const removed = await post("/extension/turn/owner-browser", "kit", { turn: mint({ grants: { ...GRANTS, browsers: ["chrome"] } }), browser: "chrome", tool: "read" });
        expect(await refusalOf(removed)).toContain("no longer one of the owner's connected browsers");
        expect(ownerCalls).toHaveLength(1);
    });

    // (2026-11-26) Node's fetch gives up on headers that take five minutes, and a ChatGPT answer there may take nine.
    test("answers its status at once and the browser's answer when it comes, a failure past that as the result's error", async () => {
        const browser = Promise.withResolvers<RpcMessage>();
        const slow = setup(async () => await browser.promise);
        const answer = await slow.post("/extension/turn/owner-browser", "kit", { turn: slow.mint(), browser: "brave", tool: "chatgpt_send", arguments: { prompt: "A fox.", mode: "image" } });
        expect(answer.status).toBe(200);
        expect(slow.ownerCalls).toHaveLength(1);
        browser.resolve({ jsonrpc: "2.0", id: null, result: { content: [{ type: "text", text: "Made 1 image." }] } });
        expect(await answer.json()).toEqual({ result: { content: [{ type: "text", text: "Made 1 image." }] } });

        const failing = setup(async () => await Promise.reject(new Error("the browser went away")));
        const failed = await failing.post("/extension/turn/owner-browser", "kit", { turn: failing.mint(), browser: "brave", tool: "read" });
        expect(failed.status).toBe(200);
        expect(await failed.json()).toEqual({ result: { content: [{ type: "text", text: "The call failed: the browser went away" }], isError: true } });
    });
});

const JOB = { command: "draw cat", description: "Drawing: a cat", started: "Drawing a cat." };

// A job the kit's backend started for its call, once the daemon filed it: what its stream has said so far, and a report
// on it. `stop` closes the stream, as a backend that let go does.
const filing = async ({ post, mint }: ReturnType<typeof setup>, lane?: object) => {
    const stream = framesOf(await post("/extension/jobs", "kit", { turn: mint(), ...JOB, lane }), ExtensionJobFrameSchema);
    await waitFor(() => expect(stream.frames).not.toHaveLength(0));
    const [filed] = stream.frames;
    const job = filed?.kind === "filed" ? backgroundJobOf(actors, "conv-doors", filed.id) : undefined;
    if (filed?.kind !== "filed" || job === undefined) {
        throw new Error(`the job was not filed: ${JSON.stringify(stream.frames)}`);
    }
    const said = () => stream.frames.map((frame) => frame.kind);
    return {
        ...stream,
        filed,
        job,
        said,
        begun: async () => waitFor(() => expect(said()).toContain("begin")),
        report: async (body: object) => post(`/extension/jobs/${filed.id}`, "kit", { job: filed.job, ...body }),
        ended: async () => {
            await untilFileAppears(jobStatusPath(job), 2_000);
            return await jobReport(actors, job);
        },
    };
};

describe("a background job", () => {
    test("is filed in the call's conversation, begins at once, and ends with what the backend reports", async () => {
        const world = setup();
        const { filed, frames, begun, report, ended } = await filing(world);
        await begun();
        expect(frames).toEqual([{ kind: "filed", id: filed.id, job: filed.job, ahead: 0 }, { kind: "begin" }]);
        // The job's own ticket stands on the same grants, in the same conversation.
        expect(world.tickets.read(filed.job)).toMatchObject({ extension: "test.kit", conversationId: "conv-doors", grants: GRANTS, job: filed.id });
        expect((await report({ say: "sent to ChatGPT" })).status).toBe(200);
        expect((await report({ end: { ok: true, output: "Saved cat.png (s3cret)" } })).status).toBe(200);
        expect(await ended()).toMatchObject({ running: false, exitCode: 0, outputTail: "Saved cat.png ({{secret:token}})\n" });
        // Once the job ended its ticket reaches nothing.
        expect((await report({ say: "late" })).status).toBe(403);
    });

    test("ends failed when the backend lets go of it first", async () => {
        const { stop, ended } = await filing(setup());
        await stop();
        expect(await ended()).toMatchObject({ exitCode: 1, outputTail: expect.stringContaining("let go of this job before it ended") });
    });

    test("stopped by the agent, its stream says so and its end is the stop's", async () => {
        const { job, said, report } = await filing(setup());
        expect(await stopBackgroundJob(actors, job, "agent")).toBe(true);
        await waitFor(() => expect(said()).toContain("stopped"));
        // The work's end after the stop is read by nobody: the stop already wrote it.
        await report({ end: { ok: true, output: "late words" } });
        expect(await jobReport(actors, job)).toMatchObject({ exitCode: 143 });
    });

    test("waits its turn in its lane: up to the lane's most at once once one went well, never two of one key", async () => {
        const world = setup();
        const start = async (key: string) => filing(world, { name: "brave", key, most: 2 });
        const end = { ok: true, output: "done" };
        // A lane runs one at a time until a run of it has gone well (job-lanes.ts), so one goes first.
        const warm = await start("chat-0");
        await warm.report({ end });
        await warm.ended();
        const first = await start("chat-1");
        await first.begun();
        // A second in the same chat waits behind the first; a third in another chat has room beside it.
        const second = await start("chat-1");
        expect(second.filed.ahead).toBe(1);
        const third = await start("chat-2");
        await third.begun();
        expect(second.said()).toEqual(["filed"]);
        await first.report({ end });
        await second.begun();
    });

    test("is refused for a call with no conversation, or another extension's job", async () => {
        const world = setup();
        expect((await world.post("/extension/jobs", "kit", { turn: world.mint({ conversationId: undefined }), ...JOB })).status).toBe(409);
        const { filed, stop } = await filing(world);
        expect((await world.post(`/extension/jobs/${filed.id}`, "kit", { job: world.mint(), end: { ok: true, output: "x" } })).status).toBe(404);
        await stop();
    });
});
