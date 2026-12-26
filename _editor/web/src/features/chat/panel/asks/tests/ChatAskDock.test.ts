import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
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

// The asks in the dock above the composer: a line each in the order asked, the open one answered in place, a plan's
// answers at the end of its line. The cards themselves are their own suites'; here each stands in as one answer.

const retryHydrate = jest.fn();
jest.doMock("../../../../../models/conversations/run/useChat-sessions", () => ({ ...sessionsOriginal, retryHydrate }));
const gateAsks = ref<readonly Need[]>([]);
jest.doMock("../../../../../models/needs/useNeeds", () => ({
    useNeeds: () => ({ asks: gateAsks, openFor: () => computed(() => []), byId: () => undefined }),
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
const { default: ChatAskDock } = await import("../ChatAskDock.vue");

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
const RUN = permission(2, `r1`, `Run a command`);
const PLAN: ChatMessage = { id: 2, role: `assistant`, text: ``, plan: { requestId: `d1`, text: `# Ship the importer\n\nSteps.`, status: `pending` } };

const mount = mounting();
/** The dock over a chat holding these rows, as the reader sees it once drawn. */
const dockOver = async (rows: ChatMessage[], { card, canDrive = true }: { card?: AgentStanding; canDrive?: boolean } = {}) => {
    const chat = new Conversation(`c1`);
    chat.transcript.adopt(rows);
    const view = conversationView(
        computed(() => chat),
        () => card,
    );
    const [pin, approve, keepPlanning] = [jest.fn(), jest.fn(), jest.fn()];
    let dock!: ReturnType<typeof provideAskDock>;
    const Host = defineComponent(() => {
        dock = provideAskDock({ view, canDrive: () => canDrive, pin });
        return () => h(ChatAskDock, { onApprove: approve, onKeepPlanning: keepPlanning });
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
    expect(lines()).toEqual([`Answer r1`, `Question Which licence?`]);
    // Its card is drawn here, so the row it was asked in draws only a stub.
    expect(dock.holds(`card:r1`)).toBe(true);
    await press(`Answer r1`);
    expect(reply.mock.calls.map(([requestId]) => requestId)).toEqual([`r1`]);
    expect(pin).toHaveBeenCalledTimes(1);
});

it(`stands two asks and folds the rest behind the first of them, never the open one`, async () => {
    const many = [RUN, QUESTION, ...[4, 5, 6].map((id) => permission(id, `r${id}`, `Edit file ${id}`))];
    const { element, lines, press, dock, settle } = await dockOver(many);
    const rest = () => element.querySelector(`[data-asks-rest]`)?.textContent?.replaceAll(/\s+/gu, ` `).trim();
    expect(lines()).toEqual([`Answer r1`, `Question Which licence?`]);
    expect(rest()).toMatch(/Permission\s*Edit file 4\s*\+2/u);
    dock.pick(`card:r5`);
    await settle();
    expect(lines()).toEqual([`Permission Run a command`, `Question Which licence?`, `Answer r5`]);
    expect(rest()).toMatch(/Edit file 4\s*\+1/u);
    // Out, every ask stands in the order asked, the open one in its place.
    await press(`Edit file 4`);
    expect(lines()).toEqual([`Permission Run a command`, `Question Which licence?`, `Permission Edit file 4`, `Answer r5`, `Permission Edit file 6`]);
    expect(rest()).toMatch(/Needs you\s*3/u);
});

// The one picked, answered, gives way to the one after it rather than jumping back to the top.
it(`opens the ask pressed, folding the other to its line, and moves on from it once answered`, async () => {
    const third = permission(4, `r2`, `Edit a file`);
    const { chat, lines, press, settle } = await dockOver([RUN, QUESTION, third]);
    await press(`Which licence?`);
    expect(lines()).toEqual([`Permission Run a command`, `Answer q1`, `Permission Edit a file`]);
    chat.transcript.adopt([RUN, { ...QUESTION, question: { ...QUESTION.question!, status: `answered` } }, third]);
    await settle();
    expect(lines()).toEqual([`Permission Run a command`, `Answer r2`]);
});

it(`stands on the agents list's word before the card is drawn, and asks for the card on Show it`, async () => {
    const { chat, lines, press } = await dockOver([], { card: { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } } });
    expect(lines()).toHaveLength(1);
    await press(`Show it`);
    expect(retryHydrate.mock.calls.map(([called]) => called === chat)).toEqual([true]);
    expect((await dockOver([], { card: { status: `idle`, attention: NO_ATTENTION } })).lines()).toEqual([]);
});

it(`lists a child's ask after the chat's own, by the child this chat started`, async () => {
    // SAFETY: the dock reads a child's id, title, standing and starter alone; the rest of a card is never touched here.
    fleet.value = [
        { id: `k1`, title: `Child k1`, status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, startedBy: `agent:c1` } as FleetAgent,
    ];
    expect((await dockOver([RUN])).lines()).toEqual([`Answer r1`, `Permission Child k1 Open chat`]);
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

// Its turn is over, so no stream tells this window: the need is what every window hears.
it(`reads a gate's card as it was answered in another window, and leaves the ones still open`, async () => {
    const need = (id: string, told: Partial<Need> = {}): Need =>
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
    // `need-b` drawn again by a later turn is one line.
    const { chat, lines, settle } = await dockOver([
        permission(1, `need-a`, `Run a command`),
        permission(2, `need-b`, `Run a command`),
        permission(3, `need-b`, `Run a command`),
    ]);
    gateAsks.value = [need(`need-a`), need(`need-b`)];
    await settle();
    expect(lines()).toHaveLength(2);
    gateAsks.value = [need(`need-a`, { status: `met`, answeredBy: `owner@corp.com` }), need(`need-b`)];
    await settle();
    expect(chat.transcript.messages.value[0]?.permission?.status).toBe(`allowed`);
    expect(lines()).toEqual([`Answer need-b`]);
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
