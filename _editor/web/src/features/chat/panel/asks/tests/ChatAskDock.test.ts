import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { attentionCalls } from "@intentic/sandbox-contract/models/board/places";
import { type Need, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../../models/agent-status/agentStatus-standing";
import * as sessionsOriginal from "../../../../../models/conversations/run/useChat-sessions";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { provided } from "../../../../../testing/inSetup";
import { mounting } from "../../../../../testing/mounting";
import type { NeedReach } from "../../../../needs/needReach";
import type { DockBox } from "../../../dock/dockSeats";

// The asks in the dock above the composer: ONE at a time, answered in place, the others behind its count. A short
// question's options and a plan's answers are on the line; a longer card is drawn whole. The cards themselves are their
// own suites'; here each stands in as one answer.

const retryHydrate = jest.fn();
jest.doMock("../../../../../models/conversations/run/useChat-sessions", () => ({ ...sessionsOriginal, retryHydrate }));
const gateAsks = ref<readonly Need[]>([]);
// The needs the store holds, as the daemon's last push left them.
const held = ref<readonly Need[]>([]);
jest.doMock("../../../../../models/needs/useNeeds", () => ({
    useNeeds: () => ({
        asks: gateAsks,
        openFor: () => computed(() => held.value.filter(({ status }) => status === `open`)),
        byId: (id: string) => held.value.find((need) => need.id === id),
    }),
}));
// Typed, so an answer the reach gains is a compile error here, never a card that fails to draw.
const reach: NeedReach = { mayAnswer: () => false, waiter: () => `maintainer`, mayTakeBack: () => false };
jest.doMock("../../../../needs/needReach", () => ({ useNeedReach: () => reach }));
const fleet = ref<FleetAgent[]>([]);
jest.doMock("../../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ fleet, agentById: (id: string) => fleet.value.find((agent) => agent.id === id) }),
}));
const StandIn = defineComponent({
    props: { message: { type: Object, required: true }, reply: { type: Function, required: true } },
    setup: (props) => () => {
        const { question, permission }: Partial<ChatMessage> = props.message;
        return h(
            `button`,
            { onClick: () => props.reply({ kind: `permission`, decision: `once` }) },
            `Answer ${question?.requestId ?? permission?.requestId}`,
        );
    },
});
jest.doMock("../../../transcript/cards/cardComponents", () => ({ CARDS: { question: StandIn, permission: StandIn } }));

const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { conversationView, PANE_VIEW } = await import("../../../../../models/conversations/panel/useChat-view");
const { provideAskDock } = await import("../askDock");
const { ENDED_MS } = await import("../askEnding");
const { default: ChatAskDock } = await import("../ChatAskDock.vue");
const { provideNeedsYou } = await import("../../needsYou/needsYou");

const permission = (id: number, requestId: string, displayName: string): ChatMessage => ({
    id,
    role: `assistant`,
    text: ``,
    permission: { requestId, toolName: `Bash`, displayName, status: `pending` },
});
const QUESTION: ChatMessage = {
    id: 3,
    role: `assistant`,
    text: ``,
    question: {
        requestId: `q1`,
        questions: [
            {
                header: ``,
                question: `Which licence?`,
                multiSelect: false,
                options: [
                    {
                        label: `MIT`,
                        description: ``,
                    },
                ],
            },
        ],
        status: `pending`,
    },
};
/** The same question with a word on what its option means: read before it is picked, so it is a card. */
const EXPLAINED: ChatMessage = {
    ...QUESTION,
    question: {
        ...QUESTION.question!,
        questions: [{ ...QUESTION.question!.questions[0]!, options: [{ label: `MIT`, description: `Anyone may sell it.` }] }],
    },
};
/** A command a gate asked about, kept as a need. */
const gateNeed = (id: string, told: Partial<Need> = {}): Need =>
    NeedSchema.parse({
        id,
        conversationId: `c1`,
        title: `Run a command`,
        status: `open`,
        createdAt: 1,
        updatedAt: 1,
        subject: {
            kind: `asked`,
            gate: `command`,
            source: `posture`,
            standing: `any`,
            key: `k-${id}`,
            words: {
                doing: `running this`,
                notYet: `It has not run yet`,
                again: `Run it again.`,
                declinedSo: `it did not run`,
            },
            card: {
                kind: `permission`,
                requestId: id,
                toolName: `Bash`,
                displayName: `Run a command`,
            },
        },
        ...told,
    });
const RUN = permission(2, `r1`, `Run a command`);
const PLAN: ChatMessage = { id: 2, role: `assistant`, text: ``, plan: { requestId: `d1`, text: `# Ship the importer\n\nSteps.`, status: `pending` } };

const mount = mounting();
/** The dock over a chat holding these rows, as the reader sees it once drawn. */
const dockOver = async (rows: ChatMessage[], { card, canDrive = true, box }: { card?: AgentStanding; canDrive?: boolean; box?: DockBox } = {}) => {
    const chat = new Conversation(`c1`);
    chat.transcript.adopt(rows);
    const view = conversationView(
        computed(() => chat),
        () => card,
    );
    const [pin, approve, keepPlanning] = [jest.fn(), jest.fn(), jest.fn()];
    let dock!: ReturnType<typeof provideAskDock>;
    // The pane's half, which its dock's lines share (ChatPaneDock).
    const Lines = defineComponent(() => {
        provideNeedsYou(
            () => canDrive,
            () => undefined,
        );
        return () => h(ChatAskDock, { onApprove: approve, onKeepPlanning: keepPlanning });
    });
    const Host = defineComponent(() => {
        dock = provideAskDock({ view, canDrive: () => canDrive, pin, box: () => box });
        return () => h(Lines);
    });
    const element = mount(Host, {}, { provides: [provided(PANE_VIEW, view)] });
    const settle = async (): Promise<void> => {
        await nextTick();
        await nextTick();
    };
    await settle();
    // Each piece of text a reader sees, a space between: the template sets none between elements.
    const words = (node: Node): string =>
        node.nodeType === Node.TEXT_NODE ? (node.textContent ?? ``) : [...node.childNodes].map(words).join(` `).replace(/\s+/gu, ` `).trim();
    return {
        chat,
        dock,
        pin,
        approve,
        keepPlanning,
        settle,
        element,
        lines: (): string[] => [...element.querySelectorAll(`[data-ask-line]`)].map(words),
        press: async (label: string): Promise<void> => {
            [...element.querySelectorAll(`button`)].find((button) => words(button) === label || button.getAttribute(`aria-label`) === label)!.click();
            await settle();
        },
    };
};

afterEach(() => {
    fleet.value = [];
    gateAsks.value = [];
    resetSandboxScope();
});

it(`opens the oldest ask and answers it in place, then follows the turn`, async () => {
    const { chat, dock, pin, lines, press } = await dockOver([RUN, QUESTION]);
    const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
    expect(lines()).toEqual([`Answer r1`]);
    // Its card is drawn here, so the row it was asked in draws only a stub.
    expect(dock.holds(`card:r1`)).toBe(true);
    await press(`Answer r1`);
    expect(reply.mock.calls.map(([requestId]) => requestId)).toEqual([`r1`]);
    expect(pin).toHaveBeenCalledTimes(1);
});

it(`answers a short question by its options, on the line`, async () => {
    const { chat, lines, press } = await dockOver([QUESTION]);
    const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
    expect(lines()).toEqual([`Which licence? MIT`]);
    await press(`MIT`);
    expect(reply.mock.calls).toEqual([[`q1`, { kind: `question`, answers: { [`Which licence?`]: [`MIT`] } }]]);
});

// 2026-12-30: the option went alone, and the words typed beside it were lost.
it(`answers a question with what is in the message box beside the option pressed, and nothing else with it`, async () => {
    const given = jest.fn<DockBox["answer"]>(async () => true);
    const box: DockBox = { rides: computed(() => true), stuck: computed(() => false), send: jest.fn(), answer: given };
    const { chat, pin, press, settle, dock } = await dockOver([QUESTION, RUN], { box });
    const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
    await press(`MIT`);
    expect([given.mock.calls, reply.mock.calls, pin.mock.calls.length]).toEqual([[[`q1`, { kind: `question`, answers: { [`Which licence?`]: [`MIT`] } }]], [], 1]);
    // A permission is a yes or a no: words for the agent are none of it, and stay in the box.
    dock.pick(`card:r1`);
    await settle();
    await press(`Answer r1`);
    expect([given.mock.calls.length, reply.mock.calls]).toEqual([1, [[`r1`, { kind: `permission`, decision: `once` }]]]);
});

it(`opens a question whose options have to be read as its card, and a short one's from its title`, async () => {
    expect((await dockOver([EXPLAINED])).lines()).toEqual([`Answer q1`]);
    const { lines, press } = await dockOver([QUESTION]);
    await press(`Which licence?`);
    expect(lines()).toEqual([`Answer q1`]);
});

it(`draws one ask however many wait, says which it is, and brings up the one pressed in the list`, async () => {
    const { lines, element } = await dockOver([QUESTION, RUN, permission(4, `r4`, `Edit a file`)]);
    expect(lines()).toEqual([`Which licence? 1/3 MIT`]);
    const count = element.querySelector<HTMLElement>(`[data-dock-list]`)!;
    count.click();
    await nextTick();
    const listed = [...document.querySelectorAll<HTMLElement>(`[data-asks-list] button`)];
    expect(listed.map((row) => row.textContent?.replaceAll(/\s+/gu, ` `).trim())).toEqual([
        `Which licence?`,
        `PermissionRun a command`,
        `PermissionEdit a file`,
    ]);
    listed[2]!.click();
    await nextTick();
    expect(lines()).toEqual([`Answer r4`]);
});

// The one picked, answered, gives way to the one after it rather than jumping back to the top.
it(`moves on to the ask after the one picked once it is answered`, async () => {
    const third = permission(4, `r2`, `Edit a file`);
    const { chat, dock, lines, settle } = await dockOver([RUN, EXPLAINED, third]);
    dock.pick(`card:q1`);
    await settle();
    expect(lines()).toEqual([`Answer q1`]);
    chat.transcript.adopt([RUN, { ...EXPLAINED, question: { ...EXPLAINED.question!, status: `answered` } }, third]);
    await settle();
    expect(lines()).toEqual([`Answer r2`]);
});

it(`stands on the agents list's word before the card is drawn, and asks for the card on Show it`, async () => {
    const { chat, lines, press } = await dockOver([], { card: { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } } });
    expect(lines()).toHaveLength(1);
    await press(`Show it`);
    expect(retryHydrate.mock.calls.map(([called]) => called === chat)).toEqual([true]);
    expect((await dockOver([], { card: { status: `idle`, attention: NO_ATTENTION } })).lines()).toEqual([]);
});

// SAFETY: the dock reads a card's id, title, standing and starter alone; the rest of it is never touched here.
const cardOf = (id: string, over: Partial<FleetAgent>): FleetAgent => ({ id, title: `Child ${id}`, status: `idle`, attention: NO_ATTENTION, updatedAt: 1, ...over }) as FleetAgent;

it(`brings up a child's ask after the chat's own, by the child this chat started`, async () => {
    fleet.value = [cardOf(`c1`, { status: `awaiting` }), cardOf(`k1`, { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, startedBy: `agent:c1` })];
    const { dock, lines, settle } = await dockOver([RUN]);
    expect(lines()).toEqual([`Answer r1`]);
    dock.pick(dock.asks.value[1]!.key);
    await settle();
    expect(lines()).toEqual([`Permission Child k1 2/2 Open chat`]);
});

// THE CARD AND THE CHAT NEVER DISAGREE: whatever puts a family's card in Attention is on the line over its chat. On
// 2026-12-28 a subagent's guard cards, kept as needs once its turn was over, held its parent on "Needs you" over
// a chat with nothing to press.
it.each<[string, readonly FleetAgent[], string[]]>([
    [
        `a child's needs, its turn over`,
        [
            cardOf(`k1`, {
                startedBy: `agent:c1`,
                attention: { ...NO_ATTENTION, need: true },
                needs: ([`met`, `open`, `open`] as const).map((status, at) => ({ id: `n${at}`, kind: `asked`, title: `Send key ${at}?`, status })),
            }),
        ],
        [`Needs you Child k1 Send key 1? +1 Open chat`],
    ],
    [
        `a child's child's`,
        [cardOf(`k1`, { startedBy: `agent:c1` }), cardOf(`g1`, { startedBy: `agent:k1`, attention: { ...NO_ATTENTION, credential: true } })],
        [`Release needed Child g1 Open chat`],
    ],
    [`a message to a child held for memory`, [cardOf(`k1`, { startedBy: `agent:c1`, status: `error`, failureCode: `sandbox-memory-low`, updatedAt: 9 })], [`Held Child k1 Open chat`]],
    [
        `nothing of a child the sandbox carries on by itself`,
        [cardOf(`k1`, { startedBy: `agent:c1`, status: `error`, failureCode: `sandbox-memory-low`, updatedAt: 9, next: { kind: `room` } })],
        [],
    ],
])(`says over the chat what calls through its card: %s`, async (_what, family, expected) => {
    fleet.value = [cardOf(`c1`, {}), ...family];
    const { lines } = await dockOver([]);
    expect(lines()).toEqual(expected);
    expect(attentionCalls(fleet.value).filter(({ card }) => card === `c1`)).toHaveLength(expected.length);
});

// Answered there, or not this reader's to see, it is on no list.
it(`draws the chat whose card the last reply asked the reader to answer, until it waits no more`, async () => {
    const leftOpen = { at: 0, run: `r1`, items: [{ id: `q1`, kind: `owner`, text: `Answer Clean up's card`, card: { conversationId: `c9` } }] };
    // SAFETY: as above, only what the dock reads of a card.
    const [asked, other] = [
        { id: `c1`, title: `This chat`, status: `idle`, attention: NO_ATTENTION, leftOpen },
        { id: `c9`, title: `Clean up`, status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } },
    ] as FleetAgent[];
    fleet.value = [asked!, other!];
    const { lines, settle } = await dockOver([]);
    expect(lines()).toEqual([`Permission Clean up Open chat`]);
    fleet.value = [asked!, { ...other!, status: `idle`, attention: NO_ATTENTION }];
    await settle();
    expect(lines()).toEqual([]);
});

// The store no longer holds it (pruned, or a transcript from another sandbox).
it(`draws a need from its row when the store has no live copy of it`, async () => {
    const need = NeedSchema.parse({
        id: `n1`,
        conversationId: `c1`,
        title: `Add NPM_TOKEN for the publish step?`,
        status: `open`,
        createdAt: 1,
        updatedAt: 1,
        subject: {
            kind: `secret`,
            name: `NPM_TOKEN`,
            where: `the publish step`,
        },
    });
    const { dock, element, settle } = await dockOver([{ id: 2, role: `notice`, text: ``, need }]);
    dock.pick(`need:n1`);
    await settle();
    expect(element.textContent).toContain(`Add NPM_TOKEN for the publish step?`);
});

// The agent went on without a need's answer, so an older one does not hold the line over the card the turn is parked on.
it(`stands what parks the turn before an older need`, async () => {
    const need = NeedSchema.parse({
        id: `n1`,
        conversationId: `c1`,
        title: `Add NPM_TOKEN?`,
        status: `open`,
        createdAt: 1,
        updatedAt: 1,
        subject: { kind: `secret`, name: `NPM_TOKEN`, where: `the publish step` },
    });
    const { dock, lines } = await dockOver([{ id: 1, role: `notice`, text: ``, need }, RUN]);
    expect(dock.asks.value.map(({ source }) => source)).toEqual([`need`, `card`]);
    expect(lines()).toEqual([`Answer r1`]);
});

// Its turn is over, so no stream tells this window: the need is what every window hears.
it(`reads a gate's card as it was answered in another window, and leaves the ones still open`, async () => {
    // `need-b` drawn again by a later turn is one line.
    const { chat, dock, lines, settle } = await dockOver([
        permission(1, `need-a`, `Run a command`),
        permission(2, `need-b`, `Run a command`),
        permission(3, `need-b`, `Run a command`),
    ]);
    gateAsks.value = [gateNeed(`need-a`), gateNeed(`need-b`)];
    await settle();
    expect(dock.asks.value).toHaveLength(2);
    gateAsks.value = [gateNeed(`need-a`, { status: `met`, answeredBy: `owner@corp.com` }), gateNeed(`need-b`)];
    await settle();
    expect(chat.transcript.messages.value[0]?.permission?.status).toBe(`allowed`);
    expect(lines()).toEqual([`Answer need-b`]);
});

// A window reads a chat's last twenty turns: on 2026-12-28 a card asked before them held the chat on "Needs you" with nothing
// over its composer until the reader scrolled up to it.
describe(`a gate's card asked before the turns this window read`, () => {
    it(`stands over the composer from its need, is answered there, and goes`, async () => {
        gateAsks.value = [gateNeed(`need-old`), gateNeed(`need-other`, { conversationId: `c9` }), gateNeed(`need-met`, { status: `met` })];
        const { chat, dock, pin, lines, press, settle } = await dockOver([RUN]);
        expect(dock.asks.value.map(({ key }) => key)).toEqual([`card:r1`, `card:need-old`]);
        dock.pick(`card:need-old`);
        await settle();
        expect(lines()).toEqual([`Answer need-old`]);
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        // One the daemon did not take stays up to be answered again.
        await press(`Answer need-old`);
        expect([lines(), pin.mock.calls.length]).toEqual([[`Answer need-old`], 0]);
        await press(`Answer need-old`);
        expect(reply.mock.calls.map(([requestId]) => requestId)).toEqual([`need-old`, `need-old`]);
        // Before its need says so: its buttons do not come back.
        expect(lines()).toEqual([`Answer r1`]);
    });

    it(`is found where it was asked by reading back to it, and no further once a page fails`, async () => {
        gateAsks.value = [gateNeed(`need-old`)];
        const { chat, dock, element } = await dockOver([]);
        element.classList.add(`chat-pane`);
        const scroller = document.createElement(`div`);
        scroller.className = `chat-scroller`;
        const scrolled = jest.fn();
        scroller.scrollBy = scrolled;
        element.append(scroller);
        const { historyFrom, historyMore } = chat.transcript;
        [historyFrom.value, historyMore.value] = [60, true];
        const read = jest.spyOn(chat.transcript, `loadOlder`).mockResolvedValueOnce(undefined);
        await dock.showInChat(`card:need-old`);
        expect(read).toHaveBeenCalledTimes(1);
        read.mockImplementation(async () => {
            historyFrom.value -= 20;
            scroller.innerHTML = historyFrom.value === 20 ? `<div data-ask-row="card:need-old"></div>` : ``;
        });
        await dock.showInChat(`card:need-old`);
        expect([read.mock.calls.length, historyFrom.value]).toEqual([3, 20]);
    });
});

it(`answers a plan at the end of its line, with the notes in the box, its body left in the transcript`, async () => {
    const { chat, dock, approve, keepPlanning, press, settle } = await dockOver([PLAN]);
    expect(dock.holds(`card:d1`)).toBe(false);
    chat.draft.value = `use the v2 endpoint`;
    await settle();
    await press(`Approve with these notes`);
    await press(`Keep planning`);
    expect([approve.mock.calls.length, keepPlanning.mock.calls.length]).toEqual([1, 1]);
});

// A viewer, or a writer with agents off, reads the plan but cannot answer it.
it(`tells a reader who cannot answer who it waits on, with no answers to press`, async () => {
    const { lines } = await dockOver([PLAN], { canDrive: false });
    expect(lines()).toEqual([`Plan Ship the importer Waiting on someone who runs agents to answer.`]);
});

// 2026-12-28: nine tries at one call, each with its card and all with one title. Every press on Allow worked, and in the
// same frame the next card stood there with the same words and buttons, so the owner saw one card that would not go.
describe(`a need that ends while its card is up`, () => {
    const twin = (id: string, status: Need[`status`] = `open`): Need =>
        NeedSchema.parse({
            id,
            conversationId: `c1`,
            title: `Send the keys?`,
            status,
            createdAt: Number(id.slice(1)),
            updatedAt: 1,
            subject: {
                kind: `queued`,
                call: { gate: `secret-send`, secrets: [`RELEASE_KEY`], tool: `Bash`, text: `wc -c ${id}`, hosts: [], place: `somewhere this command does not show` },
                useCase: `secrets.newHost`,
                source: `outside`,
                because: `this turn took in outside content`,
                key: `k-${id}`,
            },
        });
    const twins = async (...needs: Need[]) => {
        held.value = needs;
        const over = await dockOver([]);
        over.dock.pick(`need:n1`);
        await over.settle();
        const card = () => ({ up: over.element.querySelector(`[data-ask-line]`)?.getAttribute(`data-ask-line`), says: over.lines()[0] });
        const becomes = async (...now: Need[]): Promise<void> => {
            held.value = now;
            await over.settle();
        };
        const passes = async (ms: number): Promise<void> => {
            jest.advanceTimersByTime(ms);
            await over.settle();
        };
        return { ...over, card, becomes, passes };
    };
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => {
        jest.useRealTimers();
        held.value = [];
    });

    it(`says it was allowed before the next one takes its place`, async () => {
        const { dock, card, becomes, passes } = await twins(twin(`n1`), twin(`n2`), twin(`n3`));
        expect(card()).toEqual({ up: `need:n1`, says: expect.not.stringContaining(`Allowed`) });
        await becomes(twin(`n1`, `met`), twin(`n2`), twin(`n3`));
        expect(card()).toEqual({ up: `need:n1`, says: expect.stringMatching(/Allowed.*1\/3/) });
        // Its row in the chat is the record from here on, never a stub offering an answer.
        expect([dock.holds(`need:n1`), dock.holds(`need:n2`)]).toEqual([false, true]);
        await passes(ENDED_MS - 1);
        expect(card().up).toBe(`need:n1`);
        await passes(1);
        expect(card()).toEqual({ up: `need:n2`, says: expect.stringMatching(/^(?!.*Allowed).*1\/2/) });
    });

    it(`stays as long when it ended by itself, and the last one goes with the dock`, async () => {
        const { card, becomes, passes, lines } = await twins(twin(`n1`), twin(`n2`));
        await becomes(twin(`n1`, `cancelled`), twin(`n2`));
        expect(card().says).toContain(`Withdrawn`);
        await passes(ENDED_MS);
        await becomes(twin(`n2`, `met`));
        expect(card()).toEqual({ up: `need:n2`, says: expect.stringContaining(`Allowed`) });
        await passes(ENDED_MS);
        expect(lines()).toEqual([]);
    });

    it(`holds nothing up for one that ends behind the card that is up, and gives way to the one the reader picks`, async () => {
        const { dock, card, becomes, settle } = await twins(twin(`n1`), twin(`n2`), twin(`n3`));
        await becomes(twin(`n1`), twin(`n2`, `met`), twin(`n3`));
        expect(dock.asks.value.map(({ key }) => key)).toEqual([`need:n1`, `need:n3`]);
        await becomes(twin(`n1`, `met`), twin(`n3`));
        dock.pick(`need:n3`);
        await settle();
        expect(card().up).toBe(`need:n3`);
        expect(dock.asks.value.map(({ key }) => key)).toEqual([`need:n3`]);
    });
});
