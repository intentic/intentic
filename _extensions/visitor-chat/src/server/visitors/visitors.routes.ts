import type { ExtensionCaller } from "@intentic/extension-api";
import { VisitorReplySchema, type VisitorChat, type VisitorSummary, VISITORS_ROUTE } from "../../wire.js";
import type { Chats } from "../chats.js";
import type { Answering } from "./answering.js";
import type { VisitorsStore } from "./store.js";
import { answererOf, unanswered, type VisitorThread, waitsOnPerson } from "./thread.js";

/* THE CONTACTS PAGE'S DOORS ON A VISITOR'S CHAT, under /x/intentic.visitor-chat: read it, answer it, take it from the agent or
   hand it back, delete it. Held to a maintainer or the owner, who are also the ones a waiting visitor rings: what strangers
   wrote, some of them by the name and address Google signed, is not every member's to read. */

// Newest first, as many as the page could list.
const LISTED_MAX = 300;

export interface VisitorsRoutesDeps {
    readonly store: VisitorsStore;
    readonly answering: Answering;
    readonly chats: Pick<Chats, `get`>;
    readonly callerOf: (request: Request) => ExtensionCaller | undefined;
}

const json = <Body>(body: Body, status = 200): Response => Response.json(body, { status });

const answersVisitors = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const nameOf = (caller: ExtensionCaller | undefined): string | undefined => (caller?.kind === `person` ? (caller.name ?? caller.email) : undefined);

export const visitorsRoutes = ({ store, answering, chats, callerOf }: VisitorsRoutesDeps) => {
    const summaryOf = async (id: string, thread: VisitorThread): Promise<VisitorSummary> => {
        const config = (await chats.get(thread.chat))?.config ?? {};
        const waiting = waitsOnPerson(thread, config);
        const last = thread.messages.at(-1);
        return {
            id,
            chat: thread.chat,
            name: thread.name,
            email: thread.verified?.email,
            site: thread.site,
            startedAt: thread.startedAt,
            lastAt: thread.lastAt,
            last: last === undefined ? undefined : { from: last.from, text: last.text.slice(0, 200) },
            answers: answererOf(thread, config),
            held: thread.holder !== undefined,
            waiting,
            unread: waiting ? unanswered(thread).filter((message) => message.seq > thread.readSeq).length : 0,
            agentAt: thread.dueAt,
            writing: thread.answering === true,
            failed: thread.failed === true,
        };
    };
    const chatOf = async (id: string, thread: VisitorThread): Promise<VisitorChat> => ({
        ...(await summaryOf(id, thread)),
        messages: thread.messages,
        conversationId: thread.conversationId,
    });

    const list = async (): Promise<Response> => {
        const newest = (await store.list()).toSorted(([, a], [, b]) => b.lastAt - a.lastAt).slice(0, LISTED_MAX);
        return json({ visitors: await Promise.all(newest.map(([id, thread]) => summaryOf(id, thread))) });
    };
    // One press on a chat, answered with the chat as it then stands.
    const press = async (id: string, verb: string, request: Request, caller: ExtensionCaller | undefined): Promise<Response> => {
        const after = async (thread: VisitorThread | undefined): Promise<Response> => (thread === undefined ? json({ error: `this chat is no longer kept` }, 404) : json(await chatOf(id, thread)));
        switch (verb) {
            case `reply`: {
                // a body that is not JSON is refused below as an empty reply, which is all it says
                const reply = VisitorReplySchema.safeParse(await request.json().catch(() => undefined));
                return reply.success ? after(await answering.reply(id, reply.data.text, nameOf(caller))) : json({ error: `a reply is up to 8,000 characters of text` }, 400);
            }
            case `take`:
                return after(await answering.take(id));
            case `hand`:
                return after(await answering.hand(id));
            case `read`:
                return after(await store.change(id, (thread) => (thread === undefined || thread.readSeq >= thread.nextSeq - 1 ? undefined : { ...thread, readSeq: thread.nextSeq - 1 })));
            default:
                return json({ error: `no such press` }, 404);
        }
    };

    return async (request: Request): Promise<Response | undefined> => {
        const [, head, id, verb, more] = new URL(request.url).pathname.split(`/`).map(decodeURIComponent);
        if (head !== VISITORS_ROUTE || more !== undefined) {
            return undefined;
        }
        const caller = callerOf(request);
        if (!answersVisitors(caller)) {
            return json({ error: `a visitor's chat is for a maintainer of this sandbox to read` }, 403);
        }
        if (id === undefined || id === ``) {
            return request.method === `GET` ? list() : undefined;
        }
        const thread = await store.get(id);
        if (thread === undefined) {
            return json({ error: `this chat is no longer kept` }, 404);
        }
        if (verb !== undefined) {
            return request.method === `POST` ? press(id, verb, request, caller) : undefined;
        }
        if (request.method === `DELETE`) {
            await answering.take(id);
            await store.remove(id);
            return json({ ok: true });
        }
        return request.method === `GET` ? json(await chatOf(id, thread)) : undefined;
    };
};
