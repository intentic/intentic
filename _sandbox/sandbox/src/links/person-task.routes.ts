import type { Context } from "hono";
import { type AdmitRoute, routeAdmissionOf } from "../account-routing/admit-route.js";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { type LinkServices, linkTaskDepsOf, PERSON_TERMS } from "./link-tasks.js";
import { routeOriginId } from "./person-tasks-store.js";
import type { TaskOrigin } from "./task-book.js";
import { taskDoorsOf } from "./task-doors.js";

// compat(daemon<1.437.0): the whole file; a sandbox with contacts hands its tasks over a person's contact.
// THE `task` SCOPE'S DOORS (2026-11-24, docs/architecture/account-routing.md): the link doors for a sandbox routing as one
// of its people instead of over a link. Each request is admitted by admit-route.ts (the pass for this door's scope, the
// sender's minute, the person on the roster now and above the task floor, their pairing), and reaches the tasks of that
// (asking sandbox, person) pair alone.

const NO_SUCH_TASK = "This sandbox holds no task by that id that your sandbox opened for this person.";

/** The origin a request at these doors is admitted as, or the refusal. */
export const routeOriginOf =
    (admit: AdmitRoute) =>
    async (c: Context<AppEnv>): Promise<TaskOrigin | Response> => {
        const admission = await admit(c, "task");
        if (admission instanceof Response) {
            return admission;
        }
        // A task pass always names its person (sandbox-pass.ts), and admission refuses one this roster does not know.
        const { pass, person } = admission;
        return person === undefined
            ? c.json({ error: "this pass names no person: resolve it again", code: "pass" }, 401)
            : { id: routeOriginId(pass.from, person.email), label: pass.fromName, terms: PERSON_TERMS, person };
    };

export const personTaskRawRoutes = defineRawRoutes((services: Services & LinkServices) => {
    const doors = taskDoorsOf(linkTaskDepsOf(services, services.personTasks), routeOriginOf(routeAdmissionOf(services)), NO_SUCH_TASK);
    return {
        "POST /account/task": doors.ask,
        "GET /account/task/{id}": doors.status,
        "POST /account/task/{id}/messages": doors.message,
        "POST /account/task/{id}/answer": doors.answer,
        "POST /account/task/{id}/stop": doors.stop,
    };
});
