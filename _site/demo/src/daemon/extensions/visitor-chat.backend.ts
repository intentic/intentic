import type { RawContext } from "@intentic/contract-serve";
import { automationsList } from "../../fixture/automations";
import { DEMO_LOG, DEMO_LOG_TEXT, DEMO_PHOTO, type DemoVisitor, type DemoVisitorMessage, visitorsAt } from "../../fixture/visitors";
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

const answered = ({ agentAt: _over, ...visitor }: DemoVisitor, said: Omit<DemoVisitorMessage, `seq` | `at`>, now: number): DemoVisitor => ({
    ...visitor,
    lastAt: now,
    last: { from: said.from, text: said.text, files: said.files?.length },
    answers: said.from === `agent` ? `agent` : `person`,
    held: true,
    waiting: false,
    unread: 0,
    messages: [...visitor.messages, { seq: visitor.messages.length + 1, at: now, ...said }],
});

/** What a press carries: a reply's words, files and what it answers, a reaction, or new words. */
interface Pressed {
    readonly text?: string;
    readonly files?: readonly string[];
    readonly answers?: number;
    readonly seq?: number;
    readonly emoji?: string;
    readonly on?: boolean;
}
// What was put down for a reply in this tab, by the id it was given: one of these, since the routes below are named before
// anything is sent.
const FILE_IDS = Array.from({ length: 24 }, (_, index) => String(index).padStart(32, `0`));
const put = new Map<string, { readonly about: NonNullable<DemoVisitorMessage[`files`]>[number]; readonly bytes: Blob }>();

const changed = (visitor: DemoVisitor, seq: number | undefined, change: (message: DemoVisitorMessage) => DemoVisitorMessage): DemoVisitor => ({
    ...visitor,
    messages: visitor.messages.map((message) => (message.seq === seq ? change(message) : message)),
});
const pressed = (visitor: DemoVisitor, verb: string, { text = ``, files = [], answers, seq, emoji = ``, on = false }: Pressed): DemoVisitor => {
    const { agentAt: _over, ...rest } = visitor;
    switch (verb) {
        case `reply`: {
            const sent = files.flatMap((file) => put.get(file)?.about ?? []);
            return answered(visitor, { from: `person`, text, by: `Alex`, answers, files: sent.length === 0 ? undefined : sent }, Date.now());
        }
        case `react`:
            return changed(visitor, seq, (message) => {
                const team = (message.reactions?.team ?? []).filter((worn) => worn !== emoji);
                return { ...message, reactions: { ...message.reactions, team: on ? [...team, emoji] : team } };
            });
        case `edit`:
            return changed(visitor, seq, (message) => ({ ...message, text, edited: Date.now() }));
        case `take`:
            return { ...rest, held: true, answers: `person` };
        case `hand`:
            return visitor.waiting ? answered(visitor, { from: `agent`, text: AGENT_SAYS }, Date.now()) : { ...rest, held: true, answers: `agent` };
        default:
            return { ...visitor, unread: 0 };
    }
};

const press = async (id: string, verb: string, { request }: RawContext): Promise<Response> => {
    // SAFETY: the view under it sends these and nothing else.
    const body = (await request.json()) as Pressed;
    visitors = current().map((visitor) => (visitor.id === id ? pressed(visitor, verb, body) : visitor));
    return chatOf(id);
};

// The mug, painted: a demo carries no photograph of its own.
const photo = async (): Promise<Blob> => {
    const { width, height, type } = DEMO_PHOTO;
    const canvas = new OffscreenCanvas(width, height);
    const pen = canvas.getContext(`2d`);
    if (pen !== null) {
        const table = pen.createLinearGradient(0, 0, 0, height);
        table.addColorStop(0, `#cdbfae`);
        table.addColorStop(1, `#8f7a63`);
        pen.fillStyle = table;
        pen.fillRect(0, 0, width, height);
        pen.lineWidth = 34;
        pen.strokeStyle = `#e9e4da`;
        pen.beginPath();
        pen.arc(470, 290, 74, -1.4, 1.4);
        pen.stroke();
        const glaze = pen.createLinearGradient(220, 0, 480, 0);
        glaze.addColorStop(0, `#f6f2ea`);
        glaze.addColorStop(1, `#cfc7b8`);
        pen.fillStyle = glaze;
        pen.beginPath();
        pen.roundRect(220, 150, 260, 290, [10, 10, 46, 46]);
        pen.fill();
        pen.fillStyle = `#5b4632`;
        pen.beginPath();
        pen.ellipse(350, 152, 130, 26, 0, 0, Math.PI * 2);
        pen.fill();
        // The chip in its rim.
        pen.fillStyle = `#a9927a`;
        pen.beginPath();
        pen.moveTo(276, 168);
        pen.lineTo(300, 204);
        pen.lineTo(322, 176);
        pen.closePath();
        pen.fill();
    }
    return canvas.convertToBlob({ type, quality: 0.82 });
};
const upload = async (request: Request): Promise<Response> => {
    const about = new URL(request.url).searchParams;
    const id = FILE_IDS[put.size % FILE_IDS.length] ?? ``;
    const [name, type, size, width, height] = [`name`, `type`, `size`, `width`, `height`].map((key) => about.get(key) ?? ``);
    put.set(id, { about: { id, name: name || `file`, type: type ?? ``, size: Number(size), ...(width && height ? { width: Number(width), height: Number(height) } : {}) }, bytes: await request.blob() });
    return json({ id });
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
            [`GET ${path}/live`, () => json({ writing: false })],
            [`POST ${path}/writing`, () => json({ writing: false })],
            [`POST ${path}/files`, ({ request }: RawContext) => upload(request)],
            [`GET ${path}/files/${DEMO_PHOTO.id}`, async () => new Response(await photo())],
            [`GET ${path}/files/${DEMO_LOG.id}`, () => new Response(DEMO_LOG_TEXT)],
            ...FILE_IDS.map((file) => [`GET ${path}/files/${file}`, () => new Response(put.get(file)?.bytes)] as const),
            ...[`reply`, `react`, `edit`, `take`, `hand`, `read`].map((verb) => [`POST ${path}/${verb}`, (context: RawContext) => press(id, verb, context)] as const),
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
