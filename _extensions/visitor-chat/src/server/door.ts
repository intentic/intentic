import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PublicRouteVerification } from "@intentic/extension-api";
import {
    WEBCHAT_DAILY_MAX_DEFAULT,
    WebchatConversationIdSchema,
    type WebchatMessage,
    WebchatMessageSchema,
    type WebchatPending,
    WebchatThreadKeySchema,
} from "@intentic/sandbox-contract/schemas/automations";
import type { Chat, Chats } from "./chats.js";
import { resolveVisitor, SignInRequired, type VerifyIdToken, type VisitorIdentity } from "./identity.js";
import type { InstallsStore } from "./installs.js";
import { type Outbox, outboxKeyOf } from "./outbox.js";
import { publicConfigOf, usableAntiBot } from "./public-config.js";
import type { FormerThreads } from "./threads.js";
import type { TurnstileVerify } from "./turnstile.js";
import { type Answered, agentDueAt, type Answering } from "./visitors/answering.js";
import type { VisitorsStore } from "./visitors/store.js";
import { answererOf, isLive, type VisitorFacts, type VisitorThread, visitorSaid, waitsOnPerson } from "./visitors/thread.js";
import { listenerMessageOf, PENDING_NOTICE, sseEvent, VISITOR_FAILURE, WEBCHAT_EVENT } from "./wake.js";

// THE PUBLIC ROUTES (2026-11-26, the daemon's webchat/webchat.routes.ts until then): the widget's script, a chat's
// settings for it, a visitor's message with its answer streamed back, and their conversation as it is kept here
// (visitors/), which a reloaded page draws and the widget polls for what was written after that stream closed, served at this extension's public door (/door/intentic.visitor-chat/…, the manifest's
// `contributes.publicRoutes`). Only a call the daemon's own protections passed reaches here: the chat exists, listens on
// this extension's source and is on; a message's or a poll's browser Origin is on the chat's allowed sites; the caller's
// minute and the body's size; on `*/proven` a solved proof of work. What is left is the chat's own policy, cheapest
// refusal first: who may write (its sign-in), whose thread it is, the bot check once per thread, the thread's and the day's
// ceilings; then who answers (visitors/answering.ts): its agent at once, or a person, with nothing started.

export interface DoorDeps {
    readonly chats: Chats;
    readonly visitors: VisitorsStore;
    readonly former: FormerThreads;
    readonly answering: Answering;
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

// One shape for every refusal, which the widget shows the visitor as it is.
const refused = (error: string, status: number): Response => Response.json({ error }, { status });

// The widget's bundle, read once and kept; a failed read is not kept, so a checkout built later heals by itself.
const widgetServer = (extensionDir: string) => {
    let cached: { readonly body: string; readonly etag: string } | undefined;
    return async (request: Request): Promise<Response> => {
        try {
            if (cached === undefined) {
                const body = await readFile(join(extensionDir, `dist`, `widget.js`), `utf8`);
                cached = { body, etag: `"${createHash(`sha256`).update(body).digest(`hex`).slice(0, 32)}"` };
            }
        } catch {
            // JS, not a 404, so the site's console says what is wrong; never a throw, since this must not break the page.
            return new Response(`console.error("[intentic] the Visitor chat widget bundle is missing from this sandbox");`, {
                status: 500,
                headers: { "content-type": `application/javascript; charset=utf-8` },
            });
        }
        // Revalidated on every load: the URL carries no version, so a long max-age would pin visitors to a stale widget.
        const headers = { "cache-control": `no-cache`, etag: cached.etag };
        if (request.headers.get(`if-none-match`) === cached.etag) {
            return new Response(null, { status: 304, headers });
        }
        return new Response(cached.body, { headers: { ...headers, "content-type": `application/javascript; charset=utf-8` } });
    };
};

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

// The body as the message route takes it, or the answer refusing it.
const messageOf = async (request: Request): Promise<WebchatMessage | Response> => {
    // a body that is not JSON is refused below as an invalid message, which is all it says
    const raw: unknown = await request.json().catch(() => undefined);
    const parsed = WebchatMessageSchema.safeParse(raw);
    return parsed.success ? parsed.data : refused(`invalid message body`, 400);
};

// A chat's settings for its widget; also the install probe, since every page load asks for them. The door checks no Origin
// on this route, so the probe hears a site that is not on the list too, the panel's most useful case.
const configOf = (deps: DoorDeps, chat: Chat, verified: PublicRouteVerification): Response => {
    const { origin } = verified;
    const allowed = origin !== undefined && chat.allowedOrigins.includes(origin);
    if (origin !== undefined) {
        deps.installs.record(chat.id, origin, allowed, deps.now());
    }
    return allowed ? Response.json(publicConfigOf(chat)) : refused(`origin not allowed`, 403);
};

// Whether a thread's first message clears the chat's bot check: a proof of work the door verified, signed to this very
// thread, or a Turnstile token Cloudflare accepts for the chat's own site.
const botCheckPassed = async (deps: DoorDeps, chat: Chat, body: WebchatMessage, verified: PublicRouteVerification): Promise<boolean> => {
    switch (usableAntiBot(chat.config)) {
        case `off`:
            return true;
        case `pow`:
            return verified.proofOfWork?.caller === body.conversationId;
        case `turnstile`: {
            const secret = chat.config.turnstileSecret;
            if (body.turnstileToken === undefined || secret === undefined) {
                return false;
            }
            return deps.verifyTurnstile(secret, body.turnstileToken, verified.remoteIp).catch((error: Error) => {
                // Cloudflare not answering is no proof the visitor is a person: refused, and said for the owner.
                deps.log(`a visitor's Turnstile check did not answer: ${error.message}`);
                return false;
            });
        }
    }
};

// The thread's ceiling, then the day's, in that order: the day is spent only by a message that gets through.
const ceilingRefusal = (chat: Chat, counted: number, overDaily: (chatId: string, max: number) => boolean): Response | undefined => {
    const perConversation = chat.config.conversationMessageMax;
    if (perConversation !== undefined && counted >= perConversation) {
        return refused(`this conversation has reached its message limit`, 429);
    }
    if (overDaily(chat.id, chat.config.dailyMessageMax ?? WEBCHAT_DAILY_MAX_DEFAULT)) {
        return refused(`this chat has reached today's limit, try again tomorrow`, 429);
    }
    return undefined;
};

const visitorOf = async (deps: DoorDeps, chat: Chat, body: WebchatMessage): Promise<VisitorIdentity | Response> => {
    try {
        return await resolveVisitor(deps.verifyIdToken, chat.config, body);
    } catch (error) {
        if (error instanceof SignInRequired) {
            return refused(`sign in to continue`, 401);
        }
        throw error;
    }
};

// Whether this browser is the one the thread belongs to: the first key it was written with, and nobody's until there is one.
const hashOf = (key: string): string => createHash(`sha256`).update(key).digest(`hex`);
const isTheirs = (thread: VisitorThread | undefined, key: string | undefined): boolean =>
    thread?.keyHash === undefined || (key !== undefined && timingSafeEqual(Buffer.from(thread.keyHash), Buffer.from(hashOf(key))));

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
const eventStream = (write: (send: (event: string) => void) => Promise<void>): Response => {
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
                .catch(() => send(sseEvent(WEBCHAT_EVENT.error, VISITOR_FAILURE)))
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
const endOf = ({ outcome, seq }: Answered, chat: Chat): string => {
    const filed = seq === undefined ? `` : sseEvent(WEBCHAT_EVENT.seq, String(seq));
    switch (outcome) {
        case `approval`:
            return sseEvent(WEBCHAT_EVENT.pending, PENDING_NOTICE.approval);
        case `failed`:
            return `${filed}${sseEvent(WEBCHAT_EVENT.error, VISITOR_FAILURE)}`;
        case `taken`:
            return `${filed}${sseEvent(WEBCHAT_EVENT.pending, noticeOf(chat, true))}`;
        case `answered`:
        case `nothing`:
            return filed;
    }
};

const noticeOf = (chat: Chat, isPersons: boolean): string => (!isPersons && chat.config.agentAfterSeconds !== undefined ? PENDING_NOTICE.either : PENDING_NOTICE.person);

// What a message is filed on and by whom, once its gates let it through.
interface Admitted {
    readonly id: string;
    readonly chat: Chat;
    readonly body: WebchatMessage;
    // The conversation as it stands, and whether the message continues it.
    readonly thread: VisitorThread;
    readonly live: boolean;
    readonly facts: VisitorFacts;
}

const file = async (deps: DoorDeps, { id, body, live, thread, facts }: Admitted, dueAt?: number): Promise<VisitorThread | undefined> =>
    deps.visitors.change(id, (current) => {
        const filed = visitorSaid(current ?? thread, live, facts, body.content, deps.now());
        return dueAt === undefined ? filed : { ...filed, dueAt };
    });

// A message a person answers: the sandbox says whether it is taken, before anything of it is kept, and rings whoever runs it
// for the first one nobody has read. No agent starts, unless the chat gives it a time and nobody answers by then.
const forPerson = async (deps: DoorDeps, admitted: Admitted): Promise<Response> => {
    const { chat, id, live, facts } = admitted;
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
            content: admitted.body.content,
            now: deps.now(),
        }),
        !alreadyRung,
    );
    if (!taken) {
        return eventStream(async (send) => send(sseEvent(WEBCHAT_EVENT.error, VISITOR_FAILURE)));
    }
    const dueAt = agentDueAt(standing, chat.config, deps.now());
    const filed = await file(deps, admitted, dueAt);
    if (filed?.dueAt !== undefined) {
        deps.answering.promise(id, filed.dueAt);
    }
    return eventStream(async (send) => {
        send(sseEvent(WEBCHAT_EVENT.seq, String((filed?.nextSeq ?? 1) - 1)));
        send(sseEvent(WEBCHAT_EVENT.pending, noticeOf(chat, standing?.holder === `person`)));
    });
};

// A message its agent answers, streamed back as it is written and filed whether or not the visitor stays for it.
const forAgent = async (deps: DoorDeps, admitted: Admitted): Promise<Response> => {
    const filed = await file(deps, admitted);
    return eventStream(async (send) => {
        send(sseEvent(WEBCHAT_EVENT.seq, String((filed?.nextSeq ?? 1) - 1)));
        const done = await deps.answering.answer(admitted.id, { delta: (text) => send(sseEvent(WEBCHAT_EVENT.delta, text)) });
        send(endOf(done, admitted.chat));
    });
};

// One visitor's message: who is writing, the thread's check and ceilings, then whoever answers it.
const messageRoute =
    (deps: DoorDeps, overDaily: (chatId: string, max: number) => boolean) =>
    async (chat: Chat, request: Request, verified: PublicRouteVerification): Promise<Response> => {
        const body = await messageOf(request);
        if (body instanceof Response) {
            return body;
        }
        const visitor = await visitorOf(deps, chat, body);
        if (visitor instanceof Response) {
            return visitor;
        }
        const now = deps.now();
        const id = outboxKeyOf(chat.id, body.conversationId);
        const thread = (await deps.visitors.get(id)) ?? (await deps.former(chat.id, body.conversationId, now));
        if (!isTheirs(thread, body.key)) {
            return refused(`this conversation belongs to another browser, start a new one`, 409);
        }
        const live = thread.counted > 0 && isLive(thread, chat.config, now);
        // A live thread already passed its check; a new one (or one past its time) clears it once, here.
        if (!live && !(await botCheckPassed(deps, chat, body, verified))) {
            return refused(`bot check failed`, 403);
        }
        const over = ceilingRefusal(chat, live ? thread.counted : 0, overDaily);
        if (over !== undefined) {
            return over;
        }
        const admitted: Admitted = { id, chat, body, thread, live, facts: factsOf(visitor, verified, body.key) };
        return answererOf(live ? thread : undefined, chat.config) === `person` ? forPerson(deps, admitted) : forAgent(deps, admitted);
    };

// What the visitor's last message waits on, as their page says it: a person only where one answers this chat, since nobody
// promised one for a message its agent failed to answer.
const stateOf = (thread: VisitorThread, chat: Chat): WebchatPending[`state`] =>
    thread.answering === true ? `writing` : answererOf(thread, chat.config) === `person` && waitsOnPerson(thread, chat.config) ? `waiting` : undefined;

// The conversation past the visitor's `after` cursor, for the browser it belongs to. Spends no check and starts nothing, so
// a thread nobody wrote to is simply empty.
const messagesOf = async (deps: DoorDeps, chat: Chat, request: Request): Promise<Response> => {
    const { searchParams } = new URL(request.url);
    const conversation = WebchatConversationIdSchema.safeParse(searchParams.get(`conversation`));
    if (!conversation.success) {
        return refused(`conversation required`, 400);
    }
    // A cursor that is not a number reads as the start of the thread, which over-delivers at worst.
    const after = Math.max(0, Number(searchParams.get(`after`) ?? 0) || 0);
    const id = outboxKeyOf(chat.id, conversation.data);
    await deps.answering.takeOwed(id);
    const thread = await deps.visitors.get(id);
    if (thread === undefined) {
        return Response.json(await deps.outbox.since(id, after, deps.now()));
    }
    const key = WebchatThreadKeySchema.safeParse(searchParams.get(`visitor`)).data;
    if (!isTheirs(thread, key)) {
        return refused(`this conversation belongs to another browser`, 403);
    }
    // A widget from before it sent its key draws everything it is handed as the agent's.
    const shown = thread.messages.filter((message) => message.seq > after && (key !== undefined || message.from !== `visitor`));
    const answer: WebchatPending = {
        replies: shown.map(({ seq, at, text, from }) => ({ seq, at, text, from })),
        cursor: Math.max(after, thread.nextSeq - 1),
        state: stateOf(thread, chat),
    };
    return Response.json(answer);
};

/** The public routes' handler: what the daemon's door let through, by the declared route it landed on. */
export const doorRoutes = (deps: DoorDeps) => {
    const widget = widgetServer(deps.extensionDir);
    const message = messageRoute(deps, dailyLimits(deps.now));
    return async (request: Request, verified: PublicRouteVerification): Promise<Response | undefined> => {
        if (verified.route === `widget.js`) {
            return widget(request);
        }
        const chat = verified.automationId === undefined ? undefined : await deps.chats.get(verified.automationId);
        if (chat === undefined) {
            return refused(`no web-chat automation with that id`, 404);
        }
        switch (verified.route) {
            case `*/config`:
                return configOf(deps, chat, verified);
            case `*/message`:
            case `*/proven`:
                return message(chat, request, verified);
            case `*/messages`:
                return messagesOf(deps, chat, request);
            default:
                return undefined;
        }
    };
};
