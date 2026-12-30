import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type AgentReply, AgentReplySchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { RequestField } from "@intentic/sandbox-contract/events/transcript";
import { TranscriptFold, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// Pins the one way a parked turn is answered: every card kind through the same route, addressed by its request id,
// frozen only once the daemon took it, and what each kind of answer then does to the turn.

// The daemon's reply route, the only call an answer makes; a test holds it open or refuses it.
const { replyRoute } = { replyRoute: jest.fn<SandboxRpc["agent"]["reply"]>(async () => ({ ok: true as const })) };
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agent: { reply: replyRoute } }) }));

const { CardReplies, SKIP_CALL, composerAnswer, planFeedback } = await import("./cardReplies");
const { TranscriptClock } = await import("../transcript/transcriptClock");
const { onCardAnswered } = await import("./cardAnswered");
type CardAnswer = Parameters<InstanceType<typeof CardReplies>["reply"]>[1];

const PAYMENT = {
    url: `https://api.example.com/report`,
    payTo: `0xabc`,
    network: `eip155:8453`,
    asset: `0xusdc`,
    assetName: `USDC`,
    amountUsd: `0.10`,
    spentTodayUsd: `0.00`,
    dailyCapUsd: `5.00`,
};
const CARD_OFFER = {
    merchantUrl: `https://shop.example.com/checkout`,
    merchantHost: `shop.example.com`,
    rail: `issuing` as const,
    amount: `23.40`,
    amountMinor: 2340,
    currency: `eur`,
    limit: `24.57`,
};
const CREDENTIAL = {
    subject: `DATABASE_URL`,
    kind: `secret` as const,
    lane: `shell` as const,
    approvers: [`bob@corp.com`],
    scope: `use` as const,
};
const QUESTIONS = [{ question: `Which?`, header: `Pick`, multiSelect: false, options: [{ label: `A`, description: `a` }] }];

// Every card kind as the daemon raises it, one answer each, and the status that answer freezes it at.
const CARDS: readonly { readonly event: AgentEvent; readonly field: RequestField; readonly answer: CardAnswer; readonly settled: string }[] = [
    { event: { kind: `plan`, requestId: `r1`, text: `the plan` }, field: `plan`, answer: { kind: `plan`, approve: true }, settled: `approved` },
    {
        event: { kind: `question`, requestId: `r1`, questions: QUESTIONS },
        field: `question`,
        answer: { kind: `question`, answers: { "Which?": [`A`] } },
        settled: `answered`,
    },
    {
        event: { kind: `permission`, requestId: `r1`, toolName: `Bash` },
        field: `permission`,
        answer: { kind: `permission`, decision: `always` },
        settled: `always`,
    },
    {
        event: { kind: `browser_help`, requestId: `r1`, session: `browser-s1`, account: `work`, message: `a captcha` },
        field: `browserHelp`,
        answer: { kind: `browser_help`, helped: false },
        settled: `declined`,
    },
    {
        event: { kind: `terminal_help`, requestId: `r1`, session: `agent-s1`, message: `a one-time code` },
        field: `terminalHelp`,
        answer: { kind: `terminal_help`, helped: false },
        settled: `declined`,
    },
    {
        event: { kind: `capability_offer`, requestId: `r1`, offer: { entry: `notion`, name: `Notion` } },
        field: `capabilityOffer`,
        answer: { kind: `capability_offer`, connect: false },
        settled: `skipped`,
    },
    {
        event: { kind: `payment_offer`, requestId: `r1`, offer: PAYMENT },
        field: `paymentOffer`,
        answer: { kind: `payment_offer`, approve: true },
        settled: `approved`,
    },
    {
        event: { kind: `card_offer`, requestId: `r1`, offer: CARD_OFFER },
        field: `cardOffer`,
        answer: { kind: `card_offer`, approve: true, approvalId: `appr_1` },
        settled: `approved`,
    },
    {
        event: { kind: `credential_offer`, requestId: `r1`, offer: CREDENTIAL },
        field: `credentialOffer`,
        answer: { kind: `credential_offer`, approve: false },
        settled: `skipped`,
    },
    {
        // a page's stored path as the event carries it
        event: { kind: `page_ask`, requestId: `r1`, page: { id: `p1`, title: `Pick one`, path: `.intentic/records/artifacts/pages/c/p1.r0.html` } },
        field: `pageAsk`,
        answer: { kind: `page_ask`, value: `{"pick":"B"}` },
        settled: `answered`,
    },
];

// A chat parked on the given cards, in the order raised, beneath the prompt that started the turn.
const parkedOn = (...events: AgentEvent[]) => {
    const fold = new TranscriptFold([userRow(`go`, 1, [])]);
    for (const event of events) {
        fold.apply(event);
    }
    const transcript = new TranscriptClock(() => undefined);
    transcript.rebuild(fold.rows);
    const turn = { stop: jest.fn(), endedByReader: jest.fn() };
    const host = { conversationId: `cnv-parked`, box: ref<string | undefined>(`box-2`), transcript, error: ref<string | null>(null), turn, peek: ref(true) };
    const cardOf = (field: RequestField, requestId: string) => transcript.messages.value.find((row) => row[field]?.requestId === requestId)?.[field];
    return { host, turn, cardOf, replies: new CardReplies(host) };
};

afterEach(() => {
    sandboxIs(`idle`);
    replyRoute.mockReset();
    replyRoute.mockImplementation(async () => ({ ok: true as const }));
});

describe(`reply`, () => {
    it(`covers every kind of answer the contract carries`, () => {
        expect(CARDS.map((card) => card.answer.kind).toSorted()).toEqual(
            AgentReplySchema.options.map((option) => option.shape.kind.value).toSorted(),
        );
    });

    for (const { event, field, answer, settled } of CARDS) {
        it(`answers a ${answer.kind} card through the one route and freezes that card alone`, async () => {
            const chat = parkedOn({ kind: `permission`, requestId: `p0`, toolName: `Write` }, event);

            expect(await chat.replies.reply(`r1`, answer)).toBe(true);

            expect(replyRoute.mock.calls).toEqual([[{ ...answer, requestId: `r1` } as AgentReply, { context: { at: `box-2` } }]]);
            expect(chat.cardOf(field, `r1`)).toMatchObject({ requestId: `r1`, status: settled });
            // The card raised before it is still the reader's to answer.
            expect(chat.cardOf(`permission`, `p0`)).toMatchObject({ status: `pending` });
            expect(chat.host.peek.value).toBe(false);
            expect(chat.host.error.value).toBeNull();
            // The turn goes on: what waited behind the card is the daemon's to say into it, for every window at once.
            expect(chat.turn.stop).not.toHaveBeenCalled();
            expect(chat.turn.endedByReader).not.toHaveBeenCalled();
        });
    }

    // The board and the rail stop saying the chat waits on you at the answer, not a roster frame later (B4).
    it(`tells the board which ask an answer the daemon took has cleared, and says nothing of a refused one`, async () => {
        const heard: [string, string | undefined][] = [];
        const stop = onCardAnswered((id, park) => heard.push([id, park]));
        try {
            const chat = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` }, { kind: `payment_offer`, requestId: `r2`, offer: PAYMENT });
            replyRoute.mockImplementationOnce(async () => {
                throw new SandboxHttpError(404, `Not found.`);
            });
            await chat.replies.reply(`r2`, { kind: `payment_offer`, approve: true });
            await chat.replies.reply(`r1`, { kind: `permission`, decision: `once` });
            await chat.replies.reply(`r2`, { kind: `payment_offer`, approve: true });
            expect(heard).toEqual([
                [`cnv-parked`, `permission`],
                [`cnv-parked`, undefined],
            ]);
        } finally {
            stop();
        }
    });

    it(`says a refusal on the error line in the card's own words, and leaves the card answerable`, async () => {
        const chat = parkedOn({ kind: `payment_offer`, requestId: `r1`, offer: PAYMENT });
        replyRoute.mockImplementationOnce(async () => {
            throw new SandboxHttpError(404, `Not found.`);
        });

        expect(await chat.replies.reply(`r1`, { kind: `payment_offer`, approve: true })).toBe(false);
        expect(chat.host.error.value).toBe(`Could not record your decision: the offer may have expired.`);
        expect(chat.cardOf(`paymentOffer`, `r1`)).toMatchObject({ status: `pending` });
        expect(chat.replies.isReplying(`r1`)).toBe(false);
        expect(chat.turn.stop).not.toHaveBeenCalled();

        // The same press again is a fresh answer, not a repeat of the refused one.
        expect(await chat.replies.reply(`r1`, { kind: `payment_offer`, approve: true })).toBe(true);
        expect(chat.cardOf(`paymentOffer`, `r1`)).toMatchObject({ status: `approved` });
    });

    // A viewer, or a writer with agents off, refused on their access: said as what they may do, not as a card that expired
    // or one that "may not be yours".
    it(`says an access refusal in the access words, not the card's`, async () => {
        const chat = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });
        replyRoute.mockImplementationOnce(async () => {
            throw new SandboxHttpError(403, `collaborator access required`, { floor: `collaborator`, reason: `floor` });
        });

        expect(await chat.replies.reply(`r1`, { kind: `permission`, decision: `once` })).toBe(false);
        expect(chat.host.error.value).toBe(`You can follow along. Running agents needs agent access.`);
        expect(chat.cardOf(`permission`, `r1`)).toMatchObject({ status: `pending` });
    });

    it(`answers a card once: a second press while the first is on its way sends nothing`, async () => {
        const chat = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });
        let land = (): void => undefined;
        replyRoute.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    land = () => resolve({ ok: true });
                }),
        );

        const allow = chat.replies.reply(`r1`, { kind: `permission`, decision: `once` });
        const deny = chat.replies.reply(`r1`, { kind: `permission`, decision: `deny` });
        expect(chat.replies.isReplying(`r1`)).toBe(true);
        land();

        expect(await Promise.all([allow, deny])).toEqual([true, false]);
        expect(replyRoute).toHaveBeenCalledTimes(1);
        expect(chat.replies.isReplying(`r1`)).toBe(false);
        expect(chat.cardOf(`permission`, `r1`)).toMatchObject({ status: `allowed` });
    });

    // Answered at the press, on a sandbox that is not there to hear it: it settles as one on its way does, and is told once.
    it(`holds an answer given while the sandbox is away, and sends it when it answers`, async () => {
        const chat = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });
        chat.host.box.value = undefined;
        sandboxIs(`away`);
        const allow = chat.replies.reply(`r1`, { kind: `permission`, decision: `once` });
        await new Promise((settle) => setTimeout(settle, 0));
        expect([replyRoute.mock.calls.length, chat.replies.isReplying(`r1`)]).toEqual([0, true]);
        expect(await chat.replies.reply(`r1`, { kind: `permission`, decision: `deny` })).toBe(false);

        sandboxIs(`online`);
        expect(await allow).toBe(true);
        expect(replyRoute).toHaveBeenCalledTimes(1);
        expect(chat.cardOf(`permission`, `r1`)).toMatchObject({ status: `allowed` });
    });

    it(`sends nothing for a request id with no pending card of that kind`, async () => {
        const chat = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });

        expect(await chat.replies.reply(`gone`, { kind: `permission`, decision: `once` })).toBe(false);
        // The id is right but the answer is another card's: nothing of that kind waits under it.
        expect(await chat.replies.reply(`r1`, { kind: `plan`, approve: true })).toBe(false);
        // Nothing was answered, so nothing was done to the chat: it is still only being looked at.
        expect(chat.host.peek.value).toBe(true);
        expect(await chat.replies.reply(`r1`, { kind: `permission`, decision: `once` })).toBe(true);
        // Answered already, so no longer pending.
        expect(await chat.replies.reply(`r1`, { kind: `permission`, decision: `deny` })).toBe(false);

        expect(replyRoute).toHaveBeenCalledTimes(1);
        expect(chat.host.peek.value).toBe(false);
    });

    // Drawn from its need alone (pendingAsks.ts): whatever turn runs here now is not the one that asked.
    it(`answers a gate's ask from before the rows it holds, and leaves the running turn alone`, async () => {
        const chat = parkedOn({ kind: `permission`, requestId: `need-near`, toolName: `Bash` });
        expect(await chat.replies.reply(`need-old`, { kind: `permission`, decision: `deny` })).toBe(true);
        expect(replyRoute.mock.calls.map(([sent]) => sent)).toEqual([{ kind: `permission`, requestId: `need-old`, decision: `deny` }]);
        expect(chat.turn.stop).not.toHaveBeenCalled();
        expect(chat.cardOf(`permission`, `need-near`)).toMatchObject({ status: `pending` });
        // One whose row is here goes by its row: answered already, it is sent nothing more.
        await chat.replies.reply(`need-near`, { kind: `permission`, decision: `once` });
        expect(await chat.replies.reply(`need-near`, { kind: `permission`, decision: `once` })).toBe(false);
        expect(replyRoute).toHaveBeenCalledTimes(2);
    });

    it(`ends the turn on a dismissed question and stops it on a bare denial`, async () => {
        const asked = parkedOn({ kind: `question`, requestId: `r1`, questions: QUESTIONS });
        await asked.replies.reply(`r1`, { kind: `question`, cancelled: true });
        expect(asked.cardOf(`question`, `r1`)).toMatchObject({ status: `cancelled` });
        expect(asked.turn.endedByReader).toHaveBeenCalledWith(`dismiss`);
        expect(asked.turn.stop).not.toHaveBeenCalled();

        const denied = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });
        await denied.replies.reply(`r1`, { kind: `permission`, decision: `deny` });
        expect(denied.cardOf(`permission`, `r1`)).toMatchObject({ status: `denied` });
        expect(denied.turn.stop).toHaveBeenCalledTimes(1);
        expect(denied.turn.endedByReader).not.toHaveBeenCalled();
    });

    // The permission card's Skip: this one call refused, the turn left running, and the agent told why in words it steers by.
    it(`declines one call and lets the turn go on`, async () => {
        const skipped = parkedOn({ kind: `permission`, requestId: `r1`, toolName: `Bash` });

        expect(await skipped.replies.reply(`r1`, SKIP_CALL)).toBe(true);

        expect(replyRoute.mock.calls).toEqual([
            [
                {
                    kind: `permission`,
                    requestId: `r1`,
                    decision: `deny`,
                    feedback: `The user declined this one call but wants you to keep going.`,
                },
                { context: { at: `box-2` } },
            ],
        ]);
        expect(skipped.cardOf(`permission`, `r1`)).toMatchObject({ status: `denied` });
        expect(skipped.turn.stop).not.toHaveBeenCalled();
        expect(skipped.turn.endedByReader).not.toHaveBeenCalled();
    });
});

describe(`planFeedback`, () => {
    it(`joins the typed words and the staged files as @-paths, one per line`, () => {
        expect(
            planFeedback(`  not this way `, [
                { name: `shot.png`, path: `.intentic/a/shot.png` },
                { name: `notes.md`, path: `docs/notes.md` },
            ]),
        ).toBe(`not this way\n@.intentic/a/shot.png\n@docs/notes.md`);
        expect(planFeedback(``, [{ name: `shot.png`, path: `.intentic/a/shot.png` }])).toBe(`@.intentic/a/shot.png`);
    });
});

// The composer's words as the waiting card's answer (2026-11-03): typed while a question or page waited, they used to be
// held behind it until a pick.
describe(`composerAnswer`, () => {
    const cardRow = (kind: string) => {
        const { event } = CARDS.find((card) => card.event.kind === kind)!;
        return parkedOn(event).host.transcript.messages.value[1];
    };

    it(`answers every question of a card with the words, whole, and the files on the first`, () => {
        const two = [...QUESTIONS, { question: `Where?`, header: `Place`, multiSelect: true, options: [{ label: `Here`, description: `h` }] }];
        const row = parkedOn({ kind: `question`, requestId: `r1`, questions: two }).host.transcript.messages.value[1];
        const answer = composerAnswer(row, `  neither, see this `, [{ name: `shot.png`, path: `notes/shot.png` }]);
        expect(answer).toEqual({
            kind: `question`,
            answers: { "Which?": [`neither, see this`], "Where?": [`neither, see this`] },
            attachments: { "Which?": [`notes/shot.png`] },
        });
        // What the daemon takes, as the wire types it.
        expect(AgentReplySchema.safeParse({ ...answer, requestId: `r1` }).success).toBe(true);
        // Files alone still say something, as the card's own Other row does.
        expect(composerAnswer(row, ``, [{ name: `shot.png`, path: `notes/shot.png` }])).toMatchObject({
            answers: { "Which?": [`(see the attached file)`] },
        });
    });

    // 2026-12-30: an option pressed over words in the box sent the option alone.
    it(`adds the words to what was picked: to every question with nothing picked, else to the last one's`, () => {
        const two = [...QUESTIONS, { question: `Where?`, header: `Place`, multiSelect: true, options: [{ label: `Here`, description: `h` }] }];
        const row = parkedOn({ kind: `question`, requestId: `r1`, questions: two }).host.transcript.messages.value[1];
        const file = { name: `shot.png`, path: `notes/shot.png` };
        const some = composerAnswer(row, `and be quick`, [file], { answers: { "Which?": [`A`], "Where?": [] } });
        expect(some).toEqual({ kind: `question`, answers: { "Which?": [`A`], "Where?": [`and be quick`] }, attachments: { "Where?": [file.path] } });
        const every = { answers: { "Which?": [`A`], "Where?": [`Here`] }, attachments: { "Where?": [`notes/map.png`] } };
        const all = composerAnswer(row, `and be quick`, [file], every);
        expect(all).toEqual({
            kind: `question`,
            answers: { "Which?": [`A`], "Where?": [`Here`, `and be quick`] },
            attachments: { "Where?": [`notes/map.png`, file.path] },
        });
        // A file beside a pick needs no words of its own to say it is there.
        expect(composerAnswer(row, ``, [file], every)).toMatchObject({ answers: { "Which?": [`A`], "Where?": [`Here`] } });
        expect(AgentReplySchema.safeParse({ ...all, requestId: `r1` }).success).toBe(true);
    });

    it(`answers a page with the words as a JSON string, the files named in them`, () => {
        const answer = composerAnswer(cardRow(`page_ask`), `none of these`, [{ name: `a.png`, path: `docs/a.png` }]);
        expect(answer).toEqual({ kind: `page_ask`, value: JSON.stringify(`none of these\n@docs/a.png`) });
        expect(AgentReplySchema.safeParse({ ...answer, requestId: `r1` }).success).toBe(true);
    });
});

