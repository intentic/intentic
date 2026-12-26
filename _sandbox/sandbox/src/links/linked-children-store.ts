import { LinkLandingSchema, LinkTaskSchema, type LinkTaskStatus, LinkWorkersSchema } from "@intentic/sandbox-contract/schemas/links";
import { z } from "zod";
import { opt } from "../opt.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { REPORT_KEPT } from "./task-book.js";

// The asking side's file of tasks handed to other sandboxes (linked-children.ts): which far conversations this sandbox's
// agents are still waiting on, and how the settled ones ended.

// How many settled tasks the file remembers, newest first; an unsettled one is kept whatever its age.
const KEPT_SETTLED = 200;
// How many of those keep their report on file, newest first, so a wait after a restart still hands it whole.
const REPORTS_KEPT = 50;
// How many messages a task sent back one record names, the newest kept.
export const RETURNED_KEPT = 50;

const StoredChildSchema = z.object({
    id: z.string(),
    parent: z.string(),
    link: z.string(),
    // The address of the link card a task handed over before contacts went through.
    url: z.string().optional(),
    sandbox: z.string(),
    sandboxId: z.string().optional(),
    // Handed to a contact (`contact`, its id here) as a `task.request` message, its status pushed back as `task.update`
    // messages: `link` is then `contact:<id>`, and `remote` is unknown until the first update names the conversation the
    // far side opened. `person` is whose contact it is, when it is one person's. No `via` is a record handed over a link
    // card, and `via: "person"` one handed over as a person, both the way sandboxes from before contacts took tasks: nothing
    // writes either now, and one still unsettled ends as failed at the next boot (linked-children.ts resume).
    via: z.enum(["person", "contact"]).optional(),
    person: z.string().optional(),
    contact: z.string().optional(),
    // (2026-12-26) The contact lets this sandbox direct it, and a person signed in to both made the contact: its report is
    // one of the owner's own agents', carrying outside content only where its turn had taken some in (`tainted`, on file
    // for a report a restart left unsaid).
    directed: z.literal(true).optional(),
    tainted: z.string().optional(),
    // The far side's conversation: absent only between filing the task and the far side taking it.
    remote: z.string().optional(),
    // The ask as handed over, kept until the far side answers it: a restart in between asks again under the same request
    // id, which the far side answers with the task it already took (link-tasks.ts askTask), so nothing over there is
    // orphaned and nothing runs twice.
    asking: LinkTaskSchema.optional(),
    description: z.string().optional(),
    startedAt: z.number(),
    settledAt: z.number().optional(),
    // Cancelled here while its request still waited to be taken: it ended then, whatever that sandbox does until the stop
    // reaches it.
    cancelled: z.literal(true).optional(),
    // Where its work stands over there, and the subagents it started, as the far side last said.
    landing: LinkLandingSchema.optional(),
    workers: LinkWorkersSchema.optional(),
    // The report it settled on, cut to what the far side keeps, so a wait after a restart still hands it.
    report: z.string().optional(),
    // The last status version a contact pushed for it, so an update heard again after a restart moves nothing.
    version: z.number().int().nonnegative().optional(),
    // (2026-12-20) The messages a contact's task sent back bound to it (its files), each by its id here and its files'
    // names: what its report then names, so the parent takes them with `messages take`.
    returned: z
        .array(z.object({ message: z.string(), files: z.array(z.string()) }))
        .max(RETURNED_KEPT)
        .optional(),
});
export type StoredChild = z.infer<typeof StoredChildSchema>;
// A task the far side took, its conversation there known.
export type AskedChild = StoredChild & { remote: string };
const StoredChildrenSchema = z.object({ children: z.array(StoredChildSchema) });
export type StoredChildren = z.infer<typeof StoredChildrenSchema>;

// On the history volume: which far conversations this sandbox's agents are still waiting on, so after a restart the parent
// still hears how each one ended.
export const linkedChildrenDocument = defineDocument({
    root: "history",
    path: "links/linked-children.json",
    // The tasks this sandbox's conversations handed to other sandboxes, each until it settles: part of the
    // conversations' own record, so it goes where they go.
    portability: "carry",
    schema: StoredChildrenSchema,
});

// What the asking side knows of one task between updates, in memory beside its stored record: the last status, and the
// report it settled on.
export interface Live {
    stored: AskedChild;
    last: LinkTaskStatus | undefined;
    report: string | undefined;
}

// The task once the far side took it: its conversation there on file, and the ask no longer kept.
export const askedOf = (pending: StoredChild, remote: string): AskedChild => {
    const { asking: _asking, ...rest } = pending;
    return { ...rest, remote };
};

export interface ChildrenFile {
    readonly read: () => Promise<StoredChildren>;
    readonly put: (child: StoredChild) => Promise<void>;
    readonly drop: (id: string) => Promise<void>;
}

// The newest KEPT_SETTLED settled ones, the newest REPORTS_KEPT of them with their report, and every unsettled one.
const keptChildren = (children: readonly StoredChild[]): StoredChild[] => {
    const settled = children.filter((candidate) => candidate.settledAt !== undefined).toSorted((left, right) => (right.settledAt ?? 0) - (left.settledAt ?? 0));
    const dropped = new Set(settled.slice(KEPT_SETTLED).map((candidate) => candidate.id));
    const unreported = new Set(settled.slice(REPORTS_KEPT).map((candidate) => candidate.id));
    return children
        .filter((candidate) => !dropped.has(candidate.id))
        .map(({ report, ...rest }) => (unreported.has(rest.id) ? rest : { ...rest, ...opt("report", report?.slice(0, REPORT_KEPT)) }));
};

// The children's file.
export const childrenFile = (path: string): ChildrenFile => {
    const file = openDocument<typeof linkedChildrenDocument, StoredChildren>(linkedChildrenDocument, path, { fallback: () => ({ children: [] }) });
    return {
        read: () => file.read(),
        put: async (child) => {
            await file.update((stored) => ({ children: keptChildren([...stored.children.filter((candidate) => candidate.id !== child.id), child]) }));
        },
        drop: async (id) => {
            await file.update((stored) => ({ children: stored.children.filter((candidate) => candidate.id !== id) }));
        },
    };
};
