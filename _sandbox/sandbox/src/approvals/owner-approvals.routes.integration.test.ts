import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActionApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../app.js";
import { workspaceExtensionsRoot } from "../capabilities/extension-dirs.js";
import type { Services } from "../composition.js";
import { gateSettingsHooks } from "../guard/hooks/hook-approvals.js";
import { clientFor, proven } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { testConfig } from "../env.config.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { fileHeldWakesStore } from "../automations/held-wakes-store.js";
import { approvalStandings } from "./approval-decisions.js";
import { RUN_LOST } from "./approval-runs.js";
import { approvalsExecutorFor, createApprovalsExecutor } from "./approvals-executor.js";
import { approvalsDocument, fileApprovalsStore } from "./approvals-store.js";

// The approvals an agent must never give itself, over the daemon's HTTP surface with auth on: a workspace hook set, a
// workspace extension, an item in the approvals queue, and a wake an automation holds for a person. Every credential a program in the sandbox can hold is
// refused; the owner's session is not.

const OWNER = "owner-session";
const auth = {
    authorize: async (bearer: string | undefined) => {
        if (bearer !== OWNER) {
            throw new Error("no bearer");
        }
        return proven("owner@example.com", "owner");
    },
};
// Out of the panel's and the agent's reach by declaration (403), and nobody at all without a session (401).
const MACHINES: readonly [Record<string, string>, number][] = [[{ "x-intentic-panel": "panel-secret" }, 403], [{ "x-intentic-agent": "agent-secret" }, 403], [{}, 401]];

// A daemon with auth on, a hook set a turn found and a workspace extension nobody approved.
const sandbox = async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "owner-approvals-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "owner-approvals-history-"));
    await mkdir(join(workspace.root, ".claude"), { recursive: true });
    await writeFile(
        join(workspace.root, ".claude", "settings.json"),
        JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }),
    );
    const place = {
        cwd: workspace.root,
        home: join(historyRoot, "home"),
        configDir: join(historyRoot, "home", ".claude"),
        readable: (path: string) => path,
    };
    // No plugin module is in this set, so nothing is read.
    const unread = async (): Promise<never> => {
        throw new Error("no module was expected");
    };
    const digest = (await gateSettingsHooks(historyRoot, place, undefined, unread)).set?.digest ?? "";
    const dir = join(workspaceExtensionsRoot(workspace.root), "stranger");
    await mkdir(dir, { recursive: true });
    await writeFile(
        join(dir, "intentic-extension.json"),
        JSON.stringify({ publisher: "acme", name: "stranger", version: "1.0.0", engines: { intentic: "^2.0.0" } }),
    );
    const app = createApp(
        services({
            workspace,
            config: { ...testConfig, historyRoot },
            auth,
        }),
    );
    const extensionDigest = (await clientFor(app, { bearer: OWNER }).extensions.list()).pending[0]?.digest ?? "";
    return { app, digest, extensionDigest };
};

const post = (app: ReturnType<typeof createApp>, path: string, headers: Record<string, string>, body?: object): Promise<Response> =>
    Promise.resolve(
        app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? {}) }),
    );

test("no token a program holds approves a hook set or a workspace extension; the owner's session does", async () => {
    const { app, digest, extensionDigest } = await sandbox();
    const hooks = `/approvals/hooks/${digest}/approve`;
    const extension = `/extensions/acme.stranger/approve`;
    for (const [headers, refused] of MACHINES) {
        expect([headers, (await post(app, hooks, headers)).status]).toEqual([headers, refused]);
        expect([headers, (await post(app, extension, headers, { digest: extensionDigest })).status]).toEqual([headers, refused]);
    }

    const owner = { authorization: `Bearer ${OWNER}` };
    expect((await post(app, hooks, owner)).status).toBe(200);
    expect((await post(app, extension, owner, { digest: extensionDigest })).status).toBe(200);
    const listed = await clientFor(app, { bearer: OWNER }).extensions.list();
    expect(listed.pending).toEqual([]);
    expect(listed.extensions.some((entry) => entry.id === "acme.stranger")).toBe(true);
});

test("a queue item runs on the yes the owner's session records, never on one a file or a program's token claims", async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "owner-approvals-queue-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "owner-approvals-queue-history-"));
    const approvals = fileApprovalsStore(join(workspace.root, approvalsDocument.path));
    const daemon = services({
        workspace,
        approvals,
        config: { ...testConfig, historyRoot },
        auth,
    });
    const app = createApp(daemon);
    // Dated past the hold, so the executor the routes re-arm sleeps through the test and only the pass below runs.
    const later = Date.now() + 10 * 60_000;
    const errand: ActionApprovalSummary = {
        id: "errand",
        kind: "action",
        summary: "Order the toner",
        instructions: "Order it.",
        status: "proposed",
        scheduledAt: later,
    };
    await approvals.upsert(errand);
    // What a turn can do on its own: write an item as approved, and post an approval with the panel token it can read.
    await approvals.upsert({ ...errand, id: "planted", status: "approved" });
    const panel = await post(app, "/approvals", { "x-intentic-panel": "panel-secret" }, { ...errand, status: "approved" });
    expect(panel.status).toBe(403);

    await clientFor(app, { bearer: OWNER }).approvals.upsert({ ...errand, status: "approved" });
    const standingOf = await approvalStandings({ historyRoot, workspaceRoot: workspace.root });
    const listed = (await approvals.list()).approvals;
    expect(Object.fromEntries(await Promise.all(listed.map(async (item) => [item.id, await standingOf(item)])))).toEqual({
        errand: "approved",
        planted: "unapproved",
    });

    const started: string[] = [];
    const executor = createApprovalsExecutor({
        ...daemon,
        turns: {
            ...daemon.turns,
            start: async (turn) => {
                started.push(turn.prompt);
                return { refused: "recorded only" } as unknown as Awaited<ReturnType<Services["turns"]["start"]>>;
            },
        },
    });
    await executor.runDue(later + 1);
    executor.stop();
    approvalsExecutorFor(daemon).stop();

    expect(started).toHaveLength(1);
    expect(started[0]).toContain("errand.json");
    expect(started[0]).not.toContain("planted.json");
    const settled = new Map((await approvals.list()).approvals.map((item) => [item.id, item]));
    expect(settled.get("errand")?.status).toBe("running");
    expect(settled.get("planted")).toMatchObject({ status: "failed" });
    // Spent as it started: the item put back to approved by hand finds no yes left.
    expect(await (await approvalStandings({ historyRoot, workspaceRoot: workspace.root }))({ ...errand, status: "approved" })).toBe("unapproved");
});

// 2026-12-28: a release waiting for a build was marked failed, and the owner discarded the card of a run that went on.
test("an item whose run goes on is neither discarded nor started again, and its row says running once either was tried", async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "owner-approvals-run-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "owner-approvals-run-history-"));
    const approvals = fileApprovalsStore(join(workspace.root, approvalsDocument.path));
    const run = "approvals-action-x-1";
    const watched = [{ conversationId: run }];
    const daemon = services({
        workspace,
        approvals,
        config: { ...testConfig, historyRoot },
        auth,
        watchJournal: { list: async () => watched } as unknown as Services["watchJournal"],
        needs: { list: async () => [] } as unknown as Services["needs"],
    });
    const owner = clientFor(createApp(daemon), { bearer: OWNER });
    const release: ActionApprovalSummary = {
        id: "release",
        kind: "action",
        summary: "Publish the release",
        instructions: "Publish it.",
        status: "failed",
        error: RUN_LOST,
        startedAt: Date.now() - 10 * 3_600_000,
        conversationId: run,
    };
    const onFile = async () => (await approvals.list()).approvals.map(({ id, status, error }) => ({ id, status, error }));
    const runningAgain = (): Promise<void> => waitFor(async () => expect(await onFile()).toEqual([{ id: "release", status: "running", error: undefined }]), SETTLES);

    await approvals.upsert(release);
    await expect(owner.approvals.remove({ id: "release" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("still being carried out") });
    await runningAgain();
    await approvals.upsert(release);
    await expect(owner.approvals.upsert({ ...release, status: "approved" })).rejects.toMatchObject({ code: "CONFLICT" });
    await runningAgain();
    expect(await (await approvalStandings({ historyRoot, workspaceRoot: workspace.root }))({ ...release, status: "approved" })).toBe("unapproved");

    // The run over, the item is the owner's to drop.
    watched.pop();
    await owner.approvals.remove({ id: "release" });
    approvalsExecutorFor(daemon).stop();
    expect(await onFile()).toEqual([]);
});

// 2026-12-30: Retry was the one way on from a failure, so a release failed three times over with nobody put on why.
test("an agent put on a failure is told what stopped it, and the list says it is on it until its run ends", async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "owner-approvals-fix-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "owner-approvals-fix-history-"));
    const approvals = fileApprovalsStore(join(workspace.root, approvalsDocument.path));
    const prompts: string[] = [];
    let end = (): void => undefined;
    const over = new Promise<void>((resolve) => (end = resolve));
    const daemon = services({
        workspace,
        approvals,
        config: { ...testConfig, historyRoot },
        auth,
        async *agent(request) {
            prompts.push(request.spec.prompt);
            await over;
            yield { kind: "done" };
        },
    });
    const app = createApp(daemon);
    const owner = clientFor(app, { bearer: OWNER });
    const release: ActionApprovalSummary = {
        id: "release",
        kind: "action",
        summary: "Publish the release",
        instructions: "Publish it.",
        status: "failed",
        startedAt: 1000,
        finishedAt: 2000,
        conversationId: "approvals-action-x-1",
        error: "Nothing was published: one check failed.",
        report: "limits: 348 MB, may be 238",
    };
    await approvals.upsert(release);
    await approvals.upsert({ ...release, id: "waiting", status: "proposed" });
    expect((await owner.approvals.list()).fixes).toEqual({});

    for (const [headers, refused] of MACHINES.slice(1)) {
        expect([headers, (await post(app, "/approvals/release/fix", headers)).status]).toEqual([headers, refused]);
    }
    await expect(owner.approvals.fix({ id: "waiting" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(owner.approvals.fix({ id: "nothing" })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const { conversationId } = await owner.approvals.fix({ id: "release" });
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    for (const said of ["Publish the release", "Nothing was published: one check failed.", "limits: 348 MB, may be 238", "release.json", "approvals-action-x-1"]) {
        expect(prompts[0]).toContain(said);
    }
    // Pressed again while it works, the same agent answers; the item is as it was.
    expect(await owner.approvals.fix({ id: "release" })).toEqual({ conversationId });
    await waitFor(async () => expect((await owner.approvals.list()).fixes).toMatchObject({ release: { conversationId, ongoing: true, stance: "working" } }), SETTLES);
    expect((await approvals.list()).approvals.find(({ id }) => id === "release")).toEqual(release);

    end();
    await waitFor(async () => expect((await owner.approvals.list()).fixes?.["release"]).toMatchObject({ conversationId, ongoing: false }), SETTLES);
    // The same item failing another time is another failure, which nobody has been on.
    await approvals.upsert({ ...release, startedAt: 3000, finishedAt: 4000 });
    expect((await owner.approvals.list()).fixes).toEqual({});
    approvalsExecutorFor(daemon).stop();
});

test("a held wake is let out by the owner's session alone, on a yes recorded against it and spent with it", async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "owner-approvals-wake-")));
    const historyRoot = mkdtempSync(join(tmpdir(), "owner-approvals-wake-history-"));
    const heldWakes = fileHeldWakesStore(historyRoot);
    const held = await heldWakes.add({ automationId: "inbox", payload: "ping", createdAt: 1 });
    // A file a turn could only have put there by hand, in the one place it can still reach.
    await writeFile(join(historyRoot, "automation-holds", "torn.json"), "{ not json");
    const app = createApp(
        services({
            workspace,
            heldWakes,
            config: { ...testConfig, historyRoot },
            auth,
        }),
    );
    const approve = `/automations/pending/${held.id}/approve`;

    for (const [headers, refused] of MACHINES) {
        expect([headers, (await post(app, approve, headers)).status]).toEqual([headers, refused]);
    }
    expect(await heldWakes.list()).toEqual([held]);

    // The owner's list names what it cannot read, and still lists what it can.
    const owner = clientFor(app, { bearer: OWNER });
    expect(await owner.automations.pendingList()).toEqual({ approvals: [held], unreadable: ["torn.json"] });

    // Their yes lets it out and goes with it. The automation it was held for is not in this daemon, so nothing runs.
    const released = await post(app, approve, { authorization: `Bearer ${OWNER}` });
    expect(released.status).toBe(404);
    expect(await heldWakes.list()).toEqual([]);
    expect((await owner.automations.pendingList()).approvals).toEqual([]);
    expect(await post(app, approve, { authorization: `Bearer ${OWNER}` }).then((response) => response.status)).toBe(404);
});
