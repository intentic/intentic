import type { AgentReaction } from "@intentic/sandbox-contract/schemas/agents";
import type { ComposerDraft, DraftWrite, DraftWritten } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { ForkOfSchema, FreshOfSchema, QueuedServingSchema } from "@intentic/sandbox-contract/schemas/agent";
import { join } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import { opt } from "../../opt.js";
import { publishRuntimeChangeTo } from "../../seams/runtime-feed.js";
import { turnBegun } from "../actor/conversation-holdings.js";
import type { AgentsRegistry } from "../registry/agents-registry.js";
import { dropMarksIn, markedBy, markIn, marksIn, reactionsOf, type StoredMark, StoredMarkSchema } from "./draft-marks.js";
import { actorOf, type Principal } from "../../auth/principal.js";
import type { Caller } from "../../auth/auth.js";
import type { OrpcContext } from "../../app-env.js";

/* EVERY MEMBER'S UNSENT WORDS, at <historyRoot>/composer-drafts.json, one per person and conversation: the one record a
   composer's words live in (schemas/composer-drafts.ts says why it is not the browser's). A browser holds an optimistic
   copy and writes it here naming the revision it edited from, so a window or device holding older words never writes
   over newer ones unseen. Sending clears the draft in the same step that takes the message (agent.routes.ts `run`), and
   only the revision that was sent, so the words go exactly once and anything typed after survives. Outside /work, where
   no agent reads, and never on a card: nothing here leaves for a model until the person sends it. */

const StoredDraftSchema = z.object({
    text: z.string(),
    attachments: z.array(z.string()).optional(),
    serves: QueuedServingSchema.optional(),
    forkOf: ForkOfSchema.optional(),
    freshOf: FreshOfSchema.optional(),
    since: z.number(),
    revision: z.number().int().positive(),
});
type StoredDraft = z.infer<typeof StoredDraftSchema>;

const ComposerDraftsFileSchema = z.object({
    // The last revision handed out, across everyone's drafts: a revision is never reused, so a stale one never matches.
    revision: z.number().int().nonnegative(),
    // By person (who wrote them, as authorization verified them), then by conversation.
    people: z.record(z.string(), z.record(z.string(), StoredDraftSchema)),
    // Each person's marks on conversations no turn has started yet, by person then conversation (draft-marks.ts): beside
    // the words, never in them, so no write or clear of the words moves them. Absent while nobody holds any.
    marks: z.record(z.string(), z.record(z.string(), z.array(StoredMarkSchema))).optional(),
});
export type DraftsFile = z.infer<typeof ComposerDraftsFileSchema>;

// Each member's unsent composer words, per conversation: what they were writing when the workspace was packed, so it
// opens with the same composers. Carried like the conversations.
export const composerDraftsDocument = defineDocument({
    root: "history",
    path: "composer-drafts.json",
    portability: "carry",
    schema: ComposerDraftsFileSchema,
});

/** What a write or a clear did: its answer, and whether the drafts moved at all. */
export interface DraftChange {
    readonly answer: DraftWritten;
    readonly changed: boolean;
}

/** One step over the file: the file it leaves (the same object when nothing moved) and what it did. */
export interface DraftStep {
    readonly file: DraftsFile;
    readonly change: DraftChange;
}

const asDraft = (conversationId: string, stored: StoredDraft): ComposerDraft => ({ conversationId, ...stored });

const answerOf = (conversationId: string, stored: StoredDraft | undefined, conflict: boolean): DraftWritten => {
    let answer: DraftWritten = {};
    if (stored !== undefined) {
        answer = { draft: asDraft(conversationId, stored) };
    }
    return conflict ? { ...answer, conflict: true } : answer;
};

const withPerson = (file: DraftsFile, person: string, drafts: Readonly<Record<string, StoredDraft>>): DraftsFile => {
    const { [person]: _replaced, ...others } = file.people;
    return { ...file, people: Object.keys(drafts).length === 0 ? others : { ...others, [person]: { ...drafts } } };
};

const without = (drafts: Readonly<Record<string, StoredDraft>>, conversationId: string): Record<string, StoredDraft> => {
    const { [conversationId]: _gone, ...kept } = drafts;
    return kept;
};

/** Removes a person's draft, only while it is `revision` when one is named. Pure; the file is unchanged on a conflict or a miss. */
export const clearIn = (file: DraftsFile, person: string, conversationId: string, revision: number | undefined): DraftStep => {
    const mine = file.people[person] ?? {};
    const current = mine[conversationId];
    if (current === undefined) {
        return { file, change: { answer: {}, changed: false } };
    }
    if (revision !== undefined && current.revision !== revision) {
        return { file, change: { answer: answerOf(conversationId, current, true), changed: false } };
    }
    return { file: withPerson(file, person, without(mine, conversationId)), change: { answer: {}, changed: true } };
};

// Nothing left to send: no words beyond whitespace and no file.
const holdsNothing = (write: Pick<DraftWrite, "text" | "attachments">): boolean => write.text.trim() === "" && (write.attachments?.length ?? 0) === 0;

/**
 * Writes a person's draft, unless it moved past `base` since that writer read it: then nothing is written and the newer
 * draft comes back as a conflict. A draft gone since `base` (sent, or cleared elsewhere) is a conflict too, answered with
 * none, so words that were already sent never come back as a draft. Empty words clear it. Pure.
 */
export const writeIn = (file: DraftsFile, person: string, write: DraftWrite, now: number): DraftStep => {
    const mine = file.people[person] ?? {};
    const current = mine[write.id];
    if (write.base !== undefined && current?.revision !== write.base) {
        return { file, change: { answer: answerOf(write.id, current, true), changed: false } };
    }
    if (holdsNothing(write)) {
        return clearIn(file, person, write.id, write.base);
    }
    const revision = file.revision + 1;
    const stored: StoredDraft = {
        text: write.text,
        ...opt("attachments", write.attachments === undefined || write.attachments.length === 0 ? undefined : [...write.attachments]),
        ...opt("serves", write.serves),
        ...opt("forkOf", write.forkOf),
        ...opt("freshOf", write.freshOf),
        since: current?.since ?? write.since ?? now,
        revision,
    };
    return { file: withPerson({ ...file, revision }, person, { ...mine, [write.id]: stored }), change: { answer: answerOf(write.id, stored, false), changed: true } };
};

/** One person's drafts, newest first. */
export const draftsOf = (file: DraftsFile, person: string): readonly ComposerDraft[] =>
    Object.entries(file.people[person] ?? {})
        .map(([conversationId, stored]) => asDraft(conversationId, stored))
        .toSorted((a, b) => b.revision - a.revision);

/** Since when anybody has held a draft for the conversation: the earliest of everyone's, undefined when nobody does. */
export const heldSinceIn = (file: DraftsFile, conversationId: string): number | undefined => {
    const since = Object.values(file.people).flatMap((drafts) => {
        const draft = drafts[conversationId];
        return draft === undefined ? [] : [draft.since];
    });
    return since.length === 0 ? undefined : Math.min(...since);
};

// Whose drafts a request reads and writes: the member authorization verified, or the program a control token names. A
// daemon with nobody signed in (auth off on a developer's machine) has one person, and its drafts are that person's.
const NOBODY_SIGNED_IN = "-";
// Also who an /events connection reads drafts as, so a draft's push reaches exactly the windows that read it back.
export const draftOwnerOf = (context: { readonly identity?: Caller | undefined; readonly principal?: Principal | undefined }): string =>
    actorOf(context.identity, context.principal) ?? NOBODY_SIGNED_IN;

// What tells when a conversation's first turn has registered it.
type Starting = Parameters<typeof turnBegun>[0];

/**
 * The answer to a send, once the draft its words were sent from has gone with the message the sandbox just took: only
 * that revision, so words typed since in another window stay, and a resend under the same id finds it already gone.
 * The sender's marks on the conversation move onto its card too. The message is taken whatever the clear does: a clear
 * that fails is logged and the send still answers as taken, since an error here would hand the words back to a composer
 * whose turn is already running.
 */
export const answeredAfterDraft = async <T>(
    services: {
        readonly drafts: Pick<ComposerDrafts, "clear" | "marks" | "dropMarks">;
        readonly agents: Pick<AgentsRegistry, "entry" | "react">;
        readonly conversations: Starting;
        readonly logger: Pick<Logger, "warn">;
    },
    context: Pick<OrpcContext, "identity" | "principal">,
    sent: { readonly conversationId: string; readonly draft: number | undefined },
    answer: T,
): Promise<T> => {
    if (sent.draft !== undefined) {
        await services.drafts
            .clear(draftOwnerOf(context), sent.conversationId, sent.draft)
            .catch((error: Error) => services.logger.warn({ err: error, conversationId: sent.conversationId }, "drafts: a sent message's draft could not be cleared"));
    }
    await adoptDraftMarks(services, context, sent.conversationId);
    return answer;
};

/**
 * Moves the caller's marks on a conversation that was not started onto its card, once its first turn has registered it:
 * each keeps the instant it was pressed and is attributed to the caller by address and name, then they leave the drafts
 * file, so the card is the one record from here on. A first turn registers it as it begins, a moment after the door that
 * started it has answered, so a marked conversation is waited for until then; one still unregistered (a send refused
 * before its entry opened) keeps them waiting for the next send. Never throws: the message is taken whatever happens to
 * its marks.
 */
export const adoptDraftMarks = async (
    services: {
        readonly drafts: Pick<ComposerDrafts, "marks" | "dropMarks">;
        readonly agents: Pick<AgentsRegistry, "entry" | "react">;
        readonly conversations: Starting;
        readonly logger: Pick<Logger, "warn">;
    },
    context: Pick<OrpcContext, "identity" | "principal">,
    conversationId: string,
): Promise<void> => {
    // A mark is only ever left by a verified person (the route refuses anyone else), so nobody else has any to move.
    const identity = context.identity;
    if (identity === undefined) {
        return;
    }
    const person = draftOwnerOf(context);
    try {
        const marks = await services.drafts.marks(person, conversationId);
        if (marks.length === 0) {
            return;
        }
        await turnBegun(services.conversations, conversationId);
        if (services.agents.entry(conversationId) === undefined) {
            return;
        }
        // Onto the card first, then out of the file: a write that fails between the two leaves a mark in both, and the
        // card's `react` is idempotent, so the next send moves it again harmlessly instead of losing it.
        for (const mark of marks) {
            await services.agents.react(conversationId, mark.emoji, { email: identity.email, ...opt("name", mark.name ?? identity.name) }, true, mark.at);
        }
        await services.drafts.dropMarks(person, conversationId);
    } catch (error: unknown) {
        services.logger.warn({ err: error, conversationId }, "drafts: marks on a conversation not started yet could not be moved onto its card");
    }
};

export interface ComposerDrafts {
    // With the newest revision handed out as it was read, so a reader can tell "gone" from "written after this read", and
    // the person's marks on conversations not started yet, by conversation.
    readonly list: (person: string) => Promise<{
        readonly drafts: readonly ComposerDraft[];
        readonly revision: number;
        readonly generation: number;
        readonly reactions: Readonly<Record<string, readonly AgentReaction[]>>;
    }>;
    /** How many times the person's drafts and marks have moved in this run: what a `drafts` push names. */
    readonly generation: (person: string) => number;
    readonly write: (person: string, write: DraftWrite) => Promise<DraftWritten>;
    readonly clear: (person: string, conversationId: string, revision?: number) => Promise<DraftWritten>;
    /** Since when anybody has held a draft for the conversation. */
    readonly heldSince: (conversationId: string) => Promise<number | undefined>;
    /**
     * Puts the person's mark on a conversation not started yet, or takes it back; `full` when a new kind is over `cap`
     * (the registry's, which the route hands in so this module, which the state registry loads, never loads the registry).
     */
    readonly react: (
        person: string,
        conversationId: string,
        press: { readonly emoji: string; readonly name?: string | undefined; readonly on: boolean },
        cap: number,
    ) => Promise<readonly AgentReaction[] | "full">;
    /** The person's marks on one conversation. */
    readonly marks: (person: string, conversationId: string) => Promise<readonly StoredMark[]>;
    /** Forgets the person's marks on one conversation: they are on its card now, or it is gone for good. */
    readonly dropMarks: (person: string, conversationId: string) => Promise<void>;
}

/**
 * The store, telling `moved` each conversation whose drafts changed and whose they are, after the write is on disk: the
 * card's `unsentAt` and the `drafts` push both follow from that one call. A change to someone's marks tells `marked`,
 * which only pushes: marks say nothing about unsent words.
 *
 * Every move is also counted per person (`generation`), before it is told, so the push it sets off names at least it. A
 * write or a clear answers with the count it made, and a list says the count it was read at, so the window that typed
 * holds every move a push names when it made each of them itself, and has nothing to read back: each pause in typing
 * used to cost the typist's own window a read of the whole list (2026-11-06). In memory: a restart counts from zero,
 * and every window reads the list again on the reconnect that follows it.
 */
const fileComposerDrafts = (
    path: string,
    moved: (conversationId: string, person: string) => void,
    marked: (person: string) => void,
    now: () => number = Date.now,
): ComposerDrafts => {
    const file = openDocument(composerDraftsDocument, path, { fallback: (): DraftsFile => ({ revision: 0, people: {} }), mode: 0o600 });
    const generations = new Map<string, number>();
    const counted = (person: string): number => {
        const next = (generations.get(person) ?? 0) + 1;
        generations.set(person, next);
        return next;
    };
    const apply = async (conversationId: string, person: string, step: (current: DraftsFile) => DraftStep): Promise<DraftWritten> => {
        let change: DraftChange = { answer: {}, changed: false };
        await file.update((current) => {
            const next = step(current);
            change = next.change;
            return next.file;
        });
        if (!change.changed) {
            return change.answer;
        }
        const generation = counted(person);
        moved(conversationId, person);
        return { ...change.answer, generation };
    };
    return {
        // The count is taken before the file is read, so the list holds at least every move it names.
        list: async (person) => {
            const generation = generations.get(person) ?? 0;
            const current = await file.read();
            return { drafts: draftsOf(current, person), revision: current.revision, generation, reactions: markedBy(current, person) };
        },
        generation: (person) => generations.get(person) ?? 0,
        write: (person, write) => apply(write.id, person, (current) => writeIn(current, person, write, now())),
        clear: (person, conversationId, revision) => apply(conversationId, person, (current) => clearIn(current, person, conversationId, revision)),
        heldSince: async (conversationId) => heldSinceIn(await file.read(), conversationId),
        react: async (person, conversationId, press, cap) => {
            let full = false;
            let changed = false;
            let marks: readonly StoredMark[] = [];
            await file.update((current) => {
                const step = markIn(current, person, conversationId, press, now(), cap);
                if ("full" in step) {
                    full = true;
                    return current;
                }
                ({ marks, changed } = step);
                return step.file;
            });
            if (changed) {
                counted(person);
                marked(person);
            }
            return full ? "full" : reactionsOf(person, marks);
        },
        marks: async (person, conversationId) => marksIn(await file.read(), person, conversationId),
        dropMarks: async (person, conversationId) => {
            let changed = false;
            await file.update((current) => {
                const next = dropMarksIn(current, person, conversationId);
                changed = next !== current;
                return next;
            });
            if (changed) {
                counted(person);
                marked(person);
            }
        },
    };
};

/**
 * The store as the daemon runs it: every move is pushed as the `drafts` domain to its writer's windows (no words, and
 * nobody else's: the list a window reads back is its own person's, so a push to every window made each member's typing
 * cost every member's every window a read) and becomes the conversation's `unsentAt`, so the idle archive never files
 * away words somebody is writing.
 */
export const registryDrafts = (
    historyRoot: string,
    agents: Pick<AgentsRegistry, "entry" | "setUnsent">,
    warn: (error: Error, conversationId: string) => void,
): ComposerDrafts => {
    const drafts: ComposerDrafts = fileComposerDrafts(
        join(historyRoot, composerDraftsDocument.path),
        (conversationId, person) => {
            publishRuntimeChangeTo(person, "drafts");
            void drafts
                .heldSince(conversationId)
                .then((since) => (agents.entry(conversationId)?.social.unsentAt === since ? undefined : agents.setUnsent(conversationId, since ?? null)))
                .catch((error: Error) => warn(error, conversationId));
        },
        (person) => publishRuntimeChangeTo(person, "drafts"),
    );
    return drafts;
};
