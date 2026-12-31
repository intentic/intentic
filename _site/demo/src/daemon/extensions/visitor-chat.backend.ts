import type { RawContext } from "@intentic/contract-serve";
import { automationsList } from "../../fixture/automations";
import { type DemoVisitor, visitorsAt } from "../../fixture/visitors";
import { demoQuiet } from "../../mode";
import { json } from "../../transport";

// The visitor-chat extension's backend namespace (its src/server/server.ts): the website's visitors as the Contacts page
// lists and answers them, and what its install panel reads through
// `api.backend` since the Visitor chat left the daemon (2026-11-26; the daemon's GET /webchat/{id}/installs until then):
// which sites have loaded a chat's widget, newest first, as the backend records each load. The marketing site on its
// allowlist, and in the loud recording a staging copy the allowlist refuses, which is the row that tells the owner what
// to add. A Visitor chat nobody has loaded reports no origins at all.
const VISITOR_CHAT = `/x/intentic.visitor-chat`;

const HOUR = 3_600_000;

const installsOf = (allowedOrigins: readonly string[]) => {
    const now = Date.now();
    const allowed = allowedOrigins.map((origin, index) => ({ origin, allowed: true, lastSeenAt: now - (index + 1) * 0.4 * HOUR, loads: 412 - index * 97 }));
    return demoQuiet() ? allowed : [{ origin: `https://staging.acme.example`, allowed: false, lastSeenAt: now - 0.2 * HOUR, loads: 3 }, ...allowed];
};

let visitors: DemoVisitor[] | undefined;
const current = (): DemoVisitor[] => {
    const now = Date.now();
    // One whose time ran out has the agent's answer, as the backend's own clock gives it.
    visitors = (visitors ?? visitorsAt(now)).map((visitor) => (visitor.agentAt === undefined || visitor.agentAt > now ? visitor : answered(visitor, { from: `agent`, text: AGENT_SAYS }, now)));
    return visitors;
};

const AGENT_SAYS = `Yes: orders over 50 euro ship free in the EU, and Poland takes two to three days.`;

const answered = ({ agentAt: _over, ...visitor }: DemoVisitor, said: Pick<DemoVisitor[`messages`][number], `from` | `text` | `by`>, now: number): DemoVisitor => ({
    ...visitor,
    lastAt: now,
    last: said,
    answers: said.from === `agent` ? `agent` : `person`,
    held: true,
    waiting: false,
    unread: 0,
    messages: [...visitor.messages, { seq: visitor.messages.length + 1, at: now, ...said }],
});

const pressed = (visitor: DemoVisitor, verb: string, text: string): DemoVisitor => {
    const { agentAt: _over, ...rest } = visitor;
    switch (verb) {
        case `reply`:
            return answered(visitor, { from: `person`, text, by: `Alex` }, Date.now());
        case `take`:
            return { ...rest, held: true, answers: `person` };
        case `hand`:
            return visitor.waiting ? answered(visitor, { from: `agent`, text: AGENT_SAYS }, Date.now()) : { ...rest, held: true, answers: `agent` };
        default:
            return { ...visitor, unread: 0 };
    }
};

const press = async (id: string, verb: string, { request }: RawContext): Promise<Response> => {
    // SAFETY: the view under it sends a reply's text and nothing else.
    const { text = `` } = (await request.json()) as { readonly text?: string };
    visitors = current().map((visitor) => (visitor.id === id ? pressed(visitor, verb, text) : visitor));
    return chatOf(id);
};
const chatOf = (id: string): Response => {
    const chat = current().find((visitor) => visitor.id === id);
    return chat === undefined ? json({ error: `this chat is no longer kept` }, 404) : json(chat);
};
const listOf = (): Response => json({ visitors: current().map(({ messages: _read, conversationId: _of, ...summary }) => summary).toSorted((left, right) => right.lastAt - left.lastAt) });

// The demo's routes are exact paths and its visitors are known before anything is read: a route per visitor and press, the
// id percent-encoded as the view sends it.
const visitorRoutes: Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>> = Object.fromEntries(
    visitorsAt(0).flatMap(({ id }) => {
        const path = `${VISITOR_CHAT}/visitors/${encodeURIComponent(id)}`;
        return [
            [`GET ${path}`, () => chatOf(id)],
            [
                `DELETE ${path}`,
                () => {
                    visitors = current().filter((visitor) => visitor.id !== id);
                    return json({ ok: true });
                },
            ],
            ...[`reply`, `take`, `hand`, `read`].map((verb) => [`POST ${path}/${verb}`, (context: RawContext) => press(id, verb, context)] as const),
        ];
    }),
);

// One read per Visitor chat in the fixture, by the path the panel asks for.
export const visitorChatBackend: Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>> = {
    [`GET ${VISITOR_CHAT}/visitors`]: listOf,
    ...visitorRoutes,
    ...Object.fromEntries(
        automationsList(Date.now()).flatMap(({ id, trigger }) => {
            if (trigger.kind !== `listener` || trigger.provider !== `webchat`) {
                return [];
            }
            const origins = trigger.allowedOrigins ?? [];
            return [[`GET ${VISITOR_CHAT}/installs/${encodeURIComponent(id)}`, (): Response => json({ origins: installsOf(origins) })]];
        }),
    ),
};
