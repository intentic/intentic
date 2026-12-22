import { LinkAnswerSchema, LinkMessageSchema, LinkTaskSchema } from "@intentic/sandbox-contract/schemas/links";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import { linkBody as bodyOf } from "./link-door.js";
import { answerTask, askTask, type LinkRefusal, type LinkTaskDeps, messageTask, statusAfter, statusOf, stopTask, waitsForOf } from "./link-tasks.js";
import type { StoredLinkTask, TaskOrigin } from "./task-book.js";

// compat(daemon<1.437.0): the whole file; a sandbox with contacts hands its tasks over as messages (contacts/taking.ts).
// THE FIVE DOORS AN OLDER SANDBOX HANDS A TASK THROUGH, the same over a link (links.routes.ts) and routed as a person
// (person-task.routes.ts): what differs is only how a request is admitted and whose tasks it reaches. Each is admitted
// afresh, so a link revoked or a person removed stops the very next call, not only the next start, and each answers for
// the conversations its own origin opened, any other as none.

const refused = (c: Context<AppEnv>, refusal: LinkRefusal): Response => c.json({ error: refusal.message }, refusal.refused);

const isRefusal = <T extends object>(value: T | LinkRefusal): value is LinkRefusal => "refused" in value;

type Reached = { readonly origin: TaskOrigin; readonly task: StoredLinkTask };

export const taskDoorsOf = (deps: LinkTaskDeps, admit: (c: Context<AppEnv>) => Promise<TaskOrigin | Response>, noSuchTask: string) => {
    // Admission, and the task the origin opened under the path's conversation id.
    const reach = async (c: Context<AppEnv>): Promise<Reached | Response> => {
        const origin = await admit(c);
        if (origin instanceof Response) {
            return origin;
        }
        const task = await deps.links.task(origin.id, { conversationId: c.req.param("id") ?? "" });
        return task === undefined ? c.json({ error: noSuchTask }, 404) : { origin, task };
    };
    const standing = (origin: TaskOrigin, task: StoredLinkTask) => statusOf(deps, task, waitsForOf(origin.person?.email));

    return {
        ask: async (c: Context<AppEnv>): Promise<Response> => {
            const origin = await admit(c);
            if (origin instanceof Response) {
                return origin;
            }
            const body = await bodyOf(c, LinkTaskSchema);
            if (!body.ok) {
                return body.response;
            }
            const answer = await askTask(deps, origin, body.value);
            return isRefusal(answer) ? refused(c, answer) : c.json(answer);
        },
        /** `?after=<version>&wait=<seconds>` holds the answer until the status moves past that version. */
        status: async (c: Context<AppEnv>): Promise<Response> => {
            const origin = await admit(c);
            if (origin instanceof Response) {
                return origin;
            }
            const after = Number.parseInt(c.req.query("after") ?? "", 10);
            const wait = Number.parseInt(c.req.query("wait") ?? "", 10);
            const status = await statusAfter(
                deps,
                { id: origin.id, waitsFor: waitsForOf(origin.person?.email) },
                c.req.param("id") ?? "",
                { after: Number.isFinite(after) ? after : undefined, waitS: Number.isFinite(wait) ? wait : 0 },
                c.req.raw.signal,
            );
            return status === undefined ? c.json({ error: noSuchTask }, 404) : c.json(status);
        },
        message: async (c: Context<AppEnv>): Promise<Response> => {
            const reached = await reach(c);
            if (reached instanceof Response) {
                return reached;
            }
            const body = await bodyOf(c, LinkMessageSchema);
            if (!body.ok) {
                return body.response;
            }
            const receipt = await messageTask(deps, reached.origin, reached.task, body.value);
            return isRefusal(receipt) ? refused(c, receipt) : c.json(receipt);
        },
        /** A plain question only; any other card is the owner's here, or the person's. */
        answer: async (c: Context<AppEnv>): Promise<Response> => {
            const reached = await reach(c);
            if (reached instanceof Response) {
                return reached;
            }
            const body = await bodyOf(c, LinkAnswerSchema);
            if (!body.ok) {
                return body.response;
            }
            const unanswered = await answerTask(deps, reached.task, body.value);
            return unanswered === undefined ? c.json({ ok: true }) : refused(c, unanswered);
        },
        stop: async (c: Context<AppEnv>): Promise<Response> => {
            const reached = await reach(c);
            return reached instanceof Response ? reached : c.json(standing(reached.origin, await stopTask(deps, reached.origin, reached.task)));
        },
    };
};
