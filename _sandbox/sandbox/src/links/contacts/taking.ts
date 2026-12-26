import { scopeRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { LINK_CONVERSATION_PREFIX, newConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { LinkTask, LinkTaskStatus } from "@intentic/sandbox-contract/schemas/links";
import { S2S_MAX_HOPS, type S2sPayloadOf } from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import {
    answerTask,
    askTask,
    decideTask,
    type LinkRefusal,
    type LinkTaskDeps,
    messageTask,
    NO_ORIGIN,
    PERSON_TERMS,
    statusAfter,
    statusOf,
    stopTask,
    waitsForOf,
} from "../link-tasks.js";
import { opt } from "../../opt.js";
import type { ContactRow } from "../../s2s/contacts/contacts-store.js";
import type { S2sHearing } from "../../s2s/heard.js";
import { fromContact, type S2sKindOutcome, type S2sKinds, type S2sReceived } from "../../s2s/messages/kinds.js";
import type { StoredLinkTask, TaskOrigin } from "../task-book.js";

/* THE TAKING SIDE OF A CONTACT'S TASK (2026-11-27): `task.request`, `task.message`,
 * `task.answer` and `task.stop`, each admitted already (the contact, its key, its `task` grant, a person-scoped contact's
 * person above the task floor, the hops, the minute), then run by link-tasks.ts with the contact as their origin:
 * - this sandbox's own contact's on the terms its `task` grant carries: the role, approval and hourly turns;
 * - a person's contact's as that person's own work, within their access here, 20 starts an hour unless they let it direct
 *   this sandbox (`control`), which carries its own.
 * What comes back is not an answer but pushed `task.update` messages (task-push.ts); a refusal is answered in words with
 * a code the sender's outbox does not retry (`task`, or `hops`), so the asking agent hears why at once. */

export interface TakingDeps {
    // The task code's deps, its book the contacts'.
    readonly link: LinkTaskDeps;
    // A person as this sandbox's roster admits them now.
    readonly personOf: (email: string) => Promise<Caller | undefined>;
    readonly hear: S2sHearing;
    // Pushes a task's status unless that very version already went (task-push.ts): one filed waiting for the owner moved
    // nothing a nudge would hear.
    readonly push: (conversationId: string) => Promise<void>;
}

/** A contact as the origin of its tasks here, as its grant and its person stand now; or why it may hand over none. */
export const contactOriginOf = async (personOf: TakingDeps["personOf"], row: ContactRow): Promise<TaskOrigin | LinkRefusal> => {
    const grant = row.grants.task;
    if (grant === undefined || row.state !== "accepted") {
        return NO_ORIGIN;
    }
    const origin = {
        id: row.id,
        label: row.name ?? row.document.name,
        contact: { address: row.address, ...opt("replyTo", row.theirGrants?.message === true ? row.id : undefined) },
    };
    if (row.scope.kind === "sandbox") {
        return { ...origin, terms: grant };
    }
    const { person: email } = row.scope;
    const person = await personOf(email);
    const below = person === undefined ? undefined : scopeRefusal(person, "task");
    if (person === undefined || below !== undefined) {
        return { refused: 409, message: below === undefined ? `${email} is not a member of this sandbox any more.` : `${email} may not do that here: ${below.error}.` };
    }
    // Directing this sandbox is theirs to say, and the turns an hour with it; nothing else of a person's work has terms.
    return { ...origin, terms: grant.control === true ? { ...PERSON_TERMS, turnsPerHour: grant.turnsPerHour, control: true } : PERSON_TERMS, person };
};

// A refusal as the inbox answers it: in words, with a code the sender's outbox ends on rather than retries for a week.
const refusedWith = (refusal: LinkRefusal, hops = false): S2sKindOutcome => ({
    refused: hops ? "hops" : refusal.refused === 400 ? "malformed" : "task",
    error: refusal.message,
});

const isRefusal = <T extends object>(value: T | LinkRefusal): value is LinkRefusal => "refused" in value;

// The asked task, its hops the more of what the payload and the envelope say: a sender cannot understate one.
const askedOf = (received: S2sReceived<"task.request">): LinkTask => {
    const { kind: _kind, ...task } = received.payload;
    return { ...task, hops: Math.max(task.hops, received.header.hops) };
};

const NO_SUCH_TASK: LinkRefusal = { refused: 404, message: "This sandbox holds no task by that id that your sandbox handed it." };

// A request filed: told to automations, and its status pushed unless it already went (one waiting for the owner moved nothing).
const filed = (deps: TakingDeps, row: ContactRow, received: S2sReceived<"task.request">, status: LinkTaskStatus): S2sKindOutcome => ({
    stored: true,
    after: async () => {
        await deps.push(status.conversationId);
        await deps.hear({
            event: "task.request",
            contact: row,
            envelope: received.header.id,
            task: received.payload.task,
            ...opt("title", received.payload.title),
            requestId: received.payload.requestId,
            conversationId: status.conversationId,
            at: received.receivedAt,
        });
    },
});

const request = async (deps: TakingDeps, row: ContactRow, received: S2sReceived<"task.request">): Promise<S2sKindOutcome> => {
    const asked = askedOf(received);
    // A repeat answers the task already taken whatever its hops; a new one past them is refused before anything is filed.
    const pastHops = asked.hops >= S2S_MAX_HOPS && (await deps.link.links.task(row.id, { requestId: asked.requestId })) === undefined;
    const origin = await contactOriginOf(deps.personOf, row);
    const status = isRefusal(origin) ? origin : await askTask(deps.link, origin, asked);
    if (isRefusal(status)) {
        return refusedWith(status, pastHops);
    }
    return filed(deps, row, received, status);
};

// A message about a task the contact opened here, under the request id its payload names; any other is refused as none.
const aboutTask =
    <P extends { readonly task: string }>(act: (deps: TakingDeps, row: ContactRow, task: StoredLinkTask, payload: P) => Promise<S2sKindOutcome>) =>
    async (deps: TakingDeps, row: ContactRow, payload: P): Promise<S2sKindOutcome> => {
        const task = await deps.link.links.task(row.id, { requestId: payload.task });
        return task === undefined ? refusedWith(NO_SUCH_TASK) : act(deps, row, task, payload);
    };

const message = aboutTask<S2sPayloadOf<"task.message">>(async (deps, row, task, payload) => {
    const origin = await contactOriginOf(deps.personOf, row);
    const sent = isRefusal(origin) ? origin : await messageTask(deps.link, origin, task, payload.message);
    return isRefusal(sent) ? refusedWith(sent) : { stored: true };
});

const answer = aboutTask<S2sPayloadOf<"task.answer">>(async (deps, _row, task, payload) => {
    const refused = await answerTask(deps.link, task, payload.answer);
    return refused === undefined ? { stored: true } : refusedWith(refused);
});

const stop = async (deps: TakingDeps, row: ContactRow, { task: requestId }: S2sPayloadOf<"task.stop">): Promise<S2sKindOutcome> => {
    // One for a task never asked for here overtook its request, or its request was taken back: filed as stopped, so that
    // request, should it still come, runs nothing.
    const conversationId = `${LINK_CONVERSATION_PREFIX}${newConversationId()}`;
    const task = await deps.link.links.stopUnasked(row, { requestId, conversationId });
    if (task === undefined) {
        return refusedWith(NO_SUCH_TASK);
    }
    const stopped = await stopTask(deps.link, row, task);
    // One already settled moves nothing: its status goes unless it already went, so the asking side still hears where it stands.
    return stopped.version === task.version ? { stored: true, after: async () => deps.push(task.conversationId) } : { stored: true };
};

const HANDS = "hands this sandbox tasks";

/** Registers the taking side's kinds with the inbox; answers their removal. */
export const registerTakingKinds = (kinds: Pick<S2sKinds, "register">, deps: TakingDeps): (() => void) => {
    const removals = [
        kinds.register("task.request", fromContact(HANDS, (row, received) => request(deps, row, received))),
        kinds.register("task.message", fromContact(HANDS, (row, received) => message(deps, row, received.payload))),
        kinds.register("task.answer", fromContact(HANDS, (row, received) => answer(deps, row, received.payload))),
        kinds.register("task.stop", fromContact(HANDS, (row, received) => stop(deps, row, received.payload))),
    ];
    return () => {
        for (const remove of removals) {
            remove();
        }
    };
};

/** The owner's answer to a contact's task that waited for them (the contact's routes): started, or declined. */
export const decideContactTask = async (deps: Pick<TakingDeps, "link" | "personOf">, row: ContactRow, requestId: string, approve: boolean): Promise<StoredLinkTask | LinkRefusal> => {
    const origin = await contactOriginOf(deps.personOf, row);
    return isRefusal(origin) ? { refused: 404, message: "That contact hands this sandbox no tasks." } : decideTask(deps.link, origin, requestId, approve);
};

const waitsFor = (row: ContactRow): string => waitsForOf(row.scope.kind === "person" ? row.scope.person : undefined);

/**
 * A task's live status for the contact that handed it over (`task.watch`, a person watching it there): held until its version
 * moves past `after`, `waitS` runs out or the caller goes away; undefined for no such task.
 */
export const watchContactTask = async (
    deps: Pick<TakingDeps, "link">,
    row: ContactRow,
    requestId: string,
    wait: { readonly after?: number | undefined; readonly waitS?: number | undefined },
    signal: AbortSignal,
): Promise<LinkTaskStatus | undefined> => {
    const task = await deps.link.links.task(row.id, { requestId });
    return task === undefined
        ? undefined
        : statusAfter(deps.link, { id: row.id, waitsFor: waitsFor(row) }, task.conversationId, { after: wait.after, waitS: wait.waitS ?? 0 }, signal);
};

/** Where a task stands, as the push sends it: a person's contact's cards wait for its person, anything else for the owner. */
export const contactStatusOf = (deps: Pick<TakingDeps, "link">, row: ContactRow, task: StoredLinkTask): LinkTaskStatus => statusOf(deps.link, task, waitsFor(row));
