/* THE SHOP'S WEBSITE VISITORS, as the visitor-chat extension keeps them: one who waits while the agent's clock runs, one a
   person answers, and one the agent did. The marketing site's chat (fixture/automations.ts `visitor-chat`) is answered by a
   person first. */

interface DemoVisitorMessage {
    readonly seq: number;
    readonly at: number;
    readonly from: `visitor` | `agent` | `person`;
    readonly text: string;
    readonly by?: string | undefined;
}

// The extension's own wire shape (its src/wire.ts VisitorChatSchema), which parses what the demo answers.
export interface DemoVisitor {
    readonly id: string;
    readonly chat: string;
    readonly name?: string;
    readonly email?: string;
    readonly site: string;
    readonly startedAt: number;
    readonly lastAt: number;
    readonly last: Pick<DemoVisitorMessage, `from` | `text`>;
    readonly answers: `agent` | `person`;
    readonly held: boolean;
    readonly waiting: boolean;
    readonly unread: number;
    readonly agentAt?: number;
    readonly writing: boolean;
    readonly failed: boolean;
    readonly messages: readonly DemoVisitorMessage[];
    readonly conversationId?: string;
}

const CHAT = `visitor-chat`;
const SITE = `https://acme.example`;
const MINUTE = 60_000;

type Said = readonly [ago: number, from: DemoVisitorMessage[`from`], text: string, by?: string];
const visitor = (now: number, conversation: string, said: readonly Said[], more: Partial<DemoVisitor>): DemoVisitor => {
    const messages = said.map(([ago, from, text, by], index): DemoVisitorMessage => ({ seq: index + 1, at: now - ago * MINUTE, from, text, by }));
    const last = messages.at(-1) ?? { from: `visitor` as const, text: ``, at: now };
    return {
        id: `webchat:${CHAT}:${conversation}`,
        chat: CHAT,
        site: SITE,
        startedAt: messages[0]?.at ?? now,
        lastAt: last.at,
        last: { from: last.from, text: last.text },
        answers: `person`,
        held: false,
        waiting: false,
        unread: 0,
        writing: false,
        failed: false,
        messages,
        ...more,
    };
};

export const visitorsAt = (now: number): DemoVisitor[] => [
    visitor(
        now,
        `4f1c0d2a-91be`,
        [
            [1.2, `visitor`, `Hi! Do you ship to Poland?`],
            [0.4, `visitor`, `And is it free over some amount?`],
        ],
        { name: `Ola Nowak`, waiting: true, unread: 2, agentAt: now + 95_000 },
    ),
    visitor(
        now,
        `b7e2a610-33fd`,
        [
            [54, `visitor`, `Can I change the address on an order I placed this morning?`],
            [51, `person`, `Sure, send me the order number and the new address and I'll fix it before it ships.`, `Alex`],
            [49, `visitor`, `#48213, Lipowa 7, 30-001 Krakow. Thank you!!`],
            [48, `person`, `Done. You'll get a new confirmation by mail in a minute.`, `Alex`],
        ],
        { name: `Tom Reed`, email: `tom.reed@example.com`, held: true },
    ),
    visitor(
        now,
        `c93d57f8-02aa`,
        [
            [190, `visitor`, `whats the difference between the matte and the satin mug`],
            [189, `agent`, `The matte one has a soft, unglazed feel outside and is hand-wash only. The satin one is glazed all over, so it is dishwasher safe. Both hold 350 ml.`],
        ],
        { answers: `agent`, held: true, conversationId: `cnv_visitor_chat_visitor` },
    ),
];
