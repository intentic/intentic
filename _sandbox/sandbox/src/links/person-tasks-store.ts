import { scopeRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { z } from "zod";
import { rosterReader } from "../auth/members/member-caller.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { type LinkRefusal, PERSON_TERMS } from "./link-tasks.js";
import { StoredLinkTaskSchema, type TaskBook, taskBookOf, type TaskList, type TaskOrigin } from "./task-book.js";

// compat(daemon<1.437.0): the whole file; a sandbox with contacts hands its tasks over a person's contact.
/* THE TASKS OLDER SANDBOXES ROUTED HERE AS ONE OF THEIR PEOPLE (2026-11-24, docs/architecture/account-routing.md), one list
 * per (asking sandbox, person): the same person routed from another sandbox, or another person from the same one, reaches
 * none of it. */

const PersonTasksSchema = z.object({
    routes: z.array(
        z.object({
            // The asking sandbox's tunnel id, as the pass names it.
            from: z.string(),
            // The name it went by at its last ask.
            fromName: z.string(),
            // Lower-cased.
            person: z.string(),
            tasks: z.array(StoredLinkTaskSchema),
        }),
    ),
});
type PersonTasks = z.infer<typeof PersonTasksSchema>;

// On the history volume beside the links: a file in the workspace would let a turn plant a task another sandbox then
// reaches as if it had opened it.
export const personTasksDocument = defineDocument({
    root: "history",
    path: "links/person-tasks.json",
    // The conversations other sandboxes opened here as one of their people, and how each stands: part of those
    // conversations' own record, so it goes where they go.
    portability: "carry",
    schema: PersonTasksSchema,
});

// The pair as one origin id, which is also what its hourly starts are booked under. A tunnel id holds no colon.
const ROUTE_ID = /^route:([^:]*):(.*)$/su;

/** The origin id of the tasks one sandbox routed here as one person. */
export const routeOriginId = (from: string, person: string): string => `route:${from}:${person.toLowerCase()}`;

export const filePersonTasks = (path: string): TaskBook => {
    const file = openDocument<typeof personTasksDocument, PersonTasks>(personTasksDocument, path, { fallback: () => ({ routes: [] }), onUnreadable: "refuse" });
    return taskBookOf({
        lists: async () => (await file.read()).routes.map((route) => ({ id: routeOriginId(route.from, route.person), label: route.fromName, tasks: route.tasks })),
        change: async ({ id, label }, edit) =>
            void (await file.update((stored) => {
                const held = stored.routes.find((route) => routeOriginId(route.from, route.person) === id);
                const [, from = "", person = ""] = ROUTE_ID.exec(id) ?? [];
                const route = { from, person, fromName: label ?? held?.fromName ?? from, tasks: [...edit(held?.tasks ?? [])] };
                if (held === undefined && route.tasks.length === 0) {
                    return stored;
                }
                return { routes: held === undefined ? [...stored.routes, route] : stored.routes.map((each) => (each === held ? route : each)) };
            })),
    });
};

/**
 * The origin of tasks a restart found unstarted, its person read off the roster again and held to the door's floor: one
 * removed meanwhile, or now below it, starts nothing.
 */
export const routeOriginAtBoot =
    (services: Parameters<typeof rosterReader>[0]) =>
    async ({ id, label = "" }: TaskList): Promise<TaskOrigin | LinkRefusal> => {
        const email = ROUTE_ID.exec(id)?.[2] ?? "";
        const person = (await rosterReader(services)()).callerOf(email);
        const refused = person === undefined ? `${email} is no longer a member of this sandbox` : scopeRefusal(person, "task")?.error;
        return person === undefined || refused !== undefined ? { refused: 409, message: `${refused ?? ""}.` } : { id, label, terms: PERSON_TERMS, person };
    };
