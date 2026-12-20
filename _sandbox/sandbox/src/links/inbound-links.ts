import { randomBytes, randomUUID } from "node:crypto";
import {
    LINK_TOKEN_PREFIX,
    type LinkPeer,
    LinkPeerSchema,
    type LinkTerms,
    LinkTermsSchema,
    type InboundLinkSummary,
} from "@intentic/sandbox-contract/schemas/links";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { tokenEquals } from "../auth/auth.js";
import { at as under, drop, isJsonObject, type JsonObject, nested, retireEntries } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { opt } from "../opt.js";
import { wakeLinkTaskStatus } from "./link-task-status-wait.js";

// INBOUND LINKS: another of the owner's sandboxes allowed to hand this one tasks. The owner mints one (from their editor,
// usually while pairing the two sandboxes), the asking sandbox keeps its token on a `link` card, and every task it hands
// over runs here under the terms written on the link, which only this sandbox's owner changes. The token is hashed at
// rest like a control token's and shown once.
//
// A link reaches only the conversations it opened: each one is filed on the link as a task, and the link doors answer
// for nothing else (links.routes.ts). That list is the whole of a link's reach, which is why it lives with the
// credential rather than in the conversation registry.
//
// Once both sandboxes speak s2s/1 a link is upgraded into a contact (links/upgrade/, 2026-11-27): its tasks move to the
// contact's book and its token resolves at no door any more. The record stays, marked with the contact it became, so the
// owner still reads where the link went, and its hash answers only a repeat of the upgrade itself (the same contact).

// What a stored task remembers. `held` and the settled states are written here; whether a running task is parked on a card
// is read off its live run as it is asked (link-tasks.ts), since that moves without anything being written.
const StoredStateSchema = z.enum(["held", "running", "finished", "failed", "declined", "stopped"]);
type StoredState = z.infer<typeof StoredStateSchema>;

export const StoredLinkTaskSchema = z.object({
    // The asking side's own id for the task: asked again under it, the same task answers.
    requestId: z.string(),
    conversationId: z.string(),
    title: z.string().optional(),
    // The words the task opened with, kept whole until its first turn is said (while it waits for the owner, or between
    // filing and starting), since that turn starts from them; a boot finds a task still holding them unstarted.
    task: z.string().optional(),
    hops: z.number().int().nonnegative(),
    tainted: z.string().optional(),
    fromConversation: z.string().optional(),
    state: StoredStateSchema,
    report: z.string().optional(),
    error: z.string().optional(),
    version: z.number().int().nonnegative(),
    askedAt: z.number(),
    updatedAt: z.number(),
});
export type StoredLinkTask = z.infer<typeof StoredLinkTaskSchema>;

const StoredLinkSchema = z.object({
    id: z.string(),
    label: z.string(),
    hash: z.string(),
    from: LinkPeerSchema.optional(),
    terms: LinkTermsSchema,
    createdAt: z.number(),
    createdBy: z.string().optional(),
    lastUsedAt: z.number().optional(),
    tasks: z.array(StoredLinkTaskSchema),
    // Set once it became a contact (links/upgrade/): the contact's id here, when, and the key the token vouched for, which a
    // repeat of the upgrade must post again (absent on a link upgraded before it was kept: such a token answers no repeat).
    upgraded: z.object({ contact: z.string(), at: z.number(), fingerprint: z.string().optional() }).optional(),
});
type StoredLink = z.infer<typeof StoredLinkSchema>;
const StoredLinksSchema = z.object({ links: z.array(StoredLinkSchema) });
type StoredLinks = z.infer<typeof StoredLinksSchema>;

// On the history volume beside the control tokens: a file in the workspace would let a turn plant a link of its own.
export const inboundLinksDocument = defineDocument({
    root: "history",
    path: "identity/links.json",
    // The links other sandboxes hand this one tasks through: hashed tokens like the control
    // tokens, each minted here, and the tasks filed under them; elsewhere they would let the paired sandboxes reach the
    // target in this one's name.
    portability: "identity",
    note: "Pair the sandboxes that hand this one tasks again from its Access tab: their links name the source sandbox.",
    schema: StoredLinksSchema,
    history: [
        // 2026-11-11: accounts links were withdrawn (links.md). One minted only to lend model accounts (no tasks, no
        // records, no operating) is left allowing nothing, so it is retired; every other link loses its `accounts` term.
        ...nested("links", [
            retireEntries(
                "retires a link minted only to lend model accounts, withdrawn in favour of the connections hub",
                (entry): entry is JsonObject =>
                    isJsonObject(entry) &&
                    isJsonObject(entry["terms"]) &&
                    entry["terms"]["tasks"] === false &&
                    entry["terms"]["records"] !== true &&
                    entry["terms"]["operate"] !== true,
            ),
        ]),
        under("links.*.terms", drop("accounts")),
    ],
});

// How many tasks a link keeps on file, settled ones dropping off oldest first; a live or held one is never dropped.
const TASKS_KEPT = 50;
// How much of a closing message is kept; the conversation itself holds the rest.
export const REPORT_KEPT = 20_000;
// How often lastUsedAt is written, so a busy link does not make its file a hot path.
const TOUCH_INTERVAL_MS = 60_000;

const LIVE_STATES: ReadonlySet<StoredState> = new Set(["held", "running"]);

// The stored link a presented token was minted as, upgraded or not.
const presentedAs = (stored: StoredLinks, presented: string): StoredLink | undefined => {
    if (!presented.startsWith(LINK_TOKEN_PREFIX)) {
        return undefined;
    }
    const hash = sha256Hex(presented);
    // Fixed-length hex digests, so the comparison is timing-safe whatever was presented.
    return stored.links.find((candidate) => tokenEquals(candidate.hash, hash));
};

// A presented token, resolved: which link it is, what that link is held to, and the sandbox it was minted for.
export interface ResolvedLink {
    readonly id: string;
    readonly label: string;
    readonly terms: LinkTerms;
    readonly from?: LinkPeer | undefined;
}

// Who handed a task over, as the task code (link-tasks.ts) reads it: a link resolved from its token, or since 2026-11-27 a
// contact (links/contacts/), whose tasks are held to the terms its `task` grant carries under the same names. `contact` changes
// only the words the task is drawn with and the key its hourly allowance is booked under.
export interface TaskOrigin extends ResolvedLink {
    // A contact's: its address, and its id here while it takes messages from this sandbox, which is where the task's own
    // conversation sends files back (links/contacts/task-of-turn.ts binds them to the task).
    readonly contact?: { readonly address: string; readonly replyTo?: string | undefined } | undefined;
}

// New terms as a request carries them: any field left out (or undefined) keeps what the link has.
export type LinkTermsPatch = { readonly [K in keyof LinkTerms]?: LinkTerms[K] | undefined };
// An update may also take the role or the service off, with null.
export type LinkTermsChange = Omit<LinkTermsPatch, "actsAs" | "runAs"> & {
    readonly actsAs?: string | null | undefined;
    readonly runAs?: string | null | undefined;
};

export interface MintedLink {
    readonly id: string;
    readonly token: string;
}

// What a retired link keeps of the contact it became.
export type UpgradedLink = NonNullable<StoredLink["upgraded"]>;

// A task as the store files it at its first ask.
export interface NewLinkTask {
    readonly requestId: string;
    readonly conversationId: string;
    readonly title?: string | undefined;
    readonly task: string;
    readonly hops: number;
    readonly tainted?: string | undefined;
    readonly fromConversation?: string | undefined;
    readonly held: boolean;
}

// What one move of a task writes; `task: undefined` forgets its words once they are no longer needed.
export interface LinkTaskMove {
    readonly state?: StoredState;
    readonly report?: string;
    readonly error?: string | undefined;
    readonly forgetTask?: true;
}

export interface InboundLinks {
    readonly mint: (
        label: string,
        options: { readonly from?: LinkPeer | undefined; readonly terms?: LinkTermsPatch | undefined; readonly createdBy?: string | undefined },
    ) => Promise<MintedLink>;
    readonly resolve: (presented: string) => Promise<ResolvedLink | undefined>;
    readonly touch: (id: string, now?: number) => Promise<void>;
    readonly list: () => Promise<InboundLinkSummary[]>;
    readonly summary: (id: string) => Promise<InboundLinkSummary | undefined>;
    readonly update: (id: string, change: LinkTermsChange & { readonly label?: string | undefined }) => Promise<InboundLinkSummary | undefined>;
    readonly revoke: (id: string) => Promise<boolean>;
    // The link a presented token was minted as, once it was upgraded into a contact: what a repeat of the upgrade reads.
    readonly resolveUpgraded: (presented: string) => Promise<(ResolvedLink & { readonly upgraded: UpgradedLink }) | undefined>;
    // Marks the link upgraded into `contact` for the key `fingerprint` and takes every task it filed out of it, answered
    // for the contact's book; undefined when it was upgraded already, which an upgrade never does twice.
    readonly upgrade: (id: string, contact: string, fingerprint: string, now?: number) => Promise<readonly StoredLinkTask[] | undefined>;
    // The task this link opened under that request id or that conversation id, or undefined: the link's whole reach.
    readonly task: (linkId: string, key: { readonly requestId?: string; readonly conversationId?: string }) => Promise<StoredLinkTask | undefined>;
    readonly addTask: (linkId: string, task: NewLinkTask, now?: number) => Promise<StoredLinkTask | undefined>;
    readonly moveTask: (linkId: string, conversationId: string, move: LinkTaskMove, now?: number) => Promise<StoredLinkTask | undefined>;
    // Every task filed to run whose first turn was never said: the daemon stopped between filing it and starting it.
    readonly unstarted: () => Promise<readonly { readonly link: ResolvedLink; readonly task: StoredLinkTask }[]>;
    // Which link opened this conversation, for the turn's own endings to be filed against; undefined for any other.
    readonly linkOf: (conversationId: string) => Promise<{ readonly linkId: string; readonly task: StoredLinkTask } | undefined>;
}

// The tasks one kind of origin filed here, as the task code reads and moves them: the links' own (this file), or the
// contacts' (links/contacts/contact-tasks-store.ts), each keyed by its origin's id.
export type LinkTaskBook = Pick<InboundLinks, "task" | "addTask" | "moveTask" | "linkOf"> & {
    readonly unstarted: () => Promise<readonly { readonly link: TaskOrigin; readonly task: StoredLinkTask }[]>;
};

const summaryOf = (link: StoredLink): InboundLinkSummary => ({
    id: link.id,
    label: link.label,
    ...opt("from", link.from),
    terms: link.terms,
    createdAt: link.createdAt,
    ...opt("createdBy", link.createdBy),
    ...opt("lastUsedAt", link.lastUsedAt),
    conversations: link.tasks.filter((task) => task.state !== "held" && task.state !== "declined").length,
    ...opt("upgraded", link.upgraded === undefined ? undefined : { contact: link.upgraded.contact, at: link.upgraded.at }),
    requests: link.tasks
        .filter((task) => task.state === "held")
        .toSorted((left, right) => left.askedAt - right.askedAt)
        .map((task) => ({
            id: task.requestId,
            conversationId: task.conversationId,
            task: (task.task ?? "").slice(0, 2_000),
            ...opt("title", task.title),
            askedAt: task.askedAt,
        })),
});

// A patch's named fields only: one left undefined keeps what is there rather than clearing it.
const definedOf = (patch: LinkTermsPatch): LinkTermsPatch => Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

// A task as its first ask files it; shared with the tasks routed as a person (person-tasks-store.ts).
export const filedTask = (task: NewLinkTask, now: number): StoredLinkTask => ({
    requestId: task.requestId,
    conversationId: task.conversationId,
    ...opt("title", task.title),
    // Kept until its first turn is said: the owner's yes, or a boot that finds it filed but never started, starts that
    // turn from these words (link-tasks.ts startTurn forgets them).
    ...opt("task", task.task),
    hops: task.hops,
    ...opt("tainted", task.tainted),
    ...opt("fromConversation", task.fromConversation),
    state: task.held ? "held" : "running",
    version: 1,
    askedAt: now,
    updatedAt: now,
});

// Every task filed to run whose first turn was never said, with the link it runs under.
const unstartedOf = (stored: StoredLinks): { readonly link: ResolvedLink; readonly task: StoredLinkTask }[] =>
    stored.links.flatMap((link) =>
        link.tasks
            .filter((task) => task.state === "running" && task.task !== undefined)
            .map((task) => ({ link: { id: link.id, label: link.label, terms: link.terms }, task })),
    );

// The newest TASKS_KEPT, every live one kept whatever its age.
export const pruned = (tasks: readonly StoredLinkTask[]): StoredLinkTask[] => {
    const settled = tasks.filter((task) => !LIVE_STATES.has(task.state)).toSorted((left, right) => right.updatedAt - left.updatedAt);
    const dropped = new Set(settled.slice(Math.max(0, TASKS_KEPT - (tasks.length - settled.length))).map((task) => task.requestId));
    return tasks.filter((task) => !dropped.has(task.requestId));
};

/** One move of a task, as both task books write it (this file and person-tasks-store.ts). */
export const movedTask = (task: StoredLinkTask, move: LinkTaskMove, now: number): StoredLinkTask => {
    const { task: words, error: _error, report: _report, ...rest } = task;
    return {
        ...rest,
        ...opt("task", move.forgetTask === true ? undefined : words),
        ...opt("state", move.state),
        // A new turn's report replaces the last; a move that names none keeps it.
        ...opt("report", move.report?.slice(0, REPORT_KEPT) ?? task.report),
        // An error belongs to the turn that failed: any other move clears it unless it names one.
        ...opt("error", move.error),
        version: task.version + 1,
        updatedAt: now,
    };
};

export const fileInboundLinks = (path: string): InboundLinks => {
    // Refused rather than set aside when this build cannot read it, as the control tokens are: setting it aside would
    // revoke every link at once.
    const file = openDocument<typeof inboundLinksDocument, StoredLinks>(inboundLinksDocument, path, {
        unknownKeys: true,
        fallback: () => ({ links: [] }),
        onUnreadable: "refuse",
    });
    const changeLink = async (id: string, change: (link: StoredLink) => StoredLink): Promise<StoredLink | undefined> => {
        let changed: StoredLink | undefined;
        await file.update((stored) => {
            const at = stored.links.findIndex((link) => link.id === id);
            const link = stored.links[at];
            if (link === undefined) {
                return stored;
            }
            changed = change(link);
            return { links: stored.links.map((candidate, index) => (index === at ? (changed ?? candidate) : candidate)) };
        });
        return changed;
    };
    return {
        mint: async (label, options) => {
            const token = `${LINK_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
            const id = `lnk-${randomUUID()}`;
            await file.update((stored) => ({
                links: [
                    ...stored.links,
                    {
                        id,
                        label,
                        hash: sha256Hex(token),
                        ...opt("from", options.from),
                        terms: LinkTermsSchema.parse(definedOf(options.terms ?? {})),
                        createdAt: Date.now(),
                        ...opt("createdBy", options.createdBy),
                        tasks: [],
                    },
                ],
            }));
            return { id, token };
        },
        resolve: async (presented) => {
            const link = presentedAs(await file.read(), presented);
            return link === undefined || link.upgraded !== undefined ? undefined : { id: link.id, label: link.label, terms: link.terms, ...opt("from", link.from) };
        },
        resolveUpgraded: async (presented) => {
            const link = presentedAs(await file.read(), presented);
            return link?.upgraded === undefined ? undefined : { id: link.id, label: link.label, terms: link.terms, ...opt("from", link.from), upgraded: link.upgraded };
        },
        upgrade: async (id, contact, fingerprint, now = Date.now()) => {
            let taken: readonly StoredLinkTask[] | undefined;
            await changeLink(id, (link) => {
                if (link.upgraded !== undefined) {
                    return link;
                }
                taken = link.tasks;
                return { ...link, tasks: [], upgraded: { contact, at: now, fingerprint } };
            });
            return taken;
        },
        touch: async (id, now = Date.now()) => {
            await file.update((stored) => {
                const link = stored.links.find((candidate) => candidate.id === id);
                if (link === undefined || (link.lastUsedAt !== undefined && now - link.lastUsedAt < TOUCH_INTERVAL_MS)) {
                    return stored;
                }
                return { links: stored.links.map((candidate) => (candidate.id === id ? { ...candidate, lastUsedAt: now } : candidate)) };
            });
        },
        list: async () => (await file.read()).links.map(summaryOf),
        summary: async (id) => {
            const link = (await file.read()).links.find((candidate) => candidate.id === id);
            return link === undefined ? undefined : summaryOf(link);
        },
        update: async (id, change) => {
            const { label, actsAs, runAs, ...terms } = change;
            const link = await changeLink(id, (current) => {
                // null takes the field off; absence keeps it.
                const { actsAs: wornBefore, runAs: ranBefore, ...kept } = current.terms;
                const worn = actsAs === null ? undefined : (actsAs ?? wornBefore);
                const ran = runAs === null ? undefined : (runAs ?? ranBefore);
                return {
                    ...current,
                    ...opt("label", label),
                    terms: LinkTermsSchema.parse({ ...kept, ...definedOf(terms), ...opt("actsAs", worn), ...opt("runAs", ran) }),
                };
            });
            return link === undefined ? undefined : summaryOf(link);
        },
        revoke: async (id) => {
            let gone: StoredLink | undefined;
            await file.update((stored) => {
                gone = stored.links.find((link) => link.id === id);
                return gone === undefined ? stored : { links: stored.links.filter((link) => link.id !== id) };
            });
            // A status read held on one of its tasks answers now that the task is gone, not on its next timed look.
            for (const task of gone?.tasks ?? []) {
                wakeLinkTaskStatus(task.conversationId);
            }
            return gone !== undefined;
        },
        task: async (linkId, key) => {
            const link = (await file.read()).links.find((candidate) => candidate.id === linkId);
            return link?.tasks.find(
                (task) =>
                    (key.requestId !== undefined && task.requestId === key.requestId) || (key.conversationId !== undefined && task.conversationId === key.conversationId),
            );
        },
        addTask: async (linkId, task, now = Date.now()) => {
            let added: StoredLinkTask | undefined;
            await changeLink(linkId, (link) => {
                // Asked twice under one id: the first ask stands, and nothing is filed again.
                const earlier = link.tasks.find((candidate) => candidate.requestId === task.requestId);
                if (earlier !== undefined) {
                    added = earlier;
                    return link;
                }
                added = filedTask(task, now);
                return { ...link, tasks: pruned([...link.tasks, added]) };
            });
            return added;
        },
        moveTask: async (linkId, conversationId, move, now = Date.now()) => {
            let moved: StoredLinkTask | undefined;
            await changeLink(linkId, (link) => ({
                ...link,
                tasks: link.tasks.map((task) => {
                    if (task.conversationId !== conversationId) {
                        return task;
                    }
                    moved = movedTask(task, move, now);
                    return moved;
                }),
            }));
            if (moved !== undefined) {
                wakeLinkTaskStatus(conversationId);
            }
            return moved;
        },
        unstarted: async () => unstartedOf(await file.read()),
        linkOf: async (conversationId) => {
            for (const link of (await file.read()).links) {
                const task = link.tasks.find((candidate) => candidate.conversationId === conversationId);
                if (task !== undefined) {
                    return { linkId: link.id, task };
                }
            }
            return undefined;
        },
    };
};
