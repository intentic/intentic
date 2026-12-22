import { join } from "node:path";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { defineStep } from "../../store/evolution/state-steps.js";
import { openDocument } from "../../store/open-document.js";
import { StoredLinkTaskSchema, type TaskBook, taskBookOf, withAdopted } from "../task-book.js";

/* THE TASKS CONTACTS HANDED THIS ONE (2026-11-27), one list per contact, by its id here (contacts-store.ts): this sandbox's
 * own contact's and, since 2026-12-21, a person's contact's too, whose tasks sat until then beside the ones sandboxes from
 * before contacts routed here as that person (contactTasksStep moves them). */

const ContactTasksSchema = z.object({
    contacts: z.array(
        z.object({
            contact: z.string(),
            tasks: z.array(StoredLinkTaskSchema),
        }),
    ),
});
type ContactTasks = z.infer<typeof ContactTasksSchema>;

// On the history volume beside the contacts: a file in the workspace would let a turn plant a task a contact then reaches.
export const contactTasksDocument = defineDocument({
    root: "history",
    path: "s2s/contact-tasks.json",
    // The conversations contacts opened here, and how each stands: part of those conversations' own record, so it goes
    // where they go.
    portability: "carry",
    schema: ContactTasksSchema,
});

export const fileContactTasks = (path: string): TaskBook => {
    // Refused rather than set aside when this build cannot read it: setting it aside would orphan every task a contact
    // waits on.
    const file = openDocument<typeof contactTasksDocument, ContactTasks>(contactTasksDocument, path, { fallback: () => ({ contacts: [] }), onUnreadable: "refuse" });
    return taskBookOf({
        lists: async () => (await file.read()).contacts.map(({ contact, tasks }) => ({ id: contact, tasks })),
        change: async ({ id }, edit) =>
            void (await file.update((stored) => {
                const held = stored.contacts.find((entry) => entry.contact === id);
                const entry = { contact: id, tasks: [...edit(held?.tasks ?? [])] };
                if (held === undefined && entry.tasks.length === 0) {
                    return stored;
                }
                return { contacts: held === undefined ? [...stored.contacts, entry] : stored.contacts.map((each) => (each === held ? entry : each)) };
            })),
    });
};

// The book those tasks were in, as far as moving them reads it: nothing writes it any more, and what stays in it goes with
// the rest of what older sandboxes kept here (store/evolution/steps/old-carriers-leftovers.ts).
const PERSON_TASKS_PATH = "links/person-tasks.json";
const PersonTasksSchema = z.object({
    routes: z.array(z.looseObject({ from: z.string(), tasks: z.array(StoredLinkTaskSchema) })),
});
// What a person's contact's tasks were keyed under in it, before its id.
const CONTACT_FROM = "contact:";

export const contactTasksStep = defineStep({
    id: "person-contact-tasks-into-contact-tasks",
    describe: "moves the tasks a person's contact handed this sandbox from links/person-tasks.json to s2s/contact-tasks.json",
    plan: async ({ roots, read }) => {
        const [routedAt, contactsAt] = [join(roots.history, PERSON_TASKS_PATH), join(roots.history, contactTasksDocument.path)];
        const routed = PersonTasksSchema.safeParse(parseJsonOr((await read(routedAt)) ?? "", undefined));
        const moving = routed.success ? routed.data.routes.filter((route) => route.from.startsWith(CONTACT_FROM)) : [];
        const text = await read(contactsAt);
        const stored = ContactTasksSchema.safeParse(text === undefined ? { contacts: [] } : parseJsonOr(text, undefined));
        if (!routed.success || moving.length === 0 || !stored.success) {
            return undefined;
        }
        const contacts = new Map(stored.data.contacts.map(({ contact, tasks }) => [contact, tasks]));
        for (const { from, tasks } of moving) {
            const contact = from.slice(CONTACT_FROM.length);
            contacts.set(contact, withAdopted(contacts.get(contact) ?? [], tasks));
        }
        const written = (body: object): string => `${JSON.stringify(body, undefined, 2)}\n`;
        return {
            changes: [`moves ${moving.reduce((sum, { tasks }) => sum + tasks.length, 0)} task(s) of ${moving.length} person's contact(s) to ${contactTasksDocument.path}`],
            writes: new Map([
                [contactsAt, written({ contacts: [...contacts].map(([contact, tasks]) => ({ contact, tasks })) })],
                [routedAt, written({ routes: routed.data.routes.filter((route) => !route.from.startsWith(CONTACT_FROM)) })],
            ]),
        };
    },
});
