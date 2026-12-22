import { contactsContract } from "@intentic/sandbox-contract/contracts/contacts.contract";
import type { S2sCallInput, S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { LinkRefusal } from "../link-tasks.js";
import type { StoredLinkTask, TaskBook } from "../task-book.js";
import { opt } from "../../opt.js";
import { type AskerDeps, askerOf, mayUse } from "../../s2s/askers.js";
import type { CallResult } from "../../s2s/calls/call-client.js";
import type { ContactRow, ContactsStore } from "../../s2s/contacts/contacts-store.js";
import { refusedWith } from "../../http/refusal.js";
import { type ContactTaskServices, takingCodeOf } from "./contact-tasks.js";
import { decideContactTask } from "./taking.js";

// The tasks contacts handed this sandbox, as the Messages tab reads them (contracts/contacts.contract.ts, schemas/s2s.ts): each shown to
// whoever may use its contact (askers.ts mayUse), and a waiting one allowed or declined on its contact, by the owner or a
// maintainer (the route's floor), as a link's waiting task was on Access ▸ Programs. And the other way: a task this
// sandbox handed a contact, its live status asked of that contact by a `task.watch` call, for a person watching it here.

// How much of a waiting task's words the list carries.
const WORDS_SHOWN = 2_000;

export interface ContactTasks {
    readonly contacts: Pick<ContactsStore, "list" | "get">;
    readonly book: Pick<TaskBook, "lists">;
    readonly decide: (row: ContactRow, requestId: string, approve: boolean) => Promise<StoredLinkTask | LinkRefusal>;
    // A `task.watch` call to the contact (s2s/calls/call-client.ts).
    readonly watch: (row: ContactRow, input: S2sCallInput<"task.watch">, signal: AbortSignal | undefined) => Promise<CallResult<"task.watch">>;
}

// How long a watch may be held: the method's own ceiling (S2sTaskWatchInputSchema).
const WATCH_WAIT_MAX_S = 25;

const viewOf = (row: ContactRow, task: StoredLinkTask): S2sContactTask => ({
    contact: row.id,
    contactName: row.name ?? row.document.name,
    requestId: task.requestId,
    conversationId: task.conversationId,
    ...opt("title", task.title),
    ...opt("task", task.task?.slice(0, WORDS_SHOWN)),
    state: task.state,
    askedAt: task.askedAt,
    updatedAt: task.updatedAt,
});

// Waiting ones first, then the newest.
const order = (left: S2sContactTask, right: S2sContactTask): number =>
    Number(right.state === "held") - Number(left.state === "held") || right.updatedAt - left.updatedAt;

export const createContactTaskRoutes = (deps: ContactTasks, askers: AskerDeps) => {
    const i = implement(contactsContract).$context<OrpcContext>();
    return {
        tasks: i.tasks.handler(async ({ context }) => {
            const asker = await askerOf(askers, context);
            const rows = new Map((await deps.contacts.list()).filter((row) => mayUse(asker, row.scope)).map((row) => [row.id, row]));
            const tasks = (await deps.book.lists()).flatMap(({ id, tasks: held }) => {
                const row = rows.get(id);
                return row === undefined ? [] : held.map((task) => viewOf(row, task));
            });
            return { tasks: tasks.toSorted(order) };
        }),
        decideTask: i.decideTask.handler(async ({ input: { id, request, approve }, context }) => {
            const [row, asker] = await Promise.all([deps.contacts.get(id), askerOf(askers, context)]);
            if (row === undefined || !mayUse(asker, row.scope)) {
                throw refusedWith(404, `no contact ${id} here you may change`);
            }
            const decided = await deps.decide(row, request, approve);
            if ("refused" in decided) {
                throw refusedWith(decided.refused, decided.message);
            }
            return viewOf(row, decided);
        }),
        // `after` holds the answer until the status moves past that version, `wait` (at most 25 s) for how long.
        watchTask: i.watchTask.handler(async ({ input: { id, request, after, wait }, context, signal }) => {
            const [row, asker] = await Promise.all([deps.contacts.get(id), askerOf(askers, context)]);
            if (row?.state !== "accepted" || !mayUse(asker, row.scope)) {
                throw refusedWith(404, `no contact ${id} here you may use`);
            }
            const waitS = wait === undefined ? undefined : Math.min(wait, WATCH_WAIT_MAX_S);
            const watched = await deps.watch(row, { task: request, ...opt("after", after), ...opt("waitS", waitS) }, signal);
            if (!watched.ok) {
                // At the status the far side gave, or 502 for no answer at all.
                throw new ORPCError("CONTACT_REFUSED", {
                    status: watched.status === 0 ? 502 : watched.status,
                    message: `"${row.name ?? row.document.name}": ${watched.message}`,
                });
            }
            return watched.value;
        }),
    };
};

// Each seam is read as a call is answered, never as the router is built: a composition may serve it with no s2s at all.
export const contactTasksOf = (services: ContactTaskServices): ContactTasks => ({
    contacts: { list: () => services.s2s.contacts.list(), get: (id) => services.s2s.contacts.get(id) },
    book: { lists: () => services.contactTasks.lists() },
    decide: (row, requestId, approve) => decideContactTask(takingCodeOf(services), row, requestId, approve),
    watch: (row, input, signal) => services.s2s.calls.client.call(row, "task.watch", input, signal),
});
