import type { ExtensionCaller } from "@intentic/extension-api";
import { FILES_MAX, PART_BYTES_MAX } from "../../limits.js";
import { VisitorEditSchema, type VisitorFile, VisitorReactSchema, VisitorReplySchema, VisitorUploadSchema, type VisitorChat, type VisitorSummary, VISITORS_ROUTE } from "../../wire.js";
import type { Chats } from "../chats.js";
import { type FilesStore, isRefused } from "../files/files.js";
import type { Writing } from "../pace.js";
import type { Answering } from "./answering.js";
import type { VisitorsStore } from "./store.js";
import { answererOf, filesOf, reacted, reworded, unanswered, type VisitorThread, waitsOnPerson } from "./thread.js";

/* THE CONTACTS PAGE'S DOORS ON A VISITOR'S CHAT, under /x/intentic.visitor-chat: read it, answer it with words
   and files, react, reword an answer, take it from the agent or hand it back, delete it. Held to a maintainer or the owner, who are also the ones a waiting visitor rings: what strangers
   wrote, some of them by the name and address Google signed, is not every member's to read. */

// Newest first, as many as the page could list.
const LISTED_MAX = 300;

export interface VisitorsRoutesDeps {
    readonly store: VisitorsStore;
    readonly answering: Answering;
    readonly files: FilesStore;
    readonly writing: Writing;
    readonly now: () => number;
    readonly chats: Pick<Chats, `get`>;
    readonly callerOf: (request: Request) => ExtensionCaller | undefined;
}

const json = <Body>(body: Body, status = 200): Response => Response.json(body, { status });

const answersVisitors = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const nameOf = (caller: ExtensionCaller | undefined): string | undefined => (caller?.kind === `person` ? (caller.name ?? caller.email) : undefined);

// A file's bytes put down as they come, in the parts the store takes, so none is held whole in memory.
const putDown = async (files: FilesStore, id: string, body: ReadableStream<Uint8Array>): Promise<Response | undefined> => {
    let at = 0;
    let held: Uint8Array[] = [];
    let size = 0;
    const flush = async (): Promise<Response | undefined> => {
        const taken = await files.append(id, at, Buffer.concat(held));
        held = [];
        size = 0;
        if (isRefused(taken)) {
            return json(taken.refusal, taken.status);
        }
        at = taken.offset;
        return undefined;
    };
    for await (const chunk of body) {
        held.push(chunk);
        size += chunk.byteLength;
        const refusal = size >= PART_BYTES_MAX ? await flush() : undefined;
        if (refusal !== undefined) {
            return refusal;
        }
    }
    return flush();
};

const GONE = `this chat is no longer kept`;

export const visitorsRoutes = ({ store, answering, files, writing, now, chats, callerOf }: VisitorsRoutesDeps) => {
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
            last: last === undefined ? undefined : { from: last.from, text: last.text.slice(0, 200), files: last.files?.length },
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
    const answered = async (id: string, thread: VisitorThread | undefined): Promise<Response> => (thread === undefined ? json({ error: GONE }, 404) : json(await chatOf(id, thread)));

    const reply = async (id: string, body: unknown, caller: ExtensionCaller | undefined): Promise<Response> => {
        const parsed = VisitorReplySchema.safeParse(body);
        if (!parsed.success) {
            return json({ error: `a reply is up to 20,000 characters of text, or up to ${FILES_MAX} files` }, 400);
        }
        const { text, answers } = parsed.data;
        const claimed = await files.claim(id, parsed.data.files ?? []);
        if (claimed === undefined) {
            return json({ error: `a file of this reply did not arrive whole, add it again` }, 409);
        }
        writing.stop(id, `team`);
        return answered(id, await answering.reply(id, { text, files: [...claimed], answers }, nameOf(caller)));
    };
    // One press on a chat, answered with the chat as it then stands.
    const press = async (id: string, verb: string, body: unknown, caller: ExtensionCaller | undefined): Promise<Response> => {
        const change = async <T>(parsed: { readonly data?: T | undefined }, to: (thread: VisitorThread, data: T) => VisitorThread | undefined): Promise<Response> => {
            const { data } = parsed;
            return data === undefined ? json({ error: `not a ${verb} this chat takes` }, 400) : answered(id, await store.change(id, (thread) => (thread === undefined ? undefined : to(thread, data))));
        };
        switch (verb) {
            case `reply`:
                return reply(id, body, caller);
            case `react`:
                return change(VisitorReactSchema.safeParse(body), (thread, data) => reacted(thread, `team`, data));
            case `edit`:
                return change(VisitorEditSchema.safeParse(body), (thread, data) => reworded(thread, `person`, data, now()));
            case `writing`:
                writing.say(id, `team`, now());
                return json({ writing: writing.is(id, `visitor`, now()) });
            case `take`:
                return answered(id, await answering.take(id));
            case `hand`:
                return answered(id, await answering.hand(id));
            case `read`:
                return answered(id, await store.change(id, (thread) => (thread === undefined || thread.readSeq >= thread.nextSeq - 1 ? undefined : { ...thread, readSeq: thread.nextSeq - 1 })));
            default:
                return json({ error: `no such press` }, 404);
        }
    };

    // A file for a reply, whole in one request: its name and size in the query, its bytes the body. The reply then names it.
    const upload = async (id: string, request: Request): Promise<Response> => {
        const about = VisitorUploadSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!about.success || request.body === null) {
            return json({ error: `a file needs its name and size` }, 400);
        }
        const begun = await files.begin(id, about.data, undefined);
        if (isRefused(begun)) {
            return json(begun.refusal, begun.status);
        }
        return (await putDown(files, begun.id, request.body)) ?? json(begun);
    };
    const download = async (id: string, thread: VisitorThread, wanted: string, request: Request): Promise<Response> => {
        const kept: VisitorFile | undefined = filesOf(thread).find(({ file }) => file.id === wanted)?.file;
        return (kept === undefined ? undefined : await files.serve(id, kept, request)) ?? json({ error: `this file is no longer kept` }, 404);
    };

    const onVerb = async (id: string, thread: VisitorThread, verb: string, more: string | undefined, request: Request, caller: ExtensionCaller | undefined): Promise<Response | undefined> => {
        const { method } = request;
        if (verb === `files`) {
            return more === undefined ? (method === `POST` ? upload(id, request) : undefined) : method === `GET` ? download(id, thread, more, request) : undefined;
        }
        if (more !== undefined) {
            return undefined;
        }
        if (verb === `live`) {
            return method === `GET` ? json({ writing: writing.is(id, `visitor`, now()) }) : undefined;
        }
        // a press that says nothing more has no body, and one that is not JSON is refused as one its press does not take
        return method === `POST` ? press(id, verb, await request.json().catch(() => undefined), caller) : undefined;
    };

    return async (request: Request): Promise<Response | undefined> => {
        const [, head, id, verb, more, past] = new URL(request.url).pathname.split(`/`).map(decodeURIComponent);
        if (head !== VISITORS_ROUTE || past !== undefined) {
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
            return json({ error: GONE }, 404);
        }
        if (verb !== undefined) {
            return onVerb(id, thread, verb, more, request, caller);
        }
        if (request.method === `DELETE`) {
            await answering.take(id);
            await store.remove(id);
            return json({ ok: true });
        }
        return request.method === `GET` ? json(await chatOf(id, thread)) : undefined;
    };
};
