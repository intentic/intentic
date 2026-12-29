import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentOrigin, AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { automationConfig } from "../../harness/route-stores.testing.js";
import type { Services } from "../../composition.js";
import type { AutomationRecord } from "../automations-store.js";
import { RESTART_LOSSES, RESUME_NOTES, withoutResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { sqliteAgentsStore } from "../../conversations/registry/agents-store.js";
import { conversationsDbPath, openConversationsDb } from "../../store/conversations-db.js";
import type { JournalledFire } from "../../store/journals/turn-journal.js";
import { readRunLog } from "../../sessions/run-log.js";
import { runLogDir } from "../../sessions/turn-transcript.js";
import { answeringWake, bootAutomations, daemonOn, dyingWake, hangingWake, type TestDaemon } from "./restart.testing.js";
import { automationIdle, fireAutomation, recordHeldWake, runHeldWake } from "../fire/automation-fire.js";
import { createAutomationsScheduler } from "../scheduler.js";

// Restart durability of fires the scheduler admitted (../scheduler.ts, fire-admission.ts, ../fire-resume.ts): each test builds
// what a daemon had at the moment it died, kills it, and boots a second daemon on the same history with nothing of the
// first in memory, through the boot's own passes.

// A chat's visitor: a channel whose answer goes to its extension's gateway (restart.testing.ts bakes one).
const visitor = (automationId: string, n: number): AgentOrigin => ({ automationId, provider: "webchat", channelId: `visitor-${n}` });

// The payload line a wake was handed, which names the fire in these tests.
const payloadOf = (prompt: string): string => /--- Event payload ---\n(\S+)/.exec(prompt)?.[1] ?? "";
const answerTo = (prompt: string): string => `answer:${payloadOf(prompt)}`;

// What reached the visitor's channel through its gateway.
const repliesFor = (daemon: TestDaemon, origin: AgentOrigin): string[] =>
    daemon.delivered().filter((reply) => reply.channelId === origin.channelId).map((reply) => reply.text);

// The record as the manifest holds it now; a test that names one it never saved is broken.
const recordOf = async (services: Services, id: string): Promise<AutomationRecord> => {
    const found = await services.automations.get(id);
    if (found === undefined) {
        throw new Error(`no automation ${id}`);
    }
    return found;
};

const event = (id: string, extra: Parameters<typeof automationConfig>[1] = {}) => automationConfig(id, { trigger: { kind: "event" }, ...extra });

test("fires queued behind a running one, an approved hold among them, come back once each, in order, answering their visitors", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const cut: AgentTurn[] = [];
    const before = daemonOn(root, hangingWake(cut));
    await before.services.automations.upsert(event("desk"));
    const desk = await recordOf(before.services, "desk");
    void fireAutomation(before.services, desk, { payload: "one", origin: visitor("desk", 1), overlap: "queue" });
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    void fireAutomation(before.services, desk, { payload: "two", origin: visitor("desk", 2), overlap: "queue" });
    void fireAutomation(before.services, desk, { payload: "three", origin: visitor("desk", 3), overlap: "queue" });
    // A hold the owner approves while the automation is busy: queued behind it rather than dropped as overlapping.
    const hold = await before.services.heldWakes.add({ automationId: "desk", payload: "four", origin: visitor("desk", 4), createdAt: Date.now() });
    await before.services.heldWakes.approve(hold.id, "owner@example.com");
    const released = await before.services.heldWakes.release(hold.id, (wake) => recordHeldWake(before.services, wake));
    if (released === undefined) {
        throw new Error("the approved hold was not released");
    }
    void runHeldWake(before.services, desk, released);
    // One running, three waiting, every one of them on the journal; the hold left the queue only once it was there.
    await waitFor(async () => expect((await before.services.turnJournal.list()).map((entry) => entry.kind === "automation" && entry.state)).toEqual(["running", "queued", "queued", "queued"]), SETTLES);
    expect(await before.services.heldWakes.list()).toEqual([]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(4), SETTLES);
    await automationIdle("desk", after.services);

    expect(ran.map((turn) => payloadOf(turn.prompt))).toEqual(["one", "two", "three", "four"]);
    // The cut fire continues on the conversation it was cut on.
    expect(ran[0]?.conversationId).toBe(cut[0]?.conversationId);
    // An answer is written as its turn ends, a moment after the fire lets its lane go: what the visitor's next poll finds.
    for (const [n, word] of ["one", "two", "three", "four"].entries()) {
        await waitFor(async () => expect(repliesFor(after, visitor("desk", n + 1))).toEqual([`answer:${word}`]), SETTLES);
    }
    expect(await after.services.turnJournal.list()).toEqual([]);
    const runs = (await after.services.automations.get("desk"))?.runs ?? [];
    expect(runs.map((run) => run.outcome).toSorted()).toEqual(["completed", "completed", "completed", "completed", "interrupted"]);
});

test("an approved hold whose release died before taking it out of the queue runs once after the restart, and leaves the queue", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const before = daemonOn(root, hangingWake([]));
    await before.services.automations.upsert(event("gate"));
    const hold = await before.services.heldWakes.add({ automationId: "gate", payload: "approved", origin: visitor("gate", 1), createdAt: Date.now() });
    await before.services.heldWakes.approve(hold.id, "owner@example.com");
    const dying = before.services.heldWakes.release(hold.id, async (wake) => {
        await recordHeldWake(before.services, wake);
        throw new Error("the daemon died between journalling the release and taking the hold out");
    });
    await expect(dying).rejects.toThrow(/died/);
    expect((await before.services.heldWakes.list()).map((held) => held.id)).toEqual([hold.id]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("gate", after.services);

    expect(payloadOf(ran[0]?.prompt ?? "")).toBe("approved");
    expect(await after.services.heldWakes.list()).toEqual([]);
    await waitFor(async () => expect(repliesFor(after, visitor("gate", 1))).toEqual(["answer:approved"]), SETTLES);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

test("a first-fire watch that died after retiring itself still runs the fire it retired for, on the check it passed", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const marker = join(root, "checked-once");
    // Passes once only: a restart that ran the check again would skip, and the change it waited for would be lost.
    const watch = event("first", { until: "first-fire", guard: `test ! -e ${marker} && touch ${marker} && echo ready` });
    const before = daemonOn(root, hangingWake([]), { crashAt: (method, phase) => method === "setEnabled" && phase === "after" });
    await before.services.automations.upsert(watch);
    void fireAutomation(before.services, await recordOf(before.services, "first"));
    await waitFor(async () => expect((await before.services.turnJournal.list()).map((entry) => entry.kind === "automation" && entry.checked)).toEqual([true]), SETTLES);
    await waitFor(async () => expect((await daemonOn(root, hangingWake([])).services.automations.get("first"))?.enabled).toBe(false), SETTLES);

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("first", after.services);

    expect(ran[0]?.prompt).toContain("ready");
    const first = await after.services.automations.get("first");
    expect(first?.enabled).toBe(false);
    expect(first?.runs.map((run) => run.outcome)).toEqual(["completed"]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

test("a watch that died before moving its baseline fires the change once after the restart, and not again", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const page = join(root, "page.txt");
    const watch = event("page", { fireOn: "change", guard: `cat ${page}` });
    let watchWrites = 0;
    // Dies at the second baseline write: the first only notes what to compare against, the second is the change's.
    const before = daemonOn(root, hangingWake([]), { crashAt: (method, phase) => method === "recordWatch" && phase === "before" && ++watchWrites === 2 });
    await before.services.automations.upsert(watch);
    writeFileSync(page, "v1");
    await fireAutomation(before.services, await recordOf(before.services, "page"));
    writeFileSync(page, "v2");
    void fireAutomation(before.services, await recordOf(before.services, "page"));
    await waitFor(async () => expect((await before.services.turnJournal.list()).map((entry) => entry.kind === "automation" && entry.observedValue)).toEqual(["v2"]), SETTLES);

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("page", after.services);
    expect(ran[0]?.prompt).toContain("v2");
    expect((await after.services.automations.get("page"))?.watch?.value).toBe("v2");

    // The baseline the replay moved holds: the same page again is nothing new.
    await fireAutomation(after.services, await recordOf(after.services, "page"));
    expect(ran).toHaveLength(1);
});

test("a one-time wake that died between journalling its fire and switching off runs once, and the next poll does not repeat it", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const at = Date.now() - 1_000;
    const before = daemonOn(root, hangingWake([]), { crashAt: (method, phase) => method === "setEnabled" && phase === "before" });
    await before.services.automations.upsert(automationConfig("dentist", { trigger: { kind: "once", at } }));
    await createAutomationsScheduler(before.services).tick(Date.now());
    await waitFor(async () => expect((await before.services.turnJournal.list()).map((entry) => entry.kind === "automation" && entry.state)).toEqual(["queued"]), SETTLES);
    expect((await daemonOn(root, hangingWake([])).services.automations.get("dentist"))?.enabled).toBe(true);

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("dentist", after.services);
    await createAutomationsScheduler(after.services).tick(Date.now());
    await automationIdle("dentist", after.services);

    expect(ran).toHaveLength(1);
    const dentist = await after.services.automations.get("dentist");
    expect(dentist?.enabled).toBe(false);
    expect(dentist?.runs.map((run) => run.outcome)).toEqual(["completed"]);
});

/* A RUN THE RESTART CUT GOES ON WHERE IT WAS (2026-12-29). Its fire came back as if nothing had happened: no session, no
   record of what it had said, no word that it had been running, so it did its work, and posted or opened things, twice. */

const fireRow = async ({ services }: TestDaemon): Promise<JournalledFire> => {
    const row = (await services.turnJournal.list()).find((entry): entry is JournalledFire => entry.kind === "automation");
    if (row === undefined) {
        throw new Error("no fire is journalled");
    }
    return row;
};

// A daemon whose `desk` is mid-run, `words` said and on disk, about to die.
const cutMidRun = async (root: string, words = "Half of it is posted.") => {
    const cut: AgentTurn[] = [];
    const before = daemonOn(root, dyingWake(cut, words));
    await before.services.automations.upsert(event("desk"));
    void fireAutomation(before.services, await recordOf(before.services, "desk"), { payload: "one", origin: visitor("desk", 1), overlap: "queue" });
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    const conversationId = cut[0]?.conversationId ?? "";
    // The session once the runtime names it, and what it said once its log is written (a second apart).
    await waitFor(async () => {
        const { run, sessionId } = await fireRow(before);
        expect(sessionId).toBe("sess-1");
        expect((await readRunLog(runLogDir(before.services, conversationId), run?.id))?.rows.at(-1)?.text).toBe(words);
    }, SETTLES);
    return { before, conversationId, prompt: cut[0]?.prompt ?? "" };
};
const noticesOf = async (daemon: TestDaemon, conversationId: string) => (await daemon.rows(conversationId)).flatMap((row) => (row.noticeCode === undefined ? [] : [row.noticeCode]));

test("a run the restart cut goes on in its own session, told of the restart, with what it had done on the record once", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId, prompt } = await cutMidRun(root);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, () => "the other half"));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("desk", after.services);

    expect(ran[0]).toMatchObject({ conversationId, sessionId: "sess-1", resume: "restart" });
    // What a conversation's own turn is told, and the request as it stood, the reply still its sink's to carry.
    expect(ran[0]?.prompt).toStartWith(`${RESUME_NOTES.restart} ${RESTART_LOSSES}`);
    expect(withoutResumeNote(ran[0]?.prompt ?? "")).toEndWith(prompt);
    // The cut run's rows, the restart, then the rest: the wake's words stand once, and nothing says it stopped for good.
    const rows = await after.rows(conversationId);
    expect(rows.map((row) => [row.role, row.text])).toEqual([
        ["user", prompt],
        ["assistant", "Half of it is posted."],
        ["notice", expect.any(String)],
        ["assistant", "the other half"],
    ]);
    expect(await noticesOf(after, conversationId)).toEqual([{ code: "resumed", params: { reason: "restart" } }]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

test("a cut run whose session cannot go on fires again in a fresh one, told that it was interrupted", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    before.crash();

    const ran: AgentTurn[] = [];
    // Its session was minted on another provider than the one the re-fire's ladder resolves to.
    const registry = [conversationEntry({ id: conversationId, profile: { provider: "codex", harness: "native" }, sessionId: "sess-1" })];
    const after = daemonOn(root, answeringWake(ran, answerTo), { registry });
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("desk", after.services);
    expect(ran[0]?.sessionId).toBeUndefined();
    expect(ran[0]?.prompt).toStartWith(RESUME_NOTES.restart);
    expect(ran[0]?.prompt).toContain("fresh session");
    expect(payloadOf(ran[0]?.prompt ?? "")).toBe("one");
});

test("a cut run nothing picks up again stands on the record with what it had done, said as interrupted", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    await before.services.automations.setEnabled("desk", false);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    expect(ran).toEqual([]);
    expect((await after.rows(conversationId)).map((row) => row.role)).toEqual(["user", "assistant", "notice"]);
    expect(await noticesOf(after, conversationId)).toEqual([{ code: "restartInterrupted" }]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

// A wake its ladder moved onto the next rung is a turn of the turn journal's from then on, its fire's row on file until
// the fire has settled. Both came back at a boot in between.
test("a wake a turn of the turn journal carries on is not fired again beside it", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    before.crash();
    const db = openConversationsDb(conversationsDbPath(root));
    sqliteAgentsStore(db).save([conversationEntry({ id: conversationId })]);
    await before.services.turnJournal.recordTurn({ kind: "turn", turn: { prompt: "one", conversationId }, startedAt: Date.now(), attempts: 0, run: { id: "run-next" } });

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await automationIdle("desk", after.services);
    expect(ran).toEqual([]);
    expect((await after.services.turnJournal.list()).map((entry) => entry.kind)).toEqual(["turn"]);
});

test("a run already on the record when the daemon died, its row still standing, is not run again", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    const { run } = await fireRow(before);
    await before.services.transcripts.append({ id: conversationId }, [{ role: "assistant", text: "All of it is posted.", ...(run && { run: run.id }) }]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await automationIdle("desk", after.services);
    expect(ran).toEqual([]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

// One a refusal ended is on the record too, but still owed: its ladder was looking for the rung that carries it on.
test("a run a refusal ended, its next rung not found before the restart, is still owed its fire", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    const row = await fireRow(before);
    await before.services.transcripts.append({ id: conversationId }, [{ role: "notice", text: "The provider is down.", ...(row.run && { run: row.run.id }) }]);
    await before.services.turnJournal.recordFire({ ...row, run: { id: row.run?.id ?? "", refused: true } });
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("desk", after.services);
    expect(payloadOf(ran[0]?.prompt ?? "")).toBe("one");
});

/* A STOP OUTLIVES THE RESTART THAT CUT IT (2026-12-29). A stop takes the seconds its turn needs to unwind, up to half a
   minute, and was held in memory only: a restart within them brought back the very wake a person had just stopped. */
test("a wake stopped before the restart, its unwind unfinished, is not run again and stands as stopped", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const { before, conversationId } = await cutMidRun(root);
    // This turn never unwinds, so the stop is still waiting when the daemon dies.
    void before.services.turns.stop({ conversationId, live: true });
    await waitFor(async () => expect((await fireRow(before)).run).toMatchObject({ stopped: true }), SETTLES);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, answerTo));
    await bootAutomations(after.services);
    await automationIdle("desk", after.services);
    expect(ran).toEqual([]);
    expect(await after.services.turnJournal.list()).toEqual([]);
    expect((await after.rows(conversationId)).map((row) => row.role)).toEqual(["user", "assistant", "notice"]);
    expect(await noticesOf(after, conversationId)).toEqual([{ code: "stopped" }]);
    expect((await recordOf(after.services, "desk")).runs).toEqual([expect.objectContaining({ outcome: "interrupted", detail: expect.stringContaining("stopped"), conversationId })]);
});

test("a stop that unwound before the restart leaves nothing to come back", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-fires-"));
    const cut: AgentTurn[] = [];
    const unwinding = async function* (input: AgentTurn, signal: AbortSignal | undefined): AsyncGenerator<AgentEvent> {
        cut.push(input);
        yield { kind: "session", sessionId: "sess-1" };
        await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
    };
    const before = daemonOn(root, unwinding);
    await before.services.automations.upsert(event("desk"));
    void fireAutomation(before.services, await recordOf(before.services, "desk"), { payload: "one", origin: visitor("desk", 1) });
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    expect(await before.services.turns.stop({ conversationId: cut[0]?.conversationId ?? "", live: true })).toEqual({ stopped: true });
    await automationIdle("desk", before.services);
    expect(await before.services.turnJournal.list()).toEqual([]);
});
