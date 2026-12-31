import type { PublicRouteVerification } from "@intentic/extension-api";
import {
    WEBCHAT_DAILY_MAX_DEFAULT,
    WebchatConversationIdSchema,
    WebchatMessageSchema,
    type WebchatPending,
    WebchatThreadKeySchema,
} from "@intentic/sandbox-contract/schemas/automations";
import { z } from "zod";
import { FILES_MAX, VISITOR_TEXT_MAX } from "../limits.js";
import type { PartTaken, UploadBegun, WidgetConfig, WidgetMessage, WidgetPending } from "../widget-wire.js";
import { type VisitorFile, type VisitorMessage, WidgetActSchema, WidgetSendSchema, WidgetUploadSchema } from "../wire.js";
import { bundles } from "./bundles.js";
import type { Chat, Chats } from "./chats.js";
import { type FilesStore, isRefused } from "./files/files.js";
import { type BotCheck, botCheck, hashOf, isTheirs, refused, visitorOf } from "./gates.js";
import type { VerifyIdToken, VisitorIdentity } from "./identity.js";
import type { InstallsStore } from "./installs.js";
import { type Outbox, outboxKeyOf } from "./outbox.js";
import { pace, type Writing } from "./pace.js";
import { publicConfigOf } from "./public-config.js";
import type { FormerThreads } from "./threads.js";
import type { TurnstileVerify } from "./turnstile.js";
import { type Answered, agentDueAt, type Answering } from "./visitors/answering.js";
import type { VisitorsStore } from "./visitors/store.js";
import { answererOf, asText, fileGone, filesOf, isLive, reacted, reworded, type VisitorFacts, type VisitorThread, visitorSaid, waitsOnPerson } from "./visitors/thread.js";
import { listenerMessageOf, noticeTo, sseEvent, WEBCHAT_EVENT } from "./wake.js";

// THE PUBLIC ROUTES (2026-11-26, the daemon's webchat/webchat.routes.ts until then): the widget's script, a chat's
// settings for it, a visitor's message with its answer streamed back, and their conversation as it is kept here
// (visitors/), which a reloaded page draws and the widget polls for what was written after that stream closed, served at this extension's public door (/door/intentic.visitor-chat/…, the manifest's
// `contributes.publicRoutes`). Only a call the daemon's own protections passed reaches here: the chat exists, listens on
// this extension's source and is on; a message's or a poll's browser Origin is on the chat's allowed sites; the caller's
// minute and the body's size; on `*/proven` a solved proof of work. What is left is the chat's own policy, cheapest
// refusal first: who may write (its sign-in), whose thread it is, the visitor's own pace (pace.ts), the bot check once per
// thread, the thread's and the day's ceilings; then who answers (visitors/answering.ts): its agent at once, or a person, with
// nothing started. (2026-12-31) A visitor sends files too, in parts before the message that carries them (files/files.ts), and
// reacts, rewords and is seen writing (`*/act`), as a contact of the sandbox does.

export interface DoorDeps {
    readonly chats: Chats;
    readonly visitors: VisitorsStore;
    readonly former: FormerThreads;
    readonly answering: Answering;
    readonly files: FilesStore;
    readonly writing: Writing;
    readonly outbox: Outbox;
    readonly installs: InstallsStore;
    readonly verifyIdToken: VerifyIdToken;
    readonly verifyTurnstile: TurnstileVerify;
    // A message a person answers, put to the sandbox: whether it is taken, by the chat's rules and the sandbox's blocks, and
    // its owner's people rung when asked (POST /listeners/webchat/dispatch?answer=person).
    readonly heard: (message: ReturnType<typeof listenerMessageOf>, ring: boolean) => Promise<boolean>;
    readonly log: (message: string) => void;
    readonly now: () => number;
    // This extension's checkout, where the widget's bundle sits.
    readonly extensionDir: string;
}

// Each chat's day, per UTC day and in memory, as the daemon counted it: a restart forgets it. The door's own ceiling is
// coarser and the same for every chat; this one is the owner's `dailyMessageMax`.
const dailyLimits = (now: () => number) => {
    const days = new Map<string, { readonly utcDay: string; count: number }>();
    return (chatId: string, max: number): boolean => {
        const utcDay = new Date(now()).toISOString().slice(0, 10);
        const current = days.get(chatId);
        const counted = current?.utcDay === utcDay ? current : { utcDay, count: 0 };
        if (counted.count >= max) {
            return true;
        }
        counted.count += 1;
        days.set(chatId, counted);
        return false;
    };
};

// The body as the message route takes it, or the answer refusing it. The contract asks for words; files alone are a message too.
const BodySchema = WebchatMessageSchema.extend({ content: z.string().max(VISITOR_TEXT_MAX * 2), ...WidgetSendSchema.shape }).refine(({ content, files }) => content.trim() !== `` || (files?.length ?? 0) > 0);
type Body = z.infer<typeof BodySchema>;

const bodyOf = async <T>(request: Request, schema: z.ZodType<T>, what: string): Promise<T | Response> => {
    // a body that is not JSON is refused below as an invalid one, which is all it says
    const raw: unknown = await request.json().catch(() => undefined);
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : refused(`invalid ${what} body`, 400);
};

// A chat's settings for its widget; also the install probe, since every page load asks for them. The door checks no Origin
// on this route, so the probe hears a site that is not on the list too, the panel's most useful case.
const configOf = async (deps: DoorDeps, chat: Chat, verified: PublicRouteVerification, panel: () => Promise<string | undefined>): Promise<Response> => {
    const { origin } = verified;
    const allowed = origin !== undefined && chat.allowedOrigins.includes(origin);
    if (origin !== undefined) {
        deps.installs.record(chat.id, origin, allowed, deps.now());
    }
    if (!allowed) {
        return refused(`origin not allowed`, 403, { code: `origin` });
    }
    const config: WidgetConfig = { ...publicConfigOf(chat), panel: await panel() };
    return Response.json(config);
};

// The thread's ceiling, then the day's, in that order: the day is spent only by a message that gets through.
const ceilingRefusal = (chat: Chat, counted: number, overDaily: (chatId: string, max: number) => boolean): Response | undefined => {
    const perConversation = chat.config.conversationMessageMax;
    if (perConversation !== undefined && counted >= perConversation) {
        return refused(`this conversation has reached its message limit`, 429, { code: `limit` });
    }
    if (overDaily(chat.id, chat.config.dailyMessageMax ?? WEBCHAT_DAILY_MAX_DEFAULT)) {
        return refused(`this chat has reached today's limit, try again tomorrow`, 429, { code: `today` });
    }
    return undefined;
};

const factsOf = (visitor: VisitorIdentity, verified: PublicRouteVerification, key: string | undefined): VisitorFacts => ({
    name: visitor.verified?.name ?? visitor.verified?.email ?? visitor.displayName,
    displayName: visitor.displayName,
    verified: visitor.verified,
    member: visitor.member,
    network: verified.network,
    site: verified.origin,
    keyHash: key === undefined ? undefined : hashOf(key),
});

// The widget's stream: events as they come, for as long as it listens. What writes into it never waits on it.
const eventStream = (speaks: 2 | undefined, write: (send: (event: string) => void) => Promise<void>): Response => {
    const encoder = new TextEncoder();
    let open = true;
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            const send = (event: string): void => {
                if (open) {
                    controller.enqueue(encoder.encode(event));
                }
            };
            const close = (): void => {
                if (open) {
                    open = false;
                    controller.close();
                }
            };
            // not awaited: the response is answered while the agent is still at work
            void write(send)
                .catch(() => send(sseEvent(WEBCHAT_EVENT.error, noticeTo(`failed`, speaks))))
                .then(() => {
                    send(sseEvent(WEBCHAT_EVENT.done, ``));
                    close();
                });
        },
        cancel: () => {
            open = false;
        },
    });
    return new Response(body, { headers: { "content-type": `text/event-stream; charset=utf-8`, "cache-control": `no-cache` } });
};

// How the agent's answer ended, as the visitor reads it.
const endOf = ({ outcome, seq }: Answered, { chat, body: { speaks } }: Pick<Admitted, `chat` | `body`>): string => {
    const filed = seq === undefined ? `` : sseEvent(WEBCHAT_EVENT.seq, String(seq));
    switch (outcome) {
        case `approval`:
            return sseEvent(WEBCHAT_EVENT.pending, noticeTo(`approval`, speaks));
        case `failed`:
            return `${filed}${sseEvent(WEBCHAT_EVENT.error, noticeTo(`failed`, speaks))}`;
        case `taken`:
            return `${filed}${sseEvent(WEBCHAT_EVENT.pending, noticeTo(whoAnswers(chat, true), speaks))}`;
        case `answered`:
        case `nothing`:
            return filed;
    }
};

const whoAnswers = (chat: Chat, isPersons: boolean): `either` | `person` => (!isPersons && chat.config.agentAfterSeconds !== undefined ? `either` : `person`);

// What a message is filed on and by whom, once its gates let it through.
interface Admitted {
    readonly id: string;
    readonly chat: Chat;
    readonly body: Body;
    // The files it carries, kept from here on.
    readonly files: readonly VisitorFile[];
    // The conversation as it stands, and whether the message continues it.
    readonly thread: VisitorThread;
    readonly live: boolean;
    readonly facts: VisitorFacts;
}

const file = async (deps: DoorDeps, { id, body, files, live, thread, facts }: Admitted, dueAt?: number): Promise<VisitorThread | undefined> => {
    const { content, answers, nonce } = body;
    deps.writing.stop(id, `visitor`);
    const filed = await deps.visitors.change(id, (current) => {
        const next = visitorSaid(current ?? thread, live, facts, { text: content, files: [...files], answers, nonce }, deps.now());
        return dueAt === undefined ? next : { ...next, dueAt };
    });
    if (files.length > 0) {
        void makeRoom(deps).catch((error: Error) => deps.log(`room for visitors' files could not be made: ${error.message}`));
    }
    return filed;
};

// The oldest files go once more is kept than there is room for, each said on its message.
const makeRoom = async (deps: DoorDeps): Promise<void> => {
    const kept = (await deps.visitors.list()).flatMap(([id, thread]) => filesOf(thread).map((each) => ({ id, ...each })));
    let over = deps.files.over(kept.reduce((sum, each) => sum + each.file.size, 0));
    for (const { id, seq, file: each } of kept.toSorted((a, b) => a.at - b.at)) {
        if (over <= 0) {
            return;
        }
        over -= each.size;
        await deps.files.drop(id, each);
        await deps.visitors.change(id, (thread) => (thread === undefined ? undefined : fileGone(thread, seq, each.id)));
    }
};

// A message a person answers: the sandbox says whether it is taken, before anything of it is kept, and rings whoever runs it
// for the first one nobody has read. No agent starts, unless the chat gives it a time and nobody answers by then.
const forPerson = async (deps: DoorDeps, admitted: Admitted): Promise<Response> => {
    const { chat, id, live, facts, body, files } = admitted;
    const standing = live ? admitted.thread : undefined;
    const alreadyRung = standing !== undefined && waitsOnPerson(standing, chat.config) && standing.messages.some((message) => message.from === `visitor` && message.seq > standing.readSeq);
    const { thread } = admitted;
    const taken = await deps.heard(
        listenerMessageOf({
            automationId: chat.id,
            conversationId: thread.conversation,
            generation: thread.generation,
            visitor: { author: facts.name ?? `A visitor`, displayName: facts.displayName, verified: facts.verified, member: facts.member },
            network: facts.network,
            content: asText({ text: body.content, files: [...files] }),
            now: deps.now(),
        }),
        !alreadyRung,
    );
    if (!taken) {
        for (const each of files) {
            await deps.files.drop(id, each);
        }
        return eventStream(body.speaks, async (send) => send(sseEvent(WEBCHAT_EVENT.error, noticeTo(`failed`, body.speaks))));
    }
    const dueAt = agentDueAt(standing, chat.config, deps.now());
    const filed = await file(deps, admitted, dueAt);
    if (filed?.dueAt !== undefined) {
        deps.answering.promise(id, filed.dueAt);
    }
    return eventStream(body.speaks, async (send) => {
        send(sseEvent(WEBCHAT_EVENT.seq, String((filed?.nextSeq ?? 1) - 1)));
        send(sseEvent(WEBCHAT_EVENT.pending, noticeTo(whoAnswers(chat, standing?.holder === `person`), body.speaks)));
    });
};

// A message its agent answers, streamed back as it is written and filed whether or not the visitor stays for it.
const forAgent = async (deps: DoorDeps, admitted: Admitted): Promise<Response> => {
    const filed = await file(deps, admitted);
    return eventStream(admitted.body.speaks, async (send) => {
        send(sseEvent(WEBCHAT_EVENT.seq, String((filed?.nextSeq ?? 1) - 1)));
        const done = await deps.answering.answer(admitted.id, { delta: (text) => send(sseEvent(WEBCHAT_EVENT.delta, text)) });
        send(endOf(done, admitted));
    });
};

// A visitor writes in bursts; what is over one goes at the pace somebody types.
const BURST = 10;
const THEN_EVERY_MS = 5_000;
// Visitors answered at once. Past it a message waits in its visitor's page, which asks again by itself, rather than here,
// where each one more is an agent more on the owner's machine.
const RUNNING_MAX = 12;

interface Standing {
    readonly id: string;
    readonly thread: VisitorThread;
    readonly live: boolean;
}

// The conversation a call names, and whether it is this browser's to write in.
const standingOf = async (deps: DoorDeps, chat: Chat, { conversationId, key }: Pick<Body, `conversationId` | `key`>): Promise<Standing | Response> => {
    const id = outboxKeyOf(chat.id, conversationId);
    const thread = (await deps.visitors.get(id)) ?? (await deps.former(chat.id, conversationId, deps.now()));
    return isTheirs(thread, key)
        ? { id, thread, live: thread.counted > 0 && isLive(thread, chat.config, deps.now()) }
        : refused(`this conversation belongs to another browser, start a new one`, 409, { code: `other-browser` });
};

// One visitor's message: who is writing, the thread's check and ceilings, then whoever answers it.
const messageRoute = (deps: DoorDeps, bots: BotCheck) => {
    const overDaily = dailyLimits(deps.now);
    const paced = pace(BURST, THEN_EVERY_MS);
    return async (chat: Chat, request: Request, verified: PublicRouteVerification): Promise<Response> => {
        const body = await bodyOf(request, BodySchema, `message`);
        if (body instanceof Response) {
            return body;
        }
        const visitor = await visitorOf(deps.verifyIdToken, chat.config, body);
        if (visitor instanceof Response) {
            return visitor;
        }
        const standing = await standingOf(deps, chat, body);
        if (standing instanceof Response) {
            return standing;
        }
        const { id, thread, live } = standing;
        // Sent again over a connection that dropped before it said so: it is here, and its answer comes with the next poll.
        const before = body.nonce === undefined ? undefined : thread.messages.find((message) => message.from === `visitor` && message.nonce === body.nonce);
        if (before !== undefined) {
            return eventStream(body.speaks, async (send) => send(sseEvent(WEBCHAT_EVENT.seq, String(before.seq))));
        }
        const wait = paced.spend(id, deps.now());
        if (wait > 0) {
            return refused(`you are writing faster than this chat can take it, wait a moment`, 429, { code: `slow`, retryAfter: wait });
        }
        // A live thread already passed its check; a new one (or one past its time) clears it once, here.
        if (!live && !(await bots.passed(chat, id, body, verified))) {
            return refused(`bot check failed`, 403, { code: `bots` });
        }
        const isAgents = answererOf(live ? thread : undefined, chat.config) === `agent`;
        // One the agent is already at takes its visitor's next message into the same turn.
        if (isAgents && thread.answering !== true && deps.answering.running() >= RUNNING_MAX) {
            return refused(`this chat is busy, try again in a moment`, 429, { code: `busy`, retryAfter: 8 });
        }
        const over = ceilingRefusal(chat, live ? thread.counted : 0, overDaily);
        if (over !== undefined) {
            return over;
        }
        const files = await deps.files.claim(id, [...new Set(body.files)].slice(0, FILES_MAX));
        if (files === undefined) {
            return refused(`a file of this message did not arrive whole, add it again`, 409, { code: `gone` });
        }
        const admitted: Admitted = { id, chat, body, files, thread, live, facts: factsOf(visitor, verified, body.key) };
        return isAgents ? forAgent(deps, admitted) : forPerson(deps, admitted);
    };
};

// A file before its bytes: whose conversation it is for, and, where that is a new one, the same gates its first message has.
const uploadRoute = (deps: DoorDeps, bots: BotCheck) => {
    const paced = pace(FILES_MAX * 2, 2_000);
    return async (chat: Chat, request: Request, verified: PublicRouteVerification): Promise<Response> => {
        const body = await bodyOf(request, WidgetUploadSchema, `file`);
        if (body instanceof Response) {
            return body;
        }
        const standing = await standingOf(deps, chat, body);
        if (standing instanceof Response) {
            return standing;
        }
        const wait = paced.spend(standing.id, deps.now());
        if (wait > 0) {
            return refused(`too many files at once, wait a moment`, 429, { code: `slow`, retryAfter: wait });
        }
        if (!standing.live) {
            const visitor = await visitorOf(deps.verifyIdToken, chat.config, body);
            if (visitor instanceof Response) {
                return visitor;
            }
            if (!(await bots.passed(chat, standing.id, body, verified))) {
                return refused(`bot check failed`, 403, { code: `bots` });
            }
        }
        const begun = await deps.files.begin(standing.id, body, verified.network ?? verified.remoteIp ?? `?`);
        if (isRefused(begun)) {
            return Response.json(begun.refusal, { status: begun.status });
        }
        const answer: UploadBegun = begun;
        return Response.json(answer);
    };
};

// The last segment of a route that ends in one of its own (`*/part/*`, `*/file/*`).
const lastSegment = (url: URL): string => decodeURIComponent(url.pathname.split(`/`).at(-1) ?? ``);

// One part of a file. The file's id is what admits it: minted for whoever passed `*/upload`, and guessed by nobody.
const partRoute = async (deps: DoorDeps, request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const taken = await deps.files.append(lastSegment(url), Number(url.searchParams.get(`at`) ?? 0) || 0, new Uint8Array(await request.arrayBuffer()));
    if (isRefused(taken)) {
        return Response.json(taken.refusal, { status: taken.status });
    }
    const answer: PartTaken = taken;
    return Response.json(answer);
};

// The conversation a read names in its query, for the browser it belongs to; undefined for one nobody wrote in yet.
const readerOf = async (deps: DoorDeps, chat: Chat, { searchParams }: URL): Promise<{ readonly id: string; readonly key: string | undefined; readonly thread: VisitorThread | undefined } | Response> => {
    const conversation = WebchatConversationIdSchema.safeParse(searchParams.get(`conversation`));
    if (!conversation.success) {
        return refused(`conversation required`, 400);
    }
    const id = outboxKeyOf(chat.id, conversation.data);
    const key = WebchatThreadKeySchema.safeParse(searchParams.get(`visitor`)).data;
    const thread = await deps.visitors.get(id);
    return isTheirs(thread, key) ? { id, key, thread } : refused(`this conversation belongs to another browser`, 403, { code: `other-browser` });
};

const fileRoute = async (deps: DoorDeps, chat: Chat, request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const reader = await readerOf(deps, chat, url);
    if (reader instanceof Response) {
        return reader;
    }
    const wanted = lastSegment(url);
    // Only what a message of theirs carries, and only to the browser that has its key.
    const found = reader.key === undefined || reader.thread === undefined ? undefined : filesOf(reader.thread).find(({ file: each }) => each.id === wanted)?.file;
    return (found === undefined ? undefined : await deps.files.serve(reader.id, found, request)) ?? refused(`this file is no longer kept`, 404, { code: `gone` });
};

// What else a visitor does in their own conversation: a reaction, new words for a message nobody has answered, being at it.
const actRoute = async (deps: DoorDeps, chat: Chat, request: Request): Promise<Response> => {
    const body = await bodyOf(request, WidgetActSchema, `act`);
    if (body instanceof Response) {
        return body;
    }
    const id = outboxKeyOf(chat.id, body.conversationId);
    const thread = await deps.visitors.get(id);
    // Nothing to do it in, and a thread without a key is from a widget that could not ask.
    if (thread?.keyHash === undefined || !isTheirs(thread, body.key)) {
        return refused(`this conversation belongs to another browser`, 403, { code: `other-browser` });
    }
    const { act } = body;
    if (act.kind === `writing`) {
        deps.writing.say(id, `visitor`, deps.now());
        return Response.json({ ok: true });
    }
    const after = await deps.visitors.change(id, (current) =>
        current === undefined ? undefined : act.kind === `react` ? reacted(current, `visitor`, act) : reworded(current, `visitor`, act, deps.now()),
    );
    // New words come too late once somebody has answered the old ones; the page puts those back.
    return act.kind === `edit` && after?.messages.find((message) => message.seq === act.seq)?.text !== act.text
        ? refused(`this message was answered already`, 409, { code: `gone` })
        : Response.json({ ok: true });
};

// What the visitor's last message waits on, as their page says it: a person only where one answers this chat, since nobody
// promised one for a message its agent failed to answer.
const stateOf = (thread: VisitorThread, chat: Chat): WebchatPending[`state`] =>
    thread.answering === true ? `writing` : answererOf(thread, chat.config) === `person` && waitsOnPerson(thread, chat.config) ? `waiting` : undefined;

// A message as its visitor may see it.
const shownTo = ({ by: _unnamed, rev: _counted, ...message }: VisitorMessage): WidgetMessage => message;

// The conversation past the visitor's `after` cursor and what changed in it past their `rev`, for the browser it belongs to.
// Spends no check and starts nothing, so a thread nobody wrote to is simply empty.
const messagesOf = async (deps: DoorDeps, chat: Chat, request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // A count that is not a number reads as the start of the thread, which over-delivers at worst.
    const count = (name: string): number => Math.max(0, Number(url.searchParams.get(name) ?? 0) || 0);
    const after = count(`after`);
    const conversation = WebchatConversationIdSchema.safeParse(url.searchParams.get(`conversation`));
    if (conversation.success) {
        await deps.answering.takeOwed(outboxKeyOf(chat.id, conversation.data));
    }
    const reader = await readerOf(deps, chat, url);
    if (reader instanceof Response) {
        return reader;
    }
    const { id, key, thread } = reader;
    if (thread === undefined) {
        return Response.json(await deps.outbox.since(id, after, deps.now()));
    }
    // A widget from before it sent its key draws everything it is handed as the agent's; one from before it sent its `rev`
    // is told of no change, which it would draw as a message more.
    const since = url.searchParams.has(`rev`) ? count(`rev`) : undefined;
    const shown = thread.messages.filter((message) => (message.seq > after || (since !== undefined && (message.rev ?? 0) > since)) && (key !== undefined || message.from !== `visitor`));
    // Somebody has it once a person has read it or the agent was told.
    const read = Math.max(thread.readSeq, thread.toldSeq);
    const answer: WidgetPending = {
        replies: since === undefined ? shown.map(({ seq, at, text, from, files }) => ({ seq, at, text: asText({ text, files }), from })) : shown.map(shownTo),
        cursor: Math.max(after, thread.nextSeq - 1),
        state: stateOf(thread, chat),
        ...(since === undefined ? {} : { rev: thread.rev, read, ...(deps.writing.is(id, `team`, deps.now()) ? { typing: true as const } : {}) }),
    };
    return Response.json(answer);
};

/** The public routes' handler: what the daemon's door let through, by the declared route it landed on. */
export const doorRoutes = (deps: DoorDeps) => {
    const scripts = bundles(deps.extensionDir);
    const bots = botCheck(deps.verifyTurnstile, deps.log, deps.now);
    const message = messageRoute(deps, bots);
    const upload = uploadRoute(deps, bots);
    return async (request: Request, verified: PublicRouteVerification): Promise<Response | undefined> => {
        if (verified.route === `widget.js` || verified.route === `panel.js`) {
            return scripts.serve(verified.route, request);
        }
        const chat = verified.automationId === undefined ? undefined : await deps.chats.get(verified.automationId);
        if (chat === undefined) {
            return refused(`no web-chat automation with that id`, 404);
        }
        switch (verified.route) {
            case `*/config`:
                return configOf(deps, chat, verified, () => scripts.buildOf(`panel.js`));
            case `*/message`:
            case `*/proven`:
                return message(chat, request, verified);
            case `*/messages`:
                return messagesOf(deps, chat, request);
            case `*/upload`:
            case `*/upload-proven`:
                return upload(chat, request, verified);
            case `*/part/*`:
                return partRoute(deps, request);
            case `*/file/*`:
                return fileRoute(deps, chat, request);
            case `*/act`:
                return actRoute(deps, chat, request);
            default:
                return undefined;
        }
    };
};
