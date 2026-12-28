import { type Need, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import {
    type AskSources,
    type ChildStanding,
    dockedBody,
    pendingAsksReader,
    waitKindOf,
} from "../../../../../models/conversations/panel/pendingAsks";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { everyOf } from "../../../../../models/conversations/transcript/transcriptScan";

// Everything a chat waits on a person for, as the dock above its composer lists it: every ask, oldest first, so the first
// thing asked is the first thing shown and the count is all of them. The bar it replaced named only the newest card.

const needOf = (id: string, subject: Need[`subject`], extra: Partial<Need> = {}): Need =>
    NeedSchema.parse({ id, conversationId: `c1`, subject, title: `The ${id} need`, status: `open`, createdAt: 1, updatedAt: 1, ...extra });
const SECRET = needOf(`n1`, { kind: `secret`, name: `NPM_TOKEN`, where: `the publish step` });
const TOOL = needOf(`n2`, { kind: `environment`, tool: `ffmpeg`, steps: `RUN apt-get install -y ffmpeg` }, { createdAt: 5 });
// A gate's ask, kept as a need whose card a row draws under its id.
const GATE = needOf(
    `need-g1`,
    {
        kind: `asked`,
        gate: `command`,
        source: `posture`,
        standing: `any`,
        key: `k1`,
        words: { doing: `running this`, notYet: `It has not run yet`, again: `Run it again.`, declinedSo: `it did not run` },
        card: { kind: `permission`, requestId: ``, toolName: `Bash`, displayName: `Delete the old builds` },
    },
    { createdAt: 3 },
);

const asksOf = (messages: readonly ChatMessage[], sources: Partial<AskSources> = {}) =>
    pendingAsksReader()(messages, { ended: false, needs: [], needById: () => undefined, callers: [], elsewhere: { needs: [], chats: [] }, waitsOn: undefined, ...sources });
const keys = (messages: readonly ChatMessage[], sources?: Partial<AskSources>): string =>
    asksOf(messages, sources)
        .map((ask) => ask.key)
        .join(` `);

const question = (header: string, text: string) => ({ header, question: text, multiSelect: false, options: [{ label: `MIT`, description: `` }] });
const card = (id: number, asked: Partial<ChatMessage>): ChatMessage => ({ id, role: `assistant`, text: ``, ...asked });
const gateRow = (status: `pending` | `allowed`): ChatMessage => card(9, { permission: { requestId: GATE.id, toolName: `Bash`, status } });
const ROWS: ChatMessage[] = [
    card(1, { plan: { requestId: `p0`, text: `# Old plan`, status: `approved` } }),
    card(2, { permission: { requestId: `r1`, toolName: `Bash`, displayName: `Run a command`, status: `pending` } }),
    { id: 3, role: `notice`, text: ``, need: SECRET },
    card(4, { question: { requestId: `q1`, questions: [question(``, `Which licence?`)], status: `pending` } }),
];

// A need's row reads as its card does: live where the store holds it, else as the row recorded it.
it.each<[string, readonly ChatMessage[], Partial<AskSources>, string]>([
    [`every pending card and open need, in the order asked`, ROWS, { needs: [SECRET] }, `card:r1 need:n1 card:q1`],
    [`a need the store no longer holds, as its row recorded it`, ROWS, {}, `card:r1 need:n1 card:q1`],
    [`not one the store says was answered`, ROWS, { needById: () => needOf(`n1`, SECRET.subject, { status: `met` }) }, `card:r1 card:q1`],
    [
        `the open needs with no row here, after the transcript's, in the order raised`,
        ROWS.slice(0, 2),
        { needs: [TOOL, SECRET] },
        `card:r1 need:n1 need:n2`,
    ],
    [`a gate's ask with no row here, as the card it is drawn as`, ROWS.slice(0, 2), { needs: [TOOL, GATE, SECRET] }, `card:r1 need:n1 card:need-g1 need:n2`],
    [`one drawn here once`, [gateRow(`pending`)], { needs: [GATE] }, `card:need-g1`],
    [`not one answered here that its need has not heard of yet`, [gateRow(`allowed`)], { needs: [GATE] }, ``],
    [`nor one of a turn a person ended`, [], { needs: [GATE], ended: true }, ``],
    [`only the needs of a turn a person ended, which outlive it`, ROWS, { ended: true, needs: [SECRET] }, `need:n1`],
    [`the agents list's word until a card is drawn`, [], { waitsOn: `question` }, `undrawn`],
    [`not over a drawn card`, ROWS, { waitsOn: `question` }, `card:r1 need:n1 card:q1`],
    [`nor for a turn a person ended`, [], { waitsOn: `question`, ended: true }, ``],
])(`lists %s`, (_name, messages, sources, expected) => {
    expect(keys(messages, sources)).toBe(expected);
});

// Who calls is the board's to say (places.test.ts callersUnder); listed here is every one of them, whatever it stopped on.
it(`lists whoever calls through this chat, a need or a stop as much as a card`, () => {
    const caller = (id: string, over: Partial<ChildStanding>): ChildStanding => ({ id, title: `Child ${id}`, status: `idle`, attention: NO_ATTENTION, ...over });
    const callers = [
        caller(`k1`, { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } }),
        caller(`k2`, { attention: { ...NO_ATTENTION, need: true } }),
        caller(`k3`, { status: `error`, failureCode: `sandbox-memory-low` }),
    ];
    expect(asksOf([], { callers }).map(({ key, label, ...ask }) => [key, label, ask.source === `child` ? ask.kind : undefined])).toEqual([
        [`child:k1`, `Child k1`, `permission`],
        [`child:k2`, `Child k2`, `other`],
        [`child:k3`, `Child k3`, `other`],
    ]);
});

// A reply asking the reader to answer another chat's card: until 2026-12-28 that was words of its own beside a Done, with
// the card a chat away, and stayed there once the card was answered.
it(`ends with the cards of other chats its reply asked for: the need itself, or the way to the chat, and neither once answered`, () => {
    const [gate, met] = [needOf(`n7`, TOOL.subject, { conversationId: `c7` }), needOf(`n8`, TOOL.subject, { conversationId: `c8`, status: `met` })];
    const other: ChildStanding = { id: `c9`, title: `Clean up`, status: `idle`, attention: NO_ATTENTION };
    const asks = asksOf(ROWS, { needs: [SECRET], elsewhere: { needs: [gate, met, SECRET], chats: [other] } });
    expect(asks.map(({ key }) => key)).toEqual([`card:r1`, `need:n1`, `card:q1`, `need:n7`, `child:c9`]);
    expect(asks.at(-1)).toMatchObject({ kind: `permission`, label: `Clean up`, icon: `comments` });
});

it(`names a gate's ask with no row here as its card would, and docks its whole card`, () => {
    const [ask] = asksOf([], { needs: [GATE] });
    expect(ask).toMatchObject({ source: `card`, kind: `permission`, requestId: GATE.id, label: `Delete the old builds`, message: { permission: { status: `pending` } } });
    expect(ask === undefined ? undefined : dockedBody(ask)).toBe(true);
});

it(`names each ask by the few words a person would use, and docks every card but a plan's`, () => {
    const asks = asksOf([
        card(1, {
            question: {
                requestId: `q2`,
                questions: [question(`Licence`, `Which licence?`), question(`Scope`, `Which packages?`)],
                status: `pending`,
            },
        }),
        card(2, {
            permission: {
                requestId: `r2`,
                toolName: `mcp__subagents__spawn`,
                displayName: `Start it`,
                status: `pending`,
                child: {
                    move: `spawn`,
                    task: `Fix the ps1 kit`,
                    provider: `claude`,
                    model: `claude-opus-5-5`,
                },
            },
        }),
        card(3, { plan: { requestId: `p1`, text: `# Ship the importer\n\nSteps.`, status: `pending` } }),
        { id: 4, role: `notice`, text: ``, need: SECRET },
        card(5, {
            cardOffer: {
                requestId: `c1`,
                status: `pending`,
                offer: {
                    merchantUrl: `https://shop.example.com/checkout`,
                    merchantHost: `shop.example.com`,
                    rail: `link`,
                    amount: `23.40`,
                    amountMinor: 2340,
                    currency: `eur`,
                    limit: `24.57`,
                },
            },
        }),
    ]);
    expect(asks.map((ask) => [ask.label, dockedBody(ask)])).toEqual([
        [`Licence · Scope`, true],
        // A child start by the child it starts, never its button's words.
        [`Fix the ps1 kit`, true],
        // A plan is read in the transcript; the dock carries its answers.
        [`Ship the importer`, false],
        [`NPM_TOKEN`, true],
        // A card purchase by what it approves and the shop it is bound to.
        [`23.40 EUR · shop.example.com`, true],
    ]);
});

it(`ranks what the agents list says a chat waits on as the board does`, () => {
    expect(waitKindOf({ status: `awaiting`, attention: { ...NO_ATTENTION, plan: true, question: true } })).toBe(`plan`);
    expect(waitKindOf({ status: `awaiting`, attention: NO_ATTENTION })).toBe(`other`);
    expect(waitKindOf({ status: `idle`, attention: NO_ATTENTION })).toBeUndefined();
});

it(`reads only the rows a streamed frame changed, and hands back the same list while nothing it found did`, () => {
    const pick = jest.fn((row: { readonly found?: string }) => row.found);
    const read = everyOf(pick);
    const [first, second] = [{ found: `a` }, {}];
    expect(read([first, second, { found: `b` }])).toEqual([`a`, `b`]);
    pick.mockClear();
    const found = read([first, second, {}]);
    expect([found, pick.mock.calls.length]).toEqual([[`a`], 1]);
    expect(read([first, second, {}, {}])).toBe(found);
});
