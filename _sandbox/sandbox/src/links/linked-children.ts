import { randomUUID } from "node:crypto";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import { childReportPrompt } from "@intentic/sandbox-contract/events/agent-words";
import { linkedQuestionWords } from "@intentic/sandbox-contract/events/child-news";
import { LINK_MAX_HOPS, type LinkTask, type LinkTaskStatus } from "@intentic/sandbox-contract/schemas/links";
import { LINKED_PREFIX, newConversationId, ROUTE_CONVERSATION_PREFIX } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { type LinkListing, listLinkCards } from "./link-listing.js";
import { familyRootOf } from "../auth/principal.js";
import type { ChildActionResult, ChildParent, ChildSpawnResult, PendingChildCard } from "../agent/subagents/children.js";
import { noteQueuedReport } from "../agent/subagents/waiting/queued-reports.js";
import {
    blockedMoveReporter,
    type LinkedChildBirth,
    noteSpawnedChild,
    openLinkedChild,
    settleSpawnedChild,
    subagentEndingReported,
    subagentEndingReporter,
} from "../agent/subagents/subagents.js";
import { deliverWake, type WakeDoors } from "../seams/wake-delivery.js";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";
import type { TurnStanding } from "../conversations/actor/turn-standing.js";
import { conversationTaintWords as taintOf, markConversationTaint } from "../guard/turn-taint.js";
import { opt } from "../opt.js";
import { linkAnswer, linkAsk, linkHello, linkMessage, linkStatus, linkStop } from "../sandboxes/link-client.js";
import { askedOf, type AskedChild, childrenFile, type ChildrenFile, type Live, type StoredChild } from "./linked-children-store.js";
import {
    answerContact,
    cancelContact,
    type ContactEngine,
    contactDestination,
    type ContactSends,
    delegateToContact,
    heardFiles,
    heardRefusal,
    heardUpdate,
    moveCardToContact,
    type MoveToContact,
    resumeContact,
    type ReturnedMessage,
    returnedWords,
    sendToContact,
    withContact,
} from "./contact-children.js";
import { LINK_CONVERSATION_PREFIX } from "./link-tasks.js";
import { answeringWire, createLinkBackoff, type LinkBackoff, nextRetry } from "./link-backoff.js";
import { cardOrPersonDestination, type PersonRoutes, personDestination, targetFor, unreachedWords } from "./linked-destinations.js";

// THE ASKING SIDE OF A LINK: a task this sandbox's agent handed to another of the owner's sandboxes (`delegate`), kept on
// the parent's roster as a `linked` subagent so `wait`, `send`, `answer` and `cancel` reach it the way they reach a child
// spawned here. What differs is where it lives: its conversation, its worktree, its credentials and its landing are the
// other sandbox's, under the terms its owner set on the link, and nothing of it ever comes back into this checkout.
//
// A follower long-polls the far side for each task until it settles, moving the roster record as the task moves, and its
// ending reaches the parent as a spawned child's does: a parked wait takes it, or it wakes the parent. The far side's
// words are another sandbox's agent's, so they reach the parent as outside content.

// Every roster id a link task gets, which also tells a supervisor's call which engine it is for. The prefix itself
// lives with the ids (conversation-ids.ts).
export { LINKED_PREFIX };
// How long a follower waits before asking again when the far side did not answer, growing to the ceiling (link-backoff.ts).
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 60_000;
// Characters of a report a wake says inline; the rest stays over there, and a wait hands it whole.
const REPORT_CHARS = 4_000;

export interface DelegateAsk {
    // The link card's id: the agent's name for the other sandbox; with `via: "person"`, a sandbox's name or id that the
    // person this conversation acts for is in (linked-destinations.ts); with `via: "contact"`, a contact's id (its tool
    // server, s2s/contacts/contact-mounts.ts). Any name is first looked for among the contacts the conversation may use.
    readonly to: string;
    readonly via?: "person" | "contact" | undefined;
    readonly task: string;
    readonly description?: string | undefined;
}


export interface LinkWire {
    readonly hello: typeof linkHello;
    readonly ask: typeof linkAsk;
    readonly status: typeof linkStatus;
    readonly message: typeof linkMessage;
    readonly answer: typeof linkAnswer;
    readonly stop: typeof linkStop;
}

const WIRE: LinkWire = { hello: linkHello, ask: linkAsk, status: linkStatus, message: linkMessage, answer: linkAnswer, stop: linkStop };

export interface LinkedChildrenDeps {
    readonly capabilities: () => Promise<readonly Capability[]>;
    readonly conversations: Pick<ConversationActors, "holdings" | "send">;
    readonly standingOf: (conversationId: string) => TurnStanding | undefined;
    // A conversation's registry facts: who started it, its title.
    readonly entryOf: (conversationId: string) => { readonly startedBy?: string | undefined; readonly title?: string | undefined } | undefined;
    // What a conversation runs as now, which a wake into it continues.
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    // How many links the task a conversation here was opened by had crossed; undefined for one no link opened.
    readonly inboundHops: (conversationId: string) => Promise<number | undefined>;
    readonly doors: WakeDoors;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly historyPath: string;
    // The wire, injectable so a test can stand the far sandbox in.
    readonly wire?: LinkWire;
    // Handing work on as the person a conversation acts for (person-routes.ts); absent, only link cards take tasks.
    readonly personRoutes?: PersonRoutes;
    // Handing work to a contact as `task.*` messages (contact-children.ts, s2s/tasks/asking.ts); absent, none.
    readonly contacts?: ContactSends;
}

export interface LinkedChildren {
    readonly owns: (childId: string) => boolean;
    readonly delegate: (parent: ChildParent, ask: DelegateAsk) => Promise<ChildSpawnResult>;
    readonly links: (conversationId: string) => Promise<readonly LinkListing[]>;
    // One card's listing, for its own `about` tool; undefined for a card this turn was not granted.
    readonly about: (conversationId: string, link: string) => Promise<LinkListing | undefined>;
    readonly send: (parent: ChildParent, childId: string, message: string) => Promise<ChildActionResult>;
    readonly answer: (parent: ChildParent, childId: string, answers: Record<string, string[]>) => Promise<ChildActionResult>;
    readonly cancel: (parent: ChildParent, childId: string) => Promise<ChildActionResult>;
    readonly report: (childId: string) => string | undefined;
    readonly pendingQuestion: (childId: string) => PendingChildCard | undefined;
    readonly landing: (childId: string) => string | undefined;
    // A status a contact pushed for one of its tasks (`task.update`), and a `task.*` message to a contact let go undelivered.
    readonly heard: (contactId: string, requestId: string, status: LinkTaskStatus) => Promise<void>;
    readonly refused: (contactId: string, payload: S2sPayload, reason: string) => Promise<void>;
    // A message a contact's task sent back bound to it (`task` on the message): its files, named in the task's report.
    readonly files: (contactId: string, requestId: string, sent: ReturnedMessage) => Promise<void>;
    readonly moveToContact: MoveToContact;
    // Picks the following back up for every task still out at boot.
    readonly resume: () => Promise<void>;
    readonly close: () => void;
}

// Everything the engine's parts share: its deps, the wire, every task it knows, its file, and whether it has closed.
interface Engine extends ChildrenFile {
    readonly deps: LinkedChildrenDeps;
    readonly wire: LinkWire;
    readonly backoff: LinkBackoff;
    readonly live: Map<string, Live>;
    readonly state: { closed: boolean };
}

/** Where a linked task's work goes, in its parent's words. */
export const linkedLandingWords = (sandbox: string): string =>
    `Its work stays in the sandbox "${sandbox}": it ran in that sandbox's own copy of its repos and lands there, under that sandbox's own rules, never into your checkout.`;

const reportCut = (report: string, childId: string): string =>
    report.length <= REPORT_CHARS ? report : `${report.slice(0, REPORT_CHARS)}… (cut here: wait(target: "${childId}") returns its whole report)`;

// The source a linked task's words are marked with, wherever they reach this sandbox.
const outsideFrom = (stored: Pick<StoredChild, "sandbox" | "via">): string =>
    `the report of a task ${stored.via === "contact" ? "the contact" : "the linked sandbox"} "${stored.sandbox}" ran`;

const birthOf = (stored: AskedChild, status: LinkedChildBirth["status"], again: boolean): LinkedChildBirth => ({
    id: stored.id,
    ...opt("description", stored.description),
    linked: {
        link: stored.link,
        sandbox: stored.sandbox,
        ...opt("sandboxId", stored.sandboxId),
        conversationId: stored.remote,
        // The roster's `via` stays the person's alone: a contact's task says so by `contact`, which an older editor drops.
        ...opt("via", stored.via === "person" ? ("person" as const) : undefined),
        ...opt("contact", stored.contact),
    },
    status,
    ...opt("again", again ? (true as const) : undefined),
});

const openRecord = (engine: Engine, stored: AskedChild, status: LinkedChildBirth["status"], again: boolean): void =>
    openLinkedChild({ conversationId: stored.parent, conversations: engine.deps.conversations, subagentsDir: undefined }, birthOf(stored, status, again));

// Words into the parent's turn, as the sandbox's and marked as the far side's; where they went, or nowhere.
const sayToParent = async (engine: Engine, stored: StoredChild, prompt: string, messageId: string): Promise<"said" | "queued" | "none"> => {
    const profile = engine.deps.profileOf(stored.parent);
    if (profile === undefined || engine.deps.entryOf(stored.parent) === undefined) {
        return "none";
    }
    const receipt = await deliverWake(engine.deps.doors, {
        conversationId: stored.parent,
        prompt,
        voice: "sandbox",
        outside: outsideFrom(stored),
        profile,
        messageId,
        source: "links",
    });
    if ("why" in receipt || "invalid" in receipt) {
        engine.deps.logger.info({ parent: stored.parent, child: stored.id }, "linked task: its parent took nothing");
        return "none";
    }
    return receipt.delivered === "queued" ? "queued" : "said";
};

// The task settled over there: filed before the record ends (a restart finds the report), which reaches the parent unless a wait took it.
const settle = async (engine: Engine, child: Live, status: "completed" | "failed" | "killed", closing: string, error?: string): Promise<void> => {
    const { stored } = child;
    const { conversations, logger } = engine.deps;
    // A contact's task names the files it sent back bound to it (contact-children.ts heardFiles) under its own words.
    const report = [closing, returnedWords(stored.sandbox, stored.returned) ?? ""].filter((part) => part !== "").join("\n\n");
    child.report = report;
    // The far side's words reach the parent's live turn whichever door hands them over.
    markConversationTaint(stored.parent, outsideFrom(stored));
    if (stored.settledAt === undefined) {
        stored.settledAt = Date.now();
        stored.report = report === "" ? undefined : report;
        await engine.put(stored).catch((failure: Error) => logger.warn({ err: failure, child: stored.id }, "linked task: its ending was not filed"));
    }
    settleSpawnedChild(conversations, stored.id, { status, report, ...opt("error", error) });
    const reported = subagentEndingReporter(conversations, stored.id);
    if (subagentEndingReported(conversations, stored.id)) {
        return;
    }
    const messageId = `linked-report-${randomUUID()}`;
    const ended = error === undefined ? [] : [`It ended: ${error}`];
    const prompt = childReportPrompt({
        child: stored.id,
        title: stored.description,
        failed: status !== "completed",
        report: [reportCut(report, stored.id), ...ended].filter((part) => part !== "").join("\n\n"),
        verification: undefined,
        landing: linkedLandingWords(stored.sandbox),
    });
    const said = await sayToParent(engine, stored, prompt, messageId);
    if (said === "queued") {
        noteQueuedReport(conversations, stored.id, { parent: stored.parent, messageId });
    } else if (said === "said") {
        reported();
    }
};

// A task parked over there: blocked on the roster, and a question the parent may answer said into its turn once.
const takeBlocked = async (engine: Engine, child: Live, status: LinkTaskStatus, before: LinkTaskStatus | undefined): Promise<void> => {
    const { stored } = child;
    const question = status.question;
    const waitingOn = status.waitingOn ?? "its owner over there";
    noteSpawnedChild(engine.deps.conversations, stored.id, { status: "blocked", summary: question?.questions[0]?.question ?? `Waiting on ${waitingOn}.` });
    if (question === undefined || before?.question?.requestId === question.requestId) {
        return;
    }
    const asked = blockedMoveReporter(engine.deps.conversations, stored.id);
    if (asked !== undefined && (await sayToParent(engine, stored, linkedQuestionWords(stored.id, stored.sandbox, question.questions), `linked-question-${randomUUID()}`)) !== "none") {
        asked();
    }
};

// One status read onto the roster record; true once the task has settled and the follower may stop.
const take = async (engine: Engine, child: Live, status: LinkTaskStatus): Promise<boolean> => {
    const before = child.last;
    child.last = status;
    const { conversations } = engine.deps;
    const report = status.report ?? "";
    switch (status.state) {
        case "held":
            noteSpawnedChild(conversations, child.stored.id, { status: "pending", summary: `Waiting for the owner of "${child.stored.sandbox}" to allow it there.` });
            return false;
        case "running":
            // A fresh run clears what the last parking said; a running one keeps its row as it is.
            noteSpawnedChild(conversations, child.stored.id, before?.state === "running" ? { status: "running" } : { status: "running", summary: "" });
            return false;
        case "blocked":
            await takeBlocked(engine, child, status, before);
            return false;
        case "finished":
            await settle(engine, child, "completed", report);
            return true;
        case "failed":
            await settle(engine, child, "failed", report, status.error ?? "its turn failed over there");
            return true;
        case "declined":
            await settle(engine, child, "failed", "", `The owner of "${child.stored.sandbox}" declined it, so nothing of it ran there.`);
            return true;
        case "stopped":
            await settle(engine, child, "killed", report, "It was stopped before it finished.");
            return true;
    }
};

// One look at the far side for the follower: settled (stop following), moved (look again now), or unanswered (wait first).
// A person route's pass the far side refused is asked for once more before the task is given up (route-client.ts).
const lookOnce = async (engine: Engine, child: Live, signal: AbortSignal, fresh = false): Promise<"settled" | "moved" | "unanswered"> => {
    const reached = await targetFor(engine.deps, child.stored, fresh);
    if (!("target" in reached)) {
        if ("retry" in reached) {
            noteSpawnedChild(engine.deps.conversations, child.stored.id, { summary: `${reached.retry}. Asking again.` });
            return "unanswered";
        }
        await settle(engine, child, "failed", "", `${reached.gone}, so nothing more can be read of it.`);
        return "settled";
    }
    const answer = await engine.wire.status(reached.target, child.stored.remote, { ...opt("after", child.last?.version) }, signal);
    if (answer.ok) {
        return (await take(engine, child, answer.value)) ? "settled" : "moved";
    }
    if (signal.aborted) {
        return "settled";
    }
    if (answer.status === 401 && child.stored.via === "person" && !fresh && answer.code === "pass") {
        return lookOnce(engine, child, signal, true);
    }
    if (answer.status === 401 || answer.status === 403 || answer.status === 404) {
        await forgetRefusedPairing(engine, child.stored, answer.code);
        await settle(engine, child, "failed", "", `"${child.stored.sandbox}" no longer answers for it: ${answer.message}.`);
        return "settled";
    }
    noteSpawnedChild(engine.deps.conversations, child.stored.id, { summary: `"${child.stored.sandbox}" did not answer: ${answer.message}. Asking again.` });
    return "unanswered";
};

// The far side no longer holds the person's pairing: the secret here goes too, so the next hand-over raises their card.
const forgetRefusedPairing = async (engine: Engine, stored: StoredChild, code: string | undefined): Promise<void> => {
    if (code === "pairing" && stored.person !== undefined && stored.sandboxId !== undefined) {
        await engine.deps.personRoutes?.forget(stored.sandboxId, stored.person);
    }
};

// Follows one task until it settles, the link goes, or the daemon closes. A far side that does not answer is asked
// again, ever less often; one that no longer knows the task or the link ends it as failed, since nothing will move it.
const follow = (engine: Engine, child: Live): void => {
    child.following?.abort();
    const following = new AbortController();
    child.following = following;
    const loop = async (): Promise<void> => {
        let retryMs = RETRY_FIRST_MS;
        for (;;) {
            if (engine.state.closed || following.signal.aborted) {
                return;
            }
            const looked = await lookOnce(engine, child, following.signal);
            if (looked === "settled") {
                return;
            }
            if (looked === "moved") {
                retryMs = RETRY_FIRST_MS;
                continue;
            }
            retryMs = await nextRetry(engine.backoff, child.stored.link, { ms: retryMs, first: RETRY_FIRST_MS, max: RETRY_MAX_MS }, following.signal);
        }
    };
    void loop().catch((error: Error) => engine.deps.logger.warn({ err: error, child: child.stored.id }, "linked task: the follower stopped"));
};

// How many links the parent's own work already crossed: the root of its family, opened by a link here or not.
const hopsOf = async (deps: LinkedChildrenDeps, conversationId: string): Promise<number> => {
    const at = familyRootOf((id) => deps.entryOf(id)?.startedBy, conversationId);
    // A family another sandbox opened here, over a link or routed as a person, counts as one more hop (2026-11-24).
    return at.startsWith(LINK_CONVERSATION_PREFIX) || at.startsWith(ROUTE_CONVERSATION_PREFIX) ? ((await deps.inboundHops(at)) ?? 0) + 1 : 0;
};

// The contact engine over this one's records (contact-children.ts), when this sandbox reaches contacts.
const contactEngineOf = (engine: Engine, sends: ContactSends): ContactEngine => ({
    sends,
    live: engine.live,
    put: engine.put,
    drop: engine.drop,
    open: (stored, status, again) => openRecord(engine, stored, status, again),
    take: (child, status) => take(engine, child, status),
    settle: (child, status, report, error) => settle(engine, child, status, report, error),
    note: (childId, summary) => noteSpawnedChild(engine.deps.conversations, childId, { summary }),
    tell: async (child, words) => void (await sayToParent(engine, child.stored, words, `linked-files-${randomUUID()}`)),
    taint: taintOf,
    logger: engine.deps.logger,
});

const delegate = async (engine: Engine, parent: ChildParent, ask: DelegateAsk): Promise<ChildSpawnResult> => {
    // A contact this conversation may use goes first (contact-children.ts), then a person route or a link card: asked for
    // as the person, their route; otherwise an older sandbox's card by that name, else the person's route after all.
    const where =
        (await contactDestination(engine.deps.contacts, engine.deps.capabilities, parent.conversationId, ask)) ??
        (await (ask.via === "person" ? personDestination : cardOrPersonDestination)(engine.deps, parent.conversationId, ask.to));
    if ("refused" in where) {
        return { ok: false, message: where.refused, ...opt("open", where.open) };
    }
    const hops = await hopsOf(engine.deps, parent.conversationId);
    if (hops >= LINK_MAX_HOPS) {
        return {
            ok: false,
            message: `This work already came here over ${hops} ${hops === 1 ? "link" : "links"}, and a task is never handed on past ${LINK_MAX_HOPS}.`,
        };
    }
    const id = `${LINKED_PREFIX}${newConversationId()}`;
    const asking: LinkTask = {
        requestId: id,
        task: ask.task,
        ...opt("title", ask.description?.slice(0, 80)),
        hops,
        ...opt("tainted", taintOf(parent.conversationId)),
        from: { conversation: parent.conversationId, ...opt("title", engine.deps.entryOf(parent.conversationId)?.title?.slice(0, 200)) },
    };
    const description = ask.description ?? ask.task.split("\n")[0]?.slice(0, 120);
    if ("contact" in where) {
        return delegateToContact(contactEngineOf(engine, where.sends), where.contact, { id, parent: parent.conversationId, asking, description }, linkedLandingWords);
    }
    const pending: StoredChild = {
        id,
        parent: parent.conversationId,
        ...where.filed,
        asking,
        ...opt("description", description),
        startedAt: Date.now(),
    };
    // Filed before it is asked: a daemon that stops between the two asks again at boot (reask), rather than leaving a
    // task over there that nobody here follows.
    await engine.put(pending);
    const asked = await engine.wire.ask(where.target, asking);
    if (!asked.ok) {
        await engine.drop(id);
        await forgetRefusedPairing(engine, pending, asked.code);
        return { ok: false, message: `"${pending.sandbox}" did not take the task: ${asked.message}.` };
    }
    const child = await adopt(engine, pending, asked.value);
    const { stored } = child;
    const held = asked.value.state === "held";
    await startFollowing(engine, child, asked.value, held ? "pending" : "running");
    engine.deps.logger.info({ child: id, parent: parent.conversationId, link: stored.link, remote: stored.remote }, "linked task: handed over");
    const note = held
        ? `Handed to "${stored.sandbox}", where it waits for that sandbox's owner to allow it: its Messages page lists it under Older sandboxes with the Allow, and turning off "Ask me first" there lets the link's next tasks start at once.`
        : `Handed to "${stored.sandbox}", which is working on it in its own conversation${stored.person === undefined ? "" : ` for ${stored.person}, who reads it there`}. ${linkedLandingWords(stored.sandbox)}`;
    return { ok: true, id, note: `${note} Supervise it with wait(target: "${id}").` };
};

const SENT_NOTES = {
    steered: "Steered: it lands between its tool calls over there.",
    queued: "Queued over there behind what that conversation is doing; supervise it with wait.",
    started: "Sent: it runs a follow-up turn over there. Supervise it with wait.",
} as const;

const sendTo = async (engine: Engine, child: Live, message: string): Promise<ChildActionResult> => {
    const reached = await targetFor(engine.deps, child.stored);
    if (!("target" in reached)) {
        return { ok: false, message: `${unreachedWords(reached)}, so the task cannot be reached now.` };
    }
    const sent = await engine.wire.message(reached.target, child.stored.remote, { message, ...opt("tainted", taintOf(child.stored.parent)) });
    if (!sent.ok) {
        return { ok: false, message: `"${child.stored.sandbox}" did not take it: ${sent.message}.` };
    }
    // A settled task reopens: its record is live again and the follower picks it back up.
    if (child.stored.settledAt !== undefined || child.following === undefined) {
        const { settledAt: _settled, report: _report, ...unsettled } = child.stored;
        child.stored = unsettled;
        child.report = undefined;
        await engine.put(child.stored);
        openRecord(engine, child.stored, "running", true);
        follow(engine, child);
    }
    return { ok: true, note: SENT_NOTES[sent.value.delivered] };
};

const answerTo = async (engine: Engine, child: Live, answers: Record<string, string[]>): Promise<ChildActionResult> => {
    const question = child.last?.question;
    if (question === undefined) {
        const parked = child.last?.state === "blocked";
        return {
            ok: false,
            message: parked ? `It waits on a card only the owner of "${child.stored.sandbox}" may answer, not on a question for you.` : "It is not waiting on a question.",
        };
    }
    const reached = await targetFor(engine.deps, child.stored);
    if (!("target" in reached)) {
        return { ok: false, message: `${unreachedWords(reached)}.` };
    }
    const answered = await engine.wire.answer(reached.target, child.stored.remote, { requestId: question.requestId, answers });
    return answered.ok ? { ok: true, note: "Answered: it carries on over there with your picks." } : { ok: false, message: answered.message };
};

const cancelOf = async (engine: Engine, child: Live): Promise<ChildActionResult> => {
    const reached = await targetFor(engine.deps, child.stored);
    if (!("target" in reached)) {
        return { ok: false, message: `${unreachedWords(reached)}.` };
    }
    const stopped = await engine.wire.stop(reached.target, child.stored.remote);
    if (!stopped.ok) {
        return { ok: false, message: `"${child.stored.sandbox}" did not stop it: ${stopped.message}.` };
    }
    child.following?.abort();
    child.following = undefined;
    await take(engine, child, stopped.value);
    return { ok: true, note: `Stopped over there. What it already changed stays in "${child.stored.sandbox}"; send it a message to carry on.` };
};

// The far side took the task: its conversation there is on file and the ask is not kept any more.
const adopt = async (engine: Engine, pending: StoredChild, status: LinkTaskStatus): Promise<Live> => {
    const stored = askedOf(pending, status.conversationId);
    await engine.put(stored);
    const child: Live = { stored, last: undefined, report: undefined, following: undefined };
    engine.live.set(stored.id, child);
    return child;
};

// On the parent's roster, then the first status taken and, unless that settled it, followed.
const startFollowing = async (engine: Engine, child: Live, status: LinkTaskStatus, as: LinkedChildBirth["status"]): Promise<void> => {
    openRecord(engine, child.stored, as, false);
    if (!(await take(engine, child, status))) {
        follow(engine, child);
    }
};

// A task filed here whose ask the far side never answered before the daemon stopped: asked again under the same id until
// the far side answers. One it refuses (or a card since removed) was never taken over there, so its record goes.
const reask = async (engine: Engine, pending: StoredChild & { asking: LinkTask }): Promise<void> => {
    let retryMs = RETRY_FIRST_MS;
    while (!engine.state.closed) {
        const reached = await targetFor(engine.deps, pending);
        const asked = "target" in reached ? await engine.wire.ask(reached.target, pending.asking) : undefined;
        if (asked?.ok === true) {
            await startFollowing(engine, await adopt(engine, pending, asked.value), asked.value, asked.value.state === "held" ? "pending" : "running");
            engine.deps.logger.info({ child: pending.id, remote: asked.value.conversationId }, "linked task: handed over after a restart");
            return;
        }
        if ("gone" in reached || (asked !== undefined && asked.status >= 400 && asked.status < 500)) {
            await engine.drop(pending.id);
            engine.deps.logger.warn({ child: pending.id, why: asked?.message ?? unreachedWords(reached) }, "linked task: not taken over there after a restart");
            return;
        }
        retryMs = await nextRetry(engine.backoff, pending.link, { ms: retryMs, first: RETRY_FIRST_MS, max: RETRY_MAX_MS });
    }
};

const resume = async (engine: Engine): Promise<void> => {
    const stored = (await engine.read()).children;
    const sends = engine.deps.contacts;
    for (const entry of stored) {
        const { remote, asking } = entry;
        // A contact's task is not followed: its updates are pushed, so it only goes back on the roster.
        if (entry.via === "contact") {
            void withContact(sends === undefined ? undefined : contactEngineOf(engine, sends), (reach) => resumeContact(reach, entry));
            continue;
        }
        if (remote === undefined) {
            void (asking === undefined ? engine.drop(entry.id) : reask(engine, { ...entry, asking })).catch((error: Error) =>
                engine.deps.logger.warn({ err: error, child: entry.id }, "linked task: not asked again"),
            );
            continue;
        }
        const child: Live = { stored: { ...entry, remote }, last: undefined, report: entry.report, following: undefined };
        engine.live.set(entry.id, child);
        if (entry.settledAt === undefined) {
            openRecord(engine, child.stored, "running", true);
            follow(engine, child);
        }
    }
    const following = stored.filter((entry) => entry.settledAt === undefined).length;
    if (following > 0) {
        engine.deps.logger.info({ following }, "linked tasks: following again after a restart");
    }
};

export const createLinkedChildren = (deps: LinkedChildrenDeps): LinkedChildren => {
    const backoff = createLinkBackoff();
    const engine: Engine = { deps, wire: answeringWire(deps.wire ?? WIRE, backoff), backoff, live: new Map(), ...childrenFile(deps.historyPath), state: { closed: false } };
    // The parent's own task, or nothing: a task is reached only from the conversation that handed it over.
    const mine = (parent: ChildParent, childId: string): Live | undefined => {
        const child = engine.live.get(childId);
        return child?.stored.parent === parent.conversationId ? child : undefined;
    };
    const notMine: ChildActionResult = { ok: false, message: "No such task of this conversation. `list` shows yours." };
    // A contact's task through the contact engine, a link's or a person route's through the follower's.
    const contacts = (): ContactEngine | undefined => (deps.contacts === undefined ? undefined : contactEngineOf(engine, deps.contacts));
    const byWire = async (child: Live, contact: (reach: ContactEngine) => Promise<ChildActionResult>, link: () => Promise<ChildActionResult>): Promise<ChildActionResult> => {
        const reach = contacts();
        return child.stored.via !== "contact" ? link() : reach === undefined ? { ok: false, message: "This sandbox cannot reach its contacts now." } : contact(reach);
    };
    return {
        owns: (childId) => childId.startsWith(LINKED_PREFIX) && engine.live.has(childId),
        delegate: (parent, ask) => delegate(engine, parent, ask),
        links: (conversationId) => listLinkCards({ ...deps, wire: engine.wire }, conversationId),
        about: async (conversationId, link) => (await listLinkCards({ ...deps, wire: engine.wire }, conversationId, link))[0],
        send: async (parent, childId, message) => {
            const child = mine(parent, childId);
            return child === undefined ? notMine : byWire(child, (reach) => sendToContact(reach, child, message), () => sendTo(engine, child, message));
        },
        answer: async (parent, childId, answers) => {
            const child = mine(parent, childId);
            return child === undefined ? notMine : byWire(child, (reach) => answerContact(reach, child, answers), () => answerTo(engine, child, answers));
        },
        cancel: async (parent, childId) => {
            const child = mine(parent, childId);
            return child === undefined ? notMine : byWire(child, (reach) => cancelContact(reach, child), () => cancelOf(engine, child));
        },
        report: (childId) => {
            const report = engine.live.get(childId)?.report;
            return report === "" ? undefined : report;
        },
        pendingQuestion: (childId) => {
            const question = engine.live.get(childId)?.last?.question;
            return question === undefined ? undefined : { kind: "question", requestId: question.requestId, questions: question.questions };
        },
        landing: (childId) => {
            const child = engine.live.get(childId);
            return child === undefined ? undefined : linkedLandingWords(child.stored.sandbox);
        },
        heard: async (contactId, requestId, status) => void (await withContact(contacts(), (reach) => heardUpdate(reach, contactId, requestId, status))),
        refused: async (contactId, payload, reason) => void (await withContact(contacts(), (reach) => heardRefusal(reach, contactId, payload, reason))),
        files: async (contactId, requestId, sent) => void (await withContact(contacts(), (reach) => heardFiles(reach, contactId, requestId, sent))),
        moveToContact: async (card, upgrade) => moveCardToContact(contacts(), engine.read, card, upgrade, (child) => follow(engine, child)),
        resume: () => resume(engine),
        close: () => {
            engine.state.closed = true;
            for (const child of engine.live.values()) {
                child.following?.abort();
            }
        },
    };
};
