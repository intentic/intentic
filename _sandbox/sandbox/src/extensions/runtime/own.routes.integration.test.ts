import { mergeHeavyRules } from "@intentic/constants/heavy-rules";
import { ExtensionEventSchema, ExtensionExecResultSchema } from "@intentic/sandbox-contract/extension-protocol";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { join } from "node:path";
import { workingNow } from "../../bootstrap/working-now.js";
import type { Services } from "../../composition.js";
import { createHoldingsIndex } from "../../conversations/actor/conversation-holdings.js";
import { publishCiFeed } from "../../seams/ci-feed-bus.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { nextPromisedWorkAt, workHolds } from "../../seams/restart/work-holds.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { announceUnwatchedWrite } from "../../workspace/watch/workspace-watch.js";
import { writeExtensionSettings } from "../extension-settings.js";
import { recordExtensionConversation } from "./extension-conversations.js";
import { createExtensionDoors } from "./own-doors.js";
import { as, framesOf, ownDaemon } from "./own-doors.testing.js";
import { createExtensionOwnRoutes } from "./own.routes.js";

// What an extension's own code asks about itself, hears, holds and runs (own.routes.ts, own-doors.ts), each answered only
// to the extension whose token is presented and refused unless its manifest declares it: over two extensions, one
// declaring everything and one nothing.

const setup = () => {
    const live = { turn: false, computers: ["rog"] };
    const events = createDomainEvents(() => undefined);
    const rows: Parameters<Services["activity"]["append"]>[0][] = [];
    const { root, services } = ownDaemon(
        { maintenance: { permissions: { events: ["run", "activity", "ci", "devices"], work: true, exec: ["command"] } }, plain: {} },
        {
            events,
            conversations: unstubbed<Services["conversations"]>("conversations", { liveSessionIds: () => (live.turn ? ["s-1"] : []) }),
            hostHub: unstubbed<Services["hostHub"]>("hostHub", { connected: () => live.computers }),
            resources: unstubbed<Services["resources"]>("resources", { admit: async () => ({ verdict: "run", waitedMs: 0 }), changed: () => {} }),
            heavyCommands: unstubbed<Services["heavyCommands"]>("heavyCommands", { read: async () => ({ ...mergeHeavyRules(), queue: false }) }),
            activity: unstubbed<Services["activity"]>("activity", { append: async (row) => void rows.push(row) }),
        },
    );
    const routes = createExtensionOwnRoutes(services);
    const doors = createExtensionDoors(services);
    const app = new Hono()
        .get("/extension/settings", routes.settings)
        .get("/extension/events", routes.events)
        .post("/extension/work/hold", doors.hold)
        .post("/extension/exec", doors.exec)
        .post("/extension/activity", doors.activity);
    const listen = async (token: string, kinds: string) => framesOf(await app.request(`/extension/events?kinds=${kinds}`, as(token)), ExtensionEventSchema);
    return { root, app, events, services, rows, live, listen };
};

test("an extension reads its own settings, secrets included, and nobody else's token gets them", async () => {
    const { root, services, app } = setup();
    await writeExtensionSettings(root, services.extensionSecretVault, "acme.plain", { engine: "server", token: "s3cret" }, new Set(["token"]));
    expect(await (await app.request("/extension/settings", as("plain-token"))).json()).toEqual({ settings: { engine: "server", token: "s3cret" } });
    expect(await (await app.request("/extension/settings", as("maintenance-token"))).json()).toEqual({ settings: {} });
    expect((await app.request("/extension/settings")).status).toBe(403);
    expect((await app.request("/extension/settings", as("uninstalled-token"))).status).toBe(404);
});

describe("the event stream", () => {
    test("a kind the manifest does not declare is refused, and an unknown one too", async () => {
        const { app } = setup();
        const refused = await app.request("/extension/events?kinds=activity", as("plain-token"));
        expect([refused.status, await refused.json()]).toEqual([
            403,
            { error: `extension "acme.plain" did not declare the event kind "activity": add it to permissions.events in its manifest` },
        ]);
        expect((await app.request("/extension/events?kinds=deploys", as("maintenance-token"))).status).toBe(400);
    });

    test("one that asked for no kind hears a heartbeat, its own settings' changed keys and the workspace's writes, and nothing declared", async () => {
        const { root, services, events, listen } = setup();
        const vault = services.extensionSecretVault;
        await writeExtensionSettings(root, vault, "acme.maintenance", { engine: "browser" }, new Set());
        await recordExtensionConversation(services.config.historyRoot, "fix-1", "acme.maintenance");
        const { frames, stop } = await listen("maintenance-token", "");
        await waitFor(() => expect(frames).toEqual([{ kind: "heartbeat" }]));

        events.publish("run.settled", { run: "r1", actor: undefined, speaker: undefined, closing: "", conversationId: "fix-1", failure: undefined });
        // Another extension's write tells this one nothing; its own names exactly the key that moved.
        await writeExtensionSettings(root, vault, "acme.plain", { engine: "server" }, new Set());
        await writeExtensionSettings(root, vault, "acme.maintenance", { engine: "server" }, new Set());
        await waitFor(() => expect(frames).toContainEqual({ kind: "settings", keys: ["engine"] }));
        announceUnwatchedWrite();
        await waitFor(() => expect(frames).toContainEqual({ kind: "files", paths: [] }));
        expect(new Set(frames.map(({ kind }) => kind))).toEqual(new Set(["heartbeat", "settings", "files"]));
        expect(frames.filter(({ kind }) => kind === "settings")).toHaveLength(1);
        await stop();
    });

    test("a run ends in its own conversation and not in another's, activity is told at once and as it flips, and a CI frame as it is published", async () => {
        const { events, services, live, listen } = setup();
        live.turn = true;
        await recordExtensionConversation(services.config.historyRoot, "fix-1", "acme.maintenance");
        await recordExtensionConversation(services.config.historyRoot, "theirs-1", "acme.plain");
        const { frames, stop } = await listen("maintenance-token", "run,activity,ci");
        await waitFor(() => expect(frames).toContainEqual({ kind: "activity", live: true }));

        const settled = { run: "r1", actor: undefined, speaker: undefined, closing: "Fixed the test." };
        for (const conversationId of ["theirs-1", "someone-else", "fix-1"]) {
            events.publish("run.settled", { ...settled, conversationId, failure: "the allowance ran out" });
        }
        live.turn = false;
        events.publish("turn.finished", { conversationId: "fix-1", prompt: "", outcome: { ok: true } });
        const job = {
            kind: "job" as const,
            repo: "web",
            host: "github" as const,
            project: "acme/web",
            runId: 7,
            job: "verify",
            branch: "main",
            sha: "abc",
            status: "failed" as const,
            url: "https://github.com/acme/web/actions/runs/7",
            failed: { jobId: 70 },
        };
        publishCiFeed(job);
        await waitFor(() => {
            expect(frames.filter(({ kind }) => kind === "run")).toEqual([
                { kind: "run", conversationId: "fix-1", run: "r1", outcome: "failed", error: "the allowance ran out", closing: "Fixed the test." },
            ]);
            expect(frames).toContainEqual({ kind: "activity", live: false });
            expect(frames).toContainEqual({ kind: "ci", event: job });
        });
        await stop();
    });

    // (2026-12-09) Not for a hosts change that moved nobody (a heartbeat's reading).
    test("the computers connected are told at once and each time one comes or goes", async () => {
        const { live, listen } = setup();
        const { frames, stop } = await listen("maintenance-token", "devices");
        const told = () => frames.flatMap((frame) => (frame.kind === "devices" ? [frame.connected] : []));
        await waitFor(() => expect(told()).toEqual([["rog"]]));
        live.computers = ["rog", "jurek"];
        publishRuntimeChange("hosts");
        await waitFor(() => expect(told()).toEqual([["rog"], ["jurek", "rog"]]));
        publishRuntimeChange("hosts");
        // The feed folds a burst into one: that change is heard on its own before the next one moves anybody.
        await Bun.sleep(300);
        live.computers = ["rog"];
        publishRuntimeChange("hosts");
        await waitFor(() => expect(told()).toEqual([["rog"], ["jurek", "rog"], ["rog"]]));
        await stop();
    });

    test("one let go of while its settings are still being read leaves nobody listening", async () => {
        const { services, app, live } = setup();
        const reading = Promise.withResolvers<void>();
        const vault = services.extensionSecretVault;
        let asked = 0;
        Object.assign(services, {
            extensionSecretVault: {
                ...vault,
                all: async () => {
                    asked += 1;
                    await reading.promise;
                    return await vault.all();
                },
            },
        });
        const looked = jest.fn(() => live.computers);
        Object.assign(services, { hostHub: { connected: looked } });
        const answer = await app.request("/extension/events?kinds=devices", as("maintenance-token"));
        await waitFor(() => expect(asked).toBe(1));
        await answer.body?.cancel();
        reading.resolve();
        await waitFor(() => expect(looked).toHaveBeenCalledTimes(1));
        await Bun.sleep(20);
        publishRuntimeChange("hosts");
        await Bun.sleep(300);
        expect(looked).toHaveBeenCalledTimes(1);
    });
});

describe("holding work", () => {
    // Nothing else in flight: no conversations, no subagents.
    const quiet = {
        agents: unstubbed<Services["agents"]>("agents", {}),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            inFlightIds: () => [],
            landingIds: () => [],
            holdings: createHoldingsIndex(() => undefined).holdings,
        }),
    };
    const held = { kind: "extension" as const, name: "acme.maintenance: code-health probes" };

    test("a hold keeps the machine up and a restart waiting while held, one with a moment is only promised for then, and both go when their holder does", async () => {
        const { app } = setup();
        const hold = (token: string, body: object) => app.request("/extension/work/hold", as(token, body));
        expect((await hold("plain-token", { label: "x" })).status).toBe(403);
        const at = Date.now() + 1_800_000;
        const promised = framesOf(await hold("maintenance-token", { label: "a re-run", at }), ExtensionEventSchema);
        await waitFor(() => expect(nextPromisedWorkAt()).toBe(at));
        expect(workingNow(quiet, "idle-stop")).toEqual([]);

        const now = framesOf(await hold("maintenance-token", { label: "code-health probes" }), ExtensionEventSchema);
        await waitFor(() => expect(now.frames).toContainEqual({ kind: "heartbeat" }));
        expect(workingNow(quiet, "idle-stop")).toEqual([held]);
        expect(workingNow(quiet, "restart")).toContainEqual(held);

        // A holder that dies closes its connection, and nothing it held is left behind.
        await Promise.all([promised.stop(), now.stop()]);
        await waitFor(() => expect([workHolds(), nextPromisedWorkAt()]).toEqual([[], undefined]));
        expect(workingNow(quiet, "idle-stop")).toEqual([]);
    });
});

test("a command of a declared class runs under admission and answers what it did; one of another class, or with no room, never runs", async () => {
    const { app, root, services } = setup();
    const run = (argv: string[], kind: string) => app.request("/extension/exec", as("maintenance-token", { argv, class: kind, timeoutMs: 30_000, outputBytes: 4096 }));
    const answered = await run(["sh", "-c", "echo found; echo warned >&2; exit 3"], "command");
    expect(ExtensionExecResultSchema.parse(await answered.json())).toEqual({ waitedMs: 0, exitCode: 3, stdout: "found\n", stderr: "warned\n", truncated: false });

    const marker = join(root, "ran");
    const undeclared = await run(["touch", marker], "toolchain");
    expect([undeclared.status, await undeclared.json()]).toEqual([
        403,
        { error: `extension "acme.maintenance" did not declare the workload class "toolchain": add it to permissions.exec in its manifest` },
    ]);
    const message = "There is no room for background work right now.";
    Object.assign(services, { resources: unstubbed<Services["resources"]>("resources", { admit: async () => ({ verdict: "refuse", message, waitedMs: 5 }) }) });
    expect(ExtensionExecResultSchema.parse(await (await run(["touch", marker], "command")).json())).toEqual({ refused: message, waitedMs: 5, stdout: "", stderr: "", truncated: false });
    expect(await Bun.file(marker).exists()).toBe(false);
});

// (2026-11-26) Named on the row from its token, never from the body.
test("an extension writes a row in the activity feed under its own name, and a row that is no row is refused", async () => {
    const { app, rows } = setup();
    const row = { type: "ci.repair_started", content: "main of web started failing.", outcome: "ok" as const, conversationId: "fix-web-1" };
    expect((await app.request("/extension/activity", as("plain-token", row))).status).toBe(200);
    expect((await app.request("/extension/activity", as("plain-token", { type: "Not A Type", content: "x" }))).status).toBe(400);
    expect(rows).toEqual([{ direction: "system", ...row, extra: { extension: "acme.plain" } }]);
});
