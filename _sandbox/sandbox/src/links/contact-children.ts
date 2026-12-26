import type { LinkTask, LinkTaskStatus } from "@intentic/sandbox-contract/schemas/links";
import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import type { ChildActionResult, ChildSpawnResult } from "../agent/subagents/children.js";
import { opt } from "../opt.js";
import { contactServerName } from "../s2s/contacts/contact-mounts.js";
import { type ContactRow, namesOf } from "../s2s/contacts/contacts-store.js";
import { taskNamed } from "../s2s/tasks/task-named.js";
import { askedOf, type AskedChild, type Live, RETURNED_KEPT, type StoredChild } from "./linked-children-store.js";
import type { Destination } from "./linked-destinations.js";

/* A TASK HANDED TO A CONTACT (2026-11-27): the asking side of `task.*` messages, on the roster records linked-children.ts
 * keeps:
 * - nothing is polled: the far side pushes `task.update` messages, which move the record (`heard`), and its ending wakes
 *   the parent as a spawned child's does;
 * - every call is a message in the one outbox: a hand-over, a follow-up, an answer or a stop waits for its first attempt
 *   (a few seconds), so a refusal in words comes back to the agent at once, and one the far side does not answer yet is
 *   delivered when it does, for a week. A refusal heard after that settles the task (a request) or is said on its row;
 * - the far side's conversation is unknown until its first update names it. */

// How long a call waits for its message's first attempt before answering that it is queued.
const FIRST_ATTEMPT_MS = 8_000;

// What a message's first attempt came to: taken over there, refused in words, or not answered yet (kept and retried).
export type Delivery = { readonly state: "sent" } | { readonly state: "refused"; readonly reason: string } | { readonly state: "waiting"; readonly reason?: string | undefined };

// The asking side's reach into contacts and the outbox (s2s/tasks/asking.ts), injectable so a suite stands two daemons up.
export interface ContactSends {
    // The accepted contacts a conversation may use: sandbox-scoped ones for a turn acting for a maintainer, a person-scoped
    // one for a turn acting for that one person.
    readonly usable: (conversationId: string) => Promise<readonly ContactRow[]>;
    readonly get: (contactId: string) => Promise<ContactRow | undefined>;
    // The contact's sandbox on the owner's account, where somebody other than it vouched for the id: what a task's row opens.
    readonly sandboxOf: (row: ContactRow) => string | undefined;
    // One `task.*` message into the outbox, its first attempt waited on for at most `waitMs`.
    readonly send: (contact: ContactRow, payload: S2sPayload, options: { readonly hops?: number; readonly waitMs: number }) => Promise<Delivery>;
    // Takes back everything of this task's still waiting to go; whether its request was among it, so the far side has not
    // said it took the task.
    readonly takeBack: (contactId: string, requestId: string) => Promise<boolean>;
    // Whether the outbox still holds this task's request: a restart between filing and sending asks only when it does not.
    readonly requestQueued: (contactId: string, requestId: string) => Promise<boolean>;
}

/** Runs one contact step when this sandbox reaches contacts at all; a failure is logged, never thrown. */
export const withContact = async (engine: ContactEngine | undefined, act: (engine: ContactEngine) => Promise<void>): Promise<void> => {
    await (engine === undefined ? undefined : act(engine).catch((error: Error) => engine.logger.warn({ err: error }, "contact task: a step failed")));
};

const nameOf = (row: ContactRow): string => row.name ?? row.document.name;

// How a contact made without a person signed in to both sandboxes came to be: a request either side sent, or a report's
// introduction.
const BY_MESSAGE: ReadonlySet<ContactRow["origin"]> = new Set(["request", "report-bootstrap"]);

/**
 * Whether this sandbox directs a contact: it says so over there (the task grant's `control`), and a person signed in to
 * both made the contact. The grant alone is only the far side's word, and what it buys, a report taken as the owner's own
 * agent's, is this side's to give: a stranger's sandbox could claim it to have its reports trusted here.
 */
const directs = (row: Pick<ContactRow, "theirGrants" | "origin">): boolean => row.theirGrants?.task?.control === true && !BY_MESSAGE.has(row.origin);

// The contacts a conversation may use that say they give this sandbox tasks.
const givingTasks = async (sends: ContactSends, conversationId: string): Promise<readonly ContactRow[]> =>
    (await sends.usable(conversationId)).filter((row) => row.theirGrants?.task !== undefined);

type Refused = Extract<Destination, { readonly refused: string }>;

/**
 * The contact `to` names among those a conversation may use. Exactly: its id, its key, or its address, one it had before it
 * moved included. By a bare name (its name,
 * or its server's name) only while the name is no one else's: when it also names a contact of another sandbox (another
 * key), the hand-over is refused as ambiguous, so no contact can name itself into another's place. Among one sandbox's
 * contacts, one this sandbox directs goes first; then a hand-over as the person takes their own before the sandbox's.
 * Undefined for none, which falls back to the person's contact in the sandbox they mean.
 */
const contactNamed = async (
    sends: ContactSends,
    conversationId: string,
    to: string,
    prefer: "sandbox" | "person",
): Promise<ContactRow | Refused | undefined> => {
    const wanted = to.trim().toLowerCase();
    const ofKind = (rows: readonly ContactRow[]): ContactRow | undefined => rows.find((row) => row.scope.kind === prefer) ?? rows[0];
    const preferred = (rows: readonly ContactRow[]): ContactRow | undefined => ofKind(rows.filter(directs)) ?? ofKind(rows);
    const giving = await givingTasks(sends, conversationId);
    const exact = giving.filter((row) => row.id === to.trim() || row.address === wanted || namesOf(row, giving).includes(wanted));
    if (exact.length > 0) {
        return preferred(exact);
    }
    const answers = (row: ContactRow): boolean => nameOf(row).toLowerCase() === wanted || contactServerName(row) === wanted;
    const named = giving.filter(answers);
    if (named.length === 0) {
        return undefined;
    }
    const others = (await sends.usable(conversationId)).filter((row) => answers(row) && !named.some((one) => one.document.fingerprint === row.document.fingerprint));
    const keys = new Set(named.map((row) => row.document.fingerprint));
    if (keys.size > 1 || others.length > 0) {
        const candidates = [...new Set([...named, ...others].map((row) => `${nameOf(row)} (${row.address})`))];
        return {
            refused: `"${to}" names more than one sandbox this conversation may hand work to: ${candidates.join(", ")}. Name the contact by its address or id (\`contacts\` lists them).`,
        };
    }
    return preferred(named);
};

// What the contact engine needs of the linked children's own (linked-children.ts), handed in so neither imports the other.
export interface ContactEngine {
    readonly sends: ContactSends;
    readonly live: Map<string, Live>;
    readonly put: (child: StoredChild) => Promise<void>;
    readonly drop: (id: string) => Promise<void>;
    // The roster record opened (again): `pending` until the far side says it runs.
    readonly open: (stored: AskedChild, status: "pending" | "running", again: boolean) => void;
    // One status onto the record; true once it settled.
    readonly take: (child: Live, status: LinkTaskStatus) => Promise<boolean>;
    // `heard`: the parent knows already, so its ending wakes nobody.
    readonly settle: (child: Live, status: "failed" | "killed", report: string, error: string, heard?: true) => Promise<void>;
    readonly note: (childId: string, summary: string) => void;
    // What the far side last said of its work's landing and its subagents, onto the record, live or settled.
    readonly standing: (stored: AskedChild) => void;
    // Words said into the parent's turn as the far side's, apart from a report: files that came after it.
    readonly tell: (child: Live, words: string) => Promise<void>;
    readonly taint: (conversationId: string) => string | undefined;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// The far side's words as the outbox kept them, its code in brackets at the end.
const refusedWords = (row: Pick<ContactRow, "name" | "document">, what: string, reason: string): string => `"${row.name ?? row.document.name}" did not take ${what}: ${reason}`;

const queuedWords = (sandbox: string, delivery: Extract<Delivery, { state: "waiting" }>): string =>
    `"${sandbox}" has not answered yet${delivery.reason === undefined ? "" : ` (${delivery.reason})`}: it is delivered when it does, for up to a week.`;

const TAKEN_BACK = "it was cancelled before it was taken over there.";

// The live record a contact task's id names, while it is a contact's.
const contactChild = (engine: ContactEngine, childId: string, contactId: string): Live | undefined => {
    const child = engine.live.get(childId);
    return child?.stored.via === "contact" && child.stored.contact === contactId ? child : undefined;
};

/**
 * Where a hand-over goes when it is a contact's: one this conversation may use, by its id (`via: "contact"`, its tool
 * server) or by a name it goes by. Undefined when no contact is named, so the person's contact in the sandbox they mean is
 * looked for; a contact asked for by id and not usable goes nowhere.
 */
export const contactDestination = async (
    sends: ContactSends | undefined,
    conversationId: string,
    ask: { readonly to: string; readonly via?: "person" | "contact" | undefined },
): Promise<{ readonly contact: ContactRow } | Refused | undefined> => {
    const row =
        sends === undefined
            ? undefined
            : ask.via === "contact"
              ? (await givingTasks(sends, conversationId)).find((candidate) => candidate.id === ask.to)
              : await contactNamed(sends, conversationId, ask.to, ask.via === "person" ? "person" : "sandbox");
    if (row !== undefined && "refused" in row) {
        return row;
    }
    if (row !== undefined) {
        return { contact: row };
    }
    return ask.via === "contact"
        ? { refused: `No contact "${ask.to}" that gives this sandbox tasks is this conversation's to hand work to: \`contacts\` lists the contacts it may use.` }
        : undefined;
};

// A new hand-over as delegate files it: its roster id, its parent, the ask, and a line naming it.
export interface ContactAsk {
    readonly id: string;
    readonly parent: string;
    readonly asking: LinkTask;
    readonly description?: string | undefined;
}

/** Hands a task to a contact: filed, put on the roster, sent, and answered by its first attempt. */
export const delegateToContact = async (engine: ContactEngine, row: ContactRow, ask: ContactAsk, landingOf: (sandbox: string) => string): Promise<ChildSpawnResult> => {
    const sandbox = nameOf(row);
    const pending = {
        id: ask.id,
        parent: ask.parent,
        link: `contact:${row.id}`,
        sandbox,
        ...opt("sandboxId", engine.sends.sandboxOf(row)),
        via: "contact" as const,
        contact: row.id,
        ...opt("person", row.scope.kind === "person" ? row.scope.person : undefined),
        asking: ask.asking,
        ...opt("directed", directs(row) ? (true as const) : undefined),
        ...opt("description", ask.description),
        startedAt: Date.now(),
    };
    const landing = landingOf(sandbox);
    // Filed and live before anything is sent: the far side's first update may arrive before the first attempt is answered.
    await engine.put(pending);
    const child: Live = { stored: { ...pending, remote: "" }, last: undefined, report: undefined };
    engine.live.set(pending.id, child);
    const delivered = await engine.sends.send(row, { kind: "task.request", ...pending.asking }, { hops: pending.asking.hops, waitMs: FIRST_ATTEMPT_MS });
    if (delivered.state === "refused") {
        engine.live.delete(pending.id);
        await engine.drop(pending.id);
        return { ok: false, message: refusedWords(row, "the task", delivered.reason) };
    }
    // The first update may already have opened the record with the conversation over there.
    if (child.stored.remote === "" && child.last === undefined) {
        engine.open(child.stored, "pending", false);
        engine.note(pending.id, delivered.state === "sent" ? `Sent to "${pending.sandbox}"; waiting for it to say it took the task.` : queuedWords(pending.sandbox, delivered));
    }
    engine.logger.info({ child: pending.id, parent: pending.parent, contact: row.id, delivered: delivered.state }, "contact task: handed over");
    const approve = row.theirGrants?.task?.approve === true;
    const where =
        delivered.state === "waiting"
            ? `Queued for "${pending.sandbox}": ${queuedWords(pending.sandbox, delivered)} It runs there then`
            : `Handed to "${pending.sandbox}", a contact, which ${approve ? "holds it for its owner to allow, then runs it" : "runs it"} in a conversation of its own${row.scope.kind === "person" ? ` for ${row.scope.person}, who reads it there` : ""}`;
    return { ok: true, id: pending.id, note: `${where}. ${landing} Supervise it with wait(target: "${pending.id}").` };
};

// A refused send said as the agent's answer, a queued one as a note.
const answered = (row: ContactRow, delivered: Delivery, what: string, sent: string): ChildActionResult => {
    if (delivered.state === "refused") {
        return { ok: false, message: refusedWords(row, what, delivered.reason) };
    }
    return { ok: true, note: delivered.state === "sent" ? sent : `Queued: ${queuedWords(nameOf(row), delivered)}` };
};

const reached = async (engine: ContactEngine, child: Live): Promise<ContactRow | ChildActionResult> => {
    const row = child.stored.contact === undefined ? undefined : await engine.sends.get(child.stored.contact);
    return row?.state === "accepted" ? row : { ok: false, message: `"${child.stored.sandbox}" is no longer an accepted contact here, so the task cannot be reached.` };
};

/** Follow-up words for a contact's task: a `task.message`; a settled task reopens and takes its updates again. */
export const sendToContact = async (engine: ContactEngine, child: Live, message: string): Promise<ChildActionResult> => {
    if (child.stored.cancelled === true) {
        return { ok: false, message: `It was cancelled before "${child.stored.sandbox}" took it, so there is nothing there to follow up: hand it over again.` };
    }
    const row = await reached(engine, child);
    if ("ok" in row) {
        return row;
    }
    const delivered = await engine.sends.send(row, { kind: "task.message", task: child.stored.id, message: { message, ...opt("tainted", engine.taint(child.stored.parent)) } }, { waitMs: FIRST_ATTEMPT_MS });
    if (delivered.state !== "refused" && child.stored.settledAt !== undefined) {
        await reopen(engine, child);
    }
    return answered(row, delivered, "the message", "Sent: it is said into its running turn over there, or opens the next one. Supervise it with wait.");
};

/** Picks for the question a contact's task is parked on: a `task.answer`. */
export const answerContact = async (engine: ContactEngine, child: Live, answers: Record<string, string[]>): Promise<ChildActionResult> => {
    const question = child.last?.question;
    if (question === undefined) {
        const parked = child.last?.state === "blocked";
        return { ok: false, message: parked ? `It waits on a card only the people of "${child.stored.sandbox}" may answer, not on a question for you.` : "It is not waiting on a question." };
    }
    const row = await reached(engine, child);
    if ("ok" in row) {
        return row;
    }
    const delivered = await engine.sends.send(row, { kind: "task.answer", task: child.stored.id, answer: { requestId: question.requestId, answers } }, { waitMs: FIRST_ATTEMPT_MS });
    return answered(row, delivered, "the answer", "Answered: it carries on over there with your picks.");
};

/**
 * Stops a contact's task. One whose request is still waiting here is taken back and ends at once; the stop goes after it
 * all the same, since a request tried before may have been taken with its answer lost, and the far side holds a stop for a
 * task it never saw against that request coming later (contacts/taking.ts). Any other is a `task.stop`, its ending pushed
 * back as any other. Before 2026-12-26 both waited in the outbox together: a task cancelled while that sandbox could not be
 * reached ran three days later beside the copy handed over by hand (desk-47k7).
 */
export const cancelContact = async (engine: ContactEngine, child: Live): Promise<ChildActionResult> => {
    const takenBack = child.stored.contact !== undefined && (await engine.sends.takeBack(child.stored.contact, child.stored.id));
    const row = await reached(engine, child);
    if (takenBack) {
        child.stored = { ...child.stored, cancelled: true };
        await engine.settle(child, "killed", "", TAKEN_BACK, true);
        await ("ok" in row ? undefined : engine.sends.send(row, { kind: "task.stop", task: child.stored.id }, { waitMs: 0 }));
        return { ok: true, note: `Taken back: "${child.stored.sandbox}" had not taken it yet, so nothing of it runs there.` };
    }
    if ("ok" in row) {
        return row;
    }
    const delivered = await engine.sends.send(row, { kind: "task.stop", task: child.stored.id }, { waitMs: FIRST_ATTEMPT_MS });
    return answered(row, delivered, "the stop", `Stop sent: it ends over there and its record here settles when "${child.stored.sandbox}" says so. What it already changed stays there.`);
};

// What the far side says of its work's landing and its subagents, filed and shown on the record.
const stand = async (engine: ContactEngine, child: Live, { landing, workers }: LinkTaskStatus): Promise<void> => {
    const { landing: _landing, workers: _workers, ...rest } = child.stored;
    child.stored = { ...rest, ...opt("landing", landing), ...opt("workers", workers) };
    await engine.put(child.stored);
    engine.standing(child.stored);
};

const ENDED_ITSELF: ReadonlySet<LinkTaskStatus["state"]> = new Set(["finished", "failed"]);

// A settled task's record made live again, as a follow-up makes it: its ending and report forgotten, its row running.
const reopen = async (engine: ContactEngine, child: Live): Promise<void> => {
    const { settledAt: _settled, report: _report, cancelled: _cancelled, ...unsettled } = child.stored;
    child.stored = unsettled;
    child.report = undefined;
    await engine.put(child.stored);
    engine.open(child.stored, "running", true);
};

/**
 * A status a contact pushed, onto the record. A version it already took moves nothing.
 * A settled task takes only a newer one, and is live again: the far side ran it once more by itself (its turn re-run
 * after a spent allowance, a person there typing in it), and its next ending is the report that counts. (A live task's
 * version may step back by its parking bit, links/link-tasks.ts statusOf, so only a settled one is held to newer.) Until
 * 2026-12-20 a settled task took nothing more, so a task failed on a usage limit and finished by its re-run three hours
 * later stayed failed here and its report never reached the parent (honey-g3q5 and shinobi-society's link-hazel-erv3).
 * The first update names the conversation over there. A task cancelled before it was taken stays ended whatever it was
 * doing over there until the stop reached it; only work that ended on its own first is told.
 */
export const heardUpdate = async (engine: ContactEngine, contactId: string, requestId: string, status: LinkTaskStatus): Promise<void> => {
    const child = contactChild(engine, requestId, contactId);
    if (child?.stored.cancelled === true && !ENDED_ITSELF.has(status.state)) {
        return;
    }
    const settled = child?.stored.settledAt !== undefined;
    if (child === undefined || (settled && status.version < (child.stored.version ?? -1))) {
        return;
    }
    // Its state stands: only where its work landed, or its subagents, moved. Never a reason to wake anyone.
    if (child.stored.version === status.version) {
        await stand(engine, child, status);
        return;
    }
    if (settled) {
        await reopen(engine, child);
        engine.note(child.stored.id, `"${child.stored.sandbox}" runs it again; its report reaches you when that ends.`);
    }
    const first = child.stored.remote === "";
    const { tainted: _earlier, ...asked } = askedOf(child.stored, status.conversationId);
    child.stored = { ...asked, version: status.version, ...opt("tainted", status.tainted) };
    if (first) {
        engine.open(child.stored, status.state === "held" ? "pending" : "running", true);
    }
    await stand(engine, child, status);
    await engine.take(child, status);
};

// One message a task sent back bound to it: its id here, and its files' names.
export type ReturnedMessage = NonNullable<StoredChild["returned"]>[number];

const filesLine = (sent: ReturnedMessage): string => `- message ${sent.message}: ${sent.files.length === 0 ? "words only" : sent.files.join(", ")}`;

/**
 * What a report adds for the messages its task sent back bound to it: each one, its files, and how to take them.
 * Undefined when it sent none.
 */
export const returnedWords = (sandbox: string, returned: readonly ReturnedMessage[] | undefined): string | undefined =>
    returned === undefined || returned.length === 0
        ? undefined
        : [
              `"${sandbox}" sent these back with this task; they wait in Messages (\`messages show\`), and \`messages take <message> <folder>\` copies one message's files into your checkout:`,
              ...returned.map(filesLine),
          ].join("\n");

/**
 * A message a contact's task sent back bound to it (`task` on the message, 2026-12-20): filed on its record, said on its
 * row, and named in its report. One that comes after the report is told to the parent on its own. A message naming no
 * task of this contact's is only in its thread.
 */
export const heardFiles = async (engine: ContactEngine, contactId: string, requestId: string, sent: ReturnedMessage): Promise<void> => {
    const child = contactChild(engine, requestId, contactId);
    if (child === undefined || child.stored.returned?.some((held) => held.message === sent.message) === true) {
        return;
    }
    child.stored = { ...child.stored, returned: [...(child.stored.returned ?? []), sent].slice(-RETURNED_KEPT) };
    const words = returnedWords(child.stored.sandbox, [sent]) ?? "";
    if (child.stored.settledAt === undefined) {
        await engine.put(child.stored);
        engine.note(child.stored.id, `"${child.stored.sandbox}" sent back ${sent.files.length === 0 ? "a message" : `${String(sent.files.length)} file(s)`}: \`messages take ${sent.message} <folder>\`.`);
        return;
    }
    child.report = [child.report ?? "", words].filter((part) => part !== "").join("\n\n");
    child.stored = { ...child.stored, report: child.report };
    await engine.put(child.stored);
    await engine.tell(child, `After its report, ${words}`);
};

/** A message to a contact let go undelivered after its first attempt: a request ends its task, anything else is said on its row. */
export const heardRefusal = async (engine: ContactEngine, contactId: string, payload: S2sPayload, reason: string): Promise<void> => {
    const requestId = taskNamed(payload);
    const child = requestId === undefined ? undefined : contactChild(engine, requestId, contactId);
    if (child === undefined || child.stored.settledAt !== undefined) {
        return;
    }
    if (payload.kind === "task.request") {
        await engine.settle(child, "failed", "", `"${child.stored.sandbox}" did not take the task: ${reason}`);
        return;
    }
    engine.note(child.stored.id, `"${child.stored.sandbox}" did not take your ${payload.kind.slice("task.".length)}: ${reason}.`);
};

/** At boot: a contact's task back on the roster; one filed but never sent (the daemon stopped between) is sent now. */
export const resumeContact = async (engine: ContactEngine, entry: StoredChild): Promise<void> => {
    const child: Live = { stored: { ...entry, remote: entry.remote ?? "" }, last: undefined, report: entry.report };
    engine.live.set(entry.id, child);
    if (entry.settledAt !== undefined) {
        return;
    }
    engine.open(child.stored, entry.remote === undefined ? "pending" : "running", true);
    const { asking, contact } = entry;
    if (entry.remote !== undefined || asking === undefined || contact === undefined || (await engine.sends.requestQueued(contact, entry.id))) {
        return;
    }
    const row = await engine.sends.get(contact);
    if (row?.state !== "accepted") {
        await engine.settle(child, "failed", "", `"${entry.sandbox}" is no longer an accepted contact here, so the task was never handed over.`);
        return;
    }
    // Under the same request id: a far side that took it before the stop answers with the task it already has.
    const delivered = await engine.sends.send(row, { kind: "task.request", ...asking }, { hops: asking.hops, waitMs: 0 });
    if (delivered.state === "refused") {
        await engine.settle(child, "failed", "", refusedWords(row, "the task", delivered.reason));
    }
};
