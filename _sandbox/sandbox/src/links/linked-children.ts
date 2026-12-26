import { randomUUID } from "node:crypto";
import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import { childReportPrompt } from "@intentic/sandbox-contract/events/agent-words";
import { linkedQuestionWords } from "@intentic/sandbox-contract/events/child-news";
import { LINK_MAX_HOPS, type LinkLanding, type LinkTask, type LinkTaskStatus } from "@intentic/sandbox-contract/schemas/links";
import { LINK_CONVERSATION_PREFIX, LINKED_PREFIX, newConversationId, ROUTE_CONVERSATION_PREFIX } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { familyRootOf } from "../auth/principal.js";
import type { ChildActionResult, ChildParent, ChildSpawnResult, PendingChildCard } from "../agent/subagents/children.js";
import { noteQueuedReport } from "../agent/subagents/waiting/queued-reports.js";
import {
    blockedMoveReporter,
    type LinkedChildBirth,
    noteLinkedStanding,
    noteSpawnedChild,
    openLinkedChild,
    settleSpawnedChild,
    subagentEndingReported,
    subagentEndingReporter,
} from "../agent/subagents/subagents.js";
import { deliverWake, type WakeDoors } from "../seams/wake-delivery.js";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";
import { conversationTaintWords as taintOf, markConversationTaint } from "../guard/turn-taint.js";
import { opt } from "../opt.js";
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
    resumeContact,
    type ReturnedMessage,
    returnedWords,
    sendToContact,
    withContact,
} from "./contact-children.js";
import { destinationAsPerson } from "./linked-destinations.js";
import type { ReachAsPerson } from "./person-routes.js";

// THE ASKING SIDE OF A HANDED-OVER TASK: a task this sandbox's agent handed to another sandbox (`delegate`), kept on
// the parent's roster as a `linked` subagent so `wait`, `send`, `answer` and `cancel` reach it the way they reach a child
// spawned here. What differs is where it lives: its conversation, its worktree, its credentials and its landing are the
// other sandbox's, under the grant its owner gave this one, and nothing of it ever comes back into this checkout.
//
// The far side pushes each task's status (contact-children.ts), which moves the roster record as the task moves, and its
// ending reaches the parent as a spawned child's does: a parked wait takes it, or it wakes the parent. The far side's
// words are another sandbox's agent's, so they reach the parent as outside content, unless that sandbox lets this one
// direct it (StoredChild `directed`): then they are the owner's own agent's, and pass on only what its turn had taken in.

// Characters of a report a wake says inline; the rest stays over there, and a wait hands it whole.
const REPORT_CHARS = 4_000;

export interface DelegateAsk {
    // A contact's name: the agent's for the other sandbox; with `via: "person"`, a sandbox's name or id that the person this
    // conversation acts for is in (linked-destinations.ts); with `via: "contact"`, a contact's id (its tool server,
    // s2s/contacts/contact-mounts.ts). Any name is first looked for among the contacts the conversation may use.
    readonly to: string;
    readonly via?: "person" | "contact" | undefined;
    readonly task: string;
    readonly description?: string | undefined;
}

export interface LinkedChildrenDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send">;
    // A conversation's registry facts: who started it, its title.
    readonly entryOf: (conversationId: string) => { readonly startedBy?: string | undefined; readonly title?: string | undefined } | undefined;
    // What a conversation runs as now, which a wake into it continues.
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    // How many hand-overs the task a conversation here was opened by had crossed; undefined for one no sandbox handed here.
    readonly inboundHops: (conversationId: string) => Promise<number | undefined>;
    readonly doors: WakeDoors;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly historyPath: string;
    // Handing work on as the person a conversation acts for (person-routes.ts); absent, only contacts take tasks.
    readonly reachAsPerson?: ReachAsPerson;
    // Handing work to a contact as `task.*` messages (contact-children.ts, s2s/tasks/asking.ts); absent, none.
    readonly contacts?: ContactSends;
}

export interface LinkedChildren {
    readonly owns: (childId: string) => boolean;
    readonly delegate: (parent: ChildParent, ask: DelegateAsk) => Promise<ChildSpawnResult>;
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
    // Puts every task still out back on the roster at boot.
    readonly resume: () => Promise<void>;
}

// Everything the engine's parts share: its deps, every task it knows, and its file.
interface Engine extends ChildrenFile {
    readonly deps: LinkedChildrenDeps;
    readonly live: Map<string, Live>;
}

/** Where a linked task's work goes, in its parent's words, and where it stands once that sandbox has said. */
const linkedLandingWords = (sandbox: string, landing?: LinkLanding): string => {
    const stays = `Its work stays in the sandbox "${sandbox}": it ran in that sandbox's own copy of its repos and lands there, under that sandbox's own rules, never into your checkout.`;
    switch (landing) {
        case undefined:
            return stays;
        case "landed":
            return `${stays} It has landed there.`;
        case "waiting":
            return `${stays} It has not landed there yet: do not say it is in until it has.`;
        case "conflict":
            return `${stays} It has not landed there: it clashes with other work, and a follow-up can have it resolved.`;
    }
};

const reportCut = (report: string, childId: string): string =>
    report.length <= REPORT_CHARS ? report : `${report.slice(0, REPORT_CHARS)}… (cut here: wait(target: "${childId}") returns its whole report)`;

// The source a linked task's words are marked with, wherever they reach this sandbox: that sandbox, and what its own turn
// had taken in. A sandbox this one directs is marked only for the second, as a child spawned here is.
const outsideFrom = (stored: Pick<StoredChild, "sandbox" | "via" | "directed" | "tainted">): string | undefined => {
    const from = `the report of a task ${stored.via === "contact" ? "the contact" : "the sandbox"} "${stored.sandbox}" ran`;
    if (stored.directed !== true) {
        return from;
    }
    return stored.tainted === undefined ? undefined : `${from}, whose own turn had taken in ${stored.tainted}`;
};

const birthOf = (stored: AskedChild, status: LinkedChildBirth["status"], again: boolean): LinkedChildBirth => ({
    id: stored.id,
    ...opt("description", stored.description),
    linked: {
        link: stored.link,
        sandbox: stored.sandbox,
        ...opt("sandboxId", stored.sandboxId),
        conversationId: stored.remote,
        ...opt("contact", stored.contact),
        ...opt("landing", stored.landing),
        ...opt("workers", stored.workers),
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
        ...opt("outside", outsideFrom(stored)),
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
// `heard`: the parent ended it itself, so its ending is filed as handed over and wakes nobody.
const settle = async (engine: Engine, child: Live, status: "completed" | "failed" | "killed", closing: string, error?: string, heard?: true): Promise<void> => {
    const { stored } = child;
    const { conversations, logger } = engine.deps;
    // A contact's task names the files it sent back bound to it (contact-children.ts heardFiles) under its own words.
    const report = [closing, returnedWords(stored.sandbox, stored.returned) ?? ""].filter((part) => part !== "").join("\n\n");
    child.report = report;
    // The far side's words reach the parent's live turn whichever door hands them over.
    const outside = outsideFrom(stored);
    if (outside !== undefined) {
        markConversationTaint(stored.parent, outside);
    }
    if (stored.settledAt === undefined) {
        stored.settledAt = Date.now();
        stored.report = report === "" ? undefined : report;
        await engine.put(stored).catch((failure: Error) => logger.warn({ err: failure, child: stored.id }, "linked task: its ending was not filed"));
    }
    if (heard === true) {
        subagentEndingReporter(conversations, stored.id)();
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
        landing: linkedLandingWords(stored.sandbox, stored.landing),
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

// One status onto the roster record; true once the task has settled.
const take = async (engine: Engine, child: Live, status: LinkTaskStatus): Promise<boolean> => {
    const before = child.last;
    child.last = status;
    const { conversations } = engine.deps;
    const report = status.report ?? "";
    switch (status.state) {
        case "held":
            noteSpawnedChild(conversations, child.stored.id, { status: "pending", summary: `Waiting for the owner of "${child.stored.sandbox}" to allow it there.`, waits: { on: "owner", sandbox: child.stored.sandbox } });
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

// How many hand-overs the parent's own work already crossed: the root of its family, opened by another sandbox or not.
const hopsOf = async (deps: LinkedChildrenDeps, conversationId: string): Promise<number> => {
    const at = familyRootOf((id) => deps.entryOf(id)?.startedBy, conversationId);
    // A family another sandbox opened here, for itself or for a person, counts as one more hop (2026-11-24).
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
    settle: (child, status, report, error, heard) => settle(engine, child, status, report, error, heard),
    standing: (stored) => noteLinkedStanding(engine.deps.conversations, stored.id, birthOf(stored, "running", true).linked),
    note: (childId, summary) => noteSpawnedChild(engine.deps.conversations, childId, { summary }),
    tell: async (child, words) => void (await sayToParent(engine, child.stored, words, `linked-files-${randomUUID()}`)),
    taint: taintOf,
    logger: engine.deps.logger,
});

const delegate = async (engine: Engine, parent: ChildParent, ask: DelegateAsk): Promise<ChildSpawnResult> => {
    const sends = engine.deps.contacts;
    // A contact this conversation may use goes first (contact-children.ts); then the asking person's own contact in the
    // sandbox they mean.
    const where = (await contactDestination(sends, parent.conversationId, ask)) ?? (await destinationAsPerson(engine.deps, parent.conversationId, ask));
    if ("refused" in where) {
        return { ok: false, message: where.refused, ...opt("open", where.open) };
    }
    const hops = await hopsOf(engine.deps, parent.conversationId);
    if (hops >= LINK_MAX_HOPS) {
        return {
            ok: false,
            message: `This work already came here over ${hops} ${hops === 1 ? "hand-over" : "hand-overs"}, and a task is never handed on past ${LINK_MAX_HOPS}.`,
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
    return sends === undefined
        ? { ok: false, message: "This sandbox cannot hand work to a contact." }
        : delegateToContact(contactEngineOf(engine, sends), where.contact, { id, parent: parent.conversationId, asking, description }, linkedLandingWords);
};

// A task handed over before contacts, still unsettled: nothing brings its status here any more, so it ends as failed and
// its parent hears why, once.
const settleUnreachable = async (engine: Engine, entry: StoredChild): Promise<void> => {
    const child: Live = { stored: askedOf(entry, entry.remote ?? ""), last: undefined, report: undefined };
    engine.live.set(entry.id, child);
    openRecord(engine, child.stored, "running", true);
    await settle(
        engine,
        child,
        "failed",
        "",
        `it was handed to "${entry.sandbox}" the way sandboxes from before contacts take tasks, which this sandbox does no more: what it did stays there, and a contact with "${entry.sandbox}" can take it on`,
    );
};

// A settled one keeps its report for a wait after the restart; the rest go back on the roster, where their updates are
// pushed to, and one filed but never sent is sent now.
const resume = async (engine: Engine): Promise<void> => {
    const sends = engine.deps.contacts;
    for (const entry of (await engine.read()).children) {
        if (entry.via === "contact") {
            void withContact(sends === undefined ? undefined : contactEngineOf(engine, sends), (reach) => resumeContact(reach, entry));
        } else if (entry.settledAt === undefined) {
            await settleUnreachable(engine, entry);
        } else {
            engine.live.set(entry.id, { stored: { ...entry, remote: entry.remote ?? "" }, last: undefined, report: entry.report });
        }
    }
};

export const createLinkedChildren = (deps: LinkedChildrenDeps): LinkedChildren => {
    const engine: Engine = { deps, live: new Map(), ...childrenFile(deps.historyPath) };
    // The parent's own task, or nothing: a task is reached only from the conversation that handed it over.
    const mine = (parent: ChildParent, childId: string): Live | undefined => {
        const child = engine.live.get(childId);
        return child?.stored.parent === parent.conversationId ? child : undefined;
    };
    const contacts = (): ContactEngine | undefined => (deps.contacts === undefined ? undefined : contactEngineOf(engine, deps.contacts));
    const act = async (parent: ChildParent, childId: string, move: (reach: ContactEngine, child: Live) => Promise<ChildActionResult>): Promise<ChildActionResult> => {
        const child = mine(parent, childId);
        const reach = contacts();
        if (child === undefined) {
            return { ok: false, message: "No such task of this conversation. `list` shows yours." };
        }
        return reach === undefined ? { ok: false, message: "This sandbox cannot reach its contacts now." } : move(reach, child);
    };
    return {
        owns: (childId) => childId.startsWith(LINKED_PREFIX) && engine.live.has(childId),
        delegate: (parent, ask) => delegate(engine, parent, ask),
        send: (parent, childId, message) => act(parent, childId, (reach, child) => sendToContact(reach, child, message)),
        answer: (parent, childId, answers) => act(parent, childId, (reach, child) => answerContact(reach, child, answers)),
        cancel: (parent, childId) => act(parent, childId, cancelContact),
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
            return child === undefined ? undefined : linkedLandingWords(child.stored.sandbox, child.stored.landing);
        },
        heard: async (contactId, requestId, status) => void (await withContact(contacts(), (reach) => heardUpdate(reach, contactId, requestId, status))),
        refused: async (contactId, payload, reason) => void (await withContact(contacts(), (reach) => heardRefusal(reach, contactId, payload, reason))),
        files: async (contactId, requestId, sent) => void (await withContact(contacts(), (reach) => heardFiles(reach, contactId, requestId, sent))),
        resume: () => resume(engine),
    };
};
