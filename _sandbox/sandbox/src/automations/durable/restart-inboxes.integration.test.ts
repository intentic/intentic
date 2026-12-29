import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { type ListenerMessage, ListenerMessageSchema } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import { automationConfig } from "../../harness/route-stores.testing.js";
import { listenerInboxDocument, workspaceInboxDocument } from "./inbox-store.js";
import { dispatchListenerMessage } from "../listeners.js";
import { answeringWake, bootAutomations, daemonOn, hangingWake } from "./restart.testing.js";
import { heldTurns } from "../automation-daemon.testing.js";
import { automationInboxesInFlight, interruptedFiresInFlight } from "../fire-resume.js";
import { readKinds, RESUMES } from "../../seams/restart/in-flight.testing.js";
import { automationIdle } from "../fire/automation-fire.js";
import { dispatchWorkspaceEvent } from "../workspace-events.js";

// Restart durability of what waits before a fire is admitted (inbox-store.ts): a channel message in its debounce or
// behind a running fire, a workspace event in its chore's queue. Each test leaves a daemon dead with work waiting, then
// boots a second one on the same history with nothing of the first in memory.

// The inbox rows on disk, read through their own document's schema; no file yet is an empty inbox.
const rowsOf = <S extends z.ZodType>(root: string, document: { readonly path: string; readonly schema: S }): z.output<S>[] => {
    const file = join(root, "history", document.path);
    return z.array(document.schema).parse(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
};
const waitingMessages = (root: string): string[] => rowsOf(root, listenerInboxDocument).map((row) => ListenerMessageSchema.parse(JSON.parse(row.line)).id);
const waitingEvents = (root: string): string[] => rowsOf(root, workspaceInboxDocument).map((row) => row.event.agentId);

const said = (id: string, channelId: string, content: string): ListenerMessage => ({
    provider: "webchat",
    type: "message",
    id,
    channelId,
    author: { id: "u1", name: "alice" },
    content,
    timestamp: "2026-10-19T00:00:00.000Z",
});

const WORDS = ["first", "second", "third", "fourth"];
const wordOf = (prompt: string): string => WORDS.find((word) => prompt.includes(`"content":"${word}"`)) ?? "";

test("channel messages waiting behind a running fire or in their debounce are answered once each after a restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-inbox-"));
    const cut: AgentTurn[] = [];
    const before = daemonOn(root, hangingWake(cut));
    await before.services.automations.upsert(automationConfig("desk", { trigger: { kind: "listener", provider: "webchat" } }));
    await dispatchListenerMessage(before.services, said("m1", "c1", "first"), 5);
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    // The turn running on c1 does not take it, so it waits for a fire of its own; c2's sits in a long debounce.
    await dispatchListenerMessage(before.services, said("m2", "c1", "second"), 5);
    await dispatchListenerMessage(before.services, said("m3", "c2", "third"), 60_000);
    // Answered {ok:true} already: what the senders were told is only true because these are on disk.
    expect(waitingMessages(root)).toEqual(["m2", "m3"]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, (prompt) => `answer:${wordOf(prompt)}`));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(3), SETTLES);
    await automationIdle("desk", after.services);

    // The cut fire comes back on its own conversation, and the message that waited behind it continues that conversation
    // after it. c2's is a thread of its own, run beside c1's rather than behind it, so across threads only the set is owed.
    expect(ran.filter((turn) => turn.conversationId === cut[0]?.conversationId).map((turn) => wordOf(turn.prompt))).toEqual(["first", "second"]);
    expect(ran.map((turn) => wordOf(turn.prompt)).toSorted()).toEqual(["first", "second", "third"]);
    const replies = (channelId: string): string[] => after.delivered().filter((reply) => reply.channelId === channelId).map((reply) => reply.text);
    // An answer is written as its turn ends, a moment after the fire lets its lane go: what the visitor's next poll finds.
    await waitFor(async () => expect(replies("c1")).toEqual(["answer:first", "answer:second"]), SETTLES);
    await waitFor(async () => expect(replies("c2")).toEqual(["answer:third"]), SETTLES);
    expect(waitingMessages(root)).toEqual([]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});

/* WORDS TAKEN INTO A RUNNING TURN (2026-12-29). A message goes into the channel turn already running when its runtime takes
   words mid-turn. Its inbox row went the moment it was taken and the fire's row held the first message alone, so a
   restart before that turn ended brought the fire back without it: the sender had been told it was in, and it was gone. */

// A desk whose running turn takes what is said into it, one message in and a second said into it.
const midAnswer = async (root: string, wake: Parameters<typeof daemonOn>[1]) => {
    const daemon = daemonOn(root, wake, { takesSteers: true });
    await daemon.services.automations.upsert(automationConfig("desk", { trigger: { kind: "listener", provider: "webchat" } }));
    await dispatchListenerMessage(daemon.services, said("m1", "c1", "first"), 5);
    return daemon;
};
const wordsIn = (prompt: string): string[] => WORDS.filter((word) => prompt.includes(`"content":"${word}"`));

test("a message taken into the running turn comes back with the turn a restart cut, answered once, and is owed nothing after", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-inbox-"));
    const cut: AgentTurn[] = [];
    const before = await midAnswer(root, hangingWake(cut));
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    await dispatchListenerMessage(before.services, said("m2", "c1", "second"), 5);
    await waitFor(() => expect(waitingMessages(root)).toEqual([]), SETTLES);
    expect(cut).toHaveLength(1);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, (prompt) => `answer:${wordsIn(prompt).join("+")}`));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(1), SETTLES);
    await automationIdle("desk", after.services);
    expect(wordsIn(ran[0]?.prompt ?? "")).toEqual(["first", "second"]);
    await waitFor(() => expect(after.delivered().map((reply) => reply.text)).toEqual(["answer:first+second"]), SETTLES);
    // Told once, as the message it is, not a second time among what was said mid-turn.
    expect(ran[0]?.prompt.split(`"content":"second"`)).toHaveLength(2);
    expect(await after.services.turnJournal.list()).toEqual([]);
    after.crash();

    const again: AgentTurn[] = [];
    const next = daemonOn(root, answeringWake(again, () => "again"));
    await bootAutomations(next.services);
    await automationIdle("desk", next.services);
    expect(again).toEqual([]);
});

test("a turn that ends normally takes what it was told with it: the next boot replays none of it", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-inbox-"));
    const held = heldTurns();
    const before = await midAnswer(root, held.wake);
    await waitFor(() => expect(held.turns).toHaveLength(1), SETTLES);
    await dispatchListenerMessage(before.services, said("m2", "c1", "second"), 5);
    await waitFor(() => expect(waitingMessages(root)).toEqual([]), SETTLES);
    held.releaseAll();
    await automationIdle("desk", before.services);
    expect(held.turns).toHaveLength(1);
    expect(await before.services.turnJournal.list()).toEqual([]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, () => "again"));
    await bootAutomations(after.services);
    await automationIdle("desk", after.services);
    expect(ran).toEqual([]);
});

// What the boot replays is what it read before the gate opened: a message this daemon takes in while the replay runs is
// its own to fire, never the replay's, so it is answered once. (Before 2026-10-20 a set of the ids each daemon carried kept
// the replay off it.)
test("a message that arrives after the boot read the inboxes is answered once, by its own fire, beside the replayed ones", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-inbox-"));
    const before = daemonOn(root, hangingWake([]));
    await before.services.automations.upsert(automationConfig("desk", { trigger: { kind: "listener", provider: "webchat" } }));
    await dispatchListenerMessage(before.services, said("m3", "c2", "third"), 60_000);
    expect(waitingMessages(root)).toEqual(["m3"]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, (prompt) => `answer:${wordOf(prompt)}`));
    const left = await readKinds(after.services, [interruptedFiresInFlight, automationInboxesInFlight]);
    await dispatchListenerMessage(after.services, said("m4", "c3", "fourth"), 5);
    for (const work of left) {
        await work.recover(RESUMES);
    }
    await waitFor(() => expect(ran.map((turn) => wordOf(turn.prompt)).toSorted()).toEqual(["fourth", "third"]), SETTLES);
    await automationIdle("desk", after.services);
    expect(ran).toHaveLength(2);
    expect(waitingMessages(root)).toEqual([]);
});

const settled = (agentId: string): WorkspaceEvent => ({
    event: "turn.settled",
    agentId,
    branch: `agent/${agentId}`,
    outcome: "landed",
    repos: [{ repo: "root", from: "abc123", dir: `/history/worktrees/${agentId}` }],
});

test("workspace events waiting on a busy chore run once each, in order, after a restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-inbox-"));
    const cut: AgentTurn[] = [];
    const before = daemonOn(root, hangingWake(cut));
    await before.services.automations.upsert(automationConfig("review", { trigger: { kind: "workspace", event: "turn.settled" } }));
    await dispatchWorkspaceEvent(before.services, settled("agent-1"));
    await waitFor(() => expect(cut).toHaveLength(1), SETTLES);
    await dispatchWorkspaceEvent(before.services, settled("agent-2"));
    await dispatchWorkspaceEvent(before.services, settled("agent-3"));
    expect(waitingEvents(root)).toEqual(["agent-2", "agent-3"]);
    before.crash();

    const ran: AgentTurn[] = [];
    const after = daemonOn(root, answeringWake(ran, () => "reviewed"));
    await bootAutomations(after.services);
    await waitFor(() => expect(ran).toHaveLength(3), SETTLES);
    await automationIdle("review", after.services);

    const agentOf = (prompt: string): string => /"agentId":"([^"]+)"/.exec(prompt)?.[1] ?? "";
    expect(ran.map((turn) => agentOf(turn.prompt))).toEqual(["agent-1", "agent-2", "agent-3"]);
    expect(waitingEvents(root)).toEqual([]);
    expect(await after.services.turnJournal.list()).toEqual([]);
});
