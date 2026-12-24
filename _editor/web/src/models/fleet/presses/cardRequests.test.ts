import "@intentic/testing/dom";
import { effectScope, ref } from "vue";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { FleetAgent } from "../useAgents-fleet";

// The card's two presses for a stranded turn reach the daemon through useAgents, stubbed to see which one went.
const setBreakPolicy = jest.fn(async () => {});
const resumeHeldTurn = jest.fn(async () => {});
const notice = ref<string | undefined>();
jest.doMock("../useAgents", () => ({
    useAgents: () => ({ setBreakPolicy, resumeHeldTurn, refresh: async () => {}, notice, dismissNotice: () => (notice.value = undefined) }),
}));

const { startFleetNotices } = await import("../../../features/agents/board/view/boardNotices");
const { useNotifications } = await import("../../../workbench/notifications/notifications");
const { useCardRequests } = await import("./cardRequests");

afterEach(() => {
    setBreakPolicy.mockClear();
    resumeHeldTurn.mockClear();
});

// SAFETY: useCardRequests reads only the id and the limit fields of a card; the rest of a FleetAgent goes unread here.
const stranded = (resetInSeconds: number | undefined): FleetAgent =>
    ({
        id: `a1`,
        status: `error`,
        failureCode: `rate_limit`,
        limitHeld: true,
        limitResetsAt: resetInSeconds === undefined ? undefined : Math.floor(Date.now() / 1000) + resetInSeconds,
    }) as FleetAgent;

const requestsFor = (agent: FleetAgent) => {
    const scope = effectScope();
    const requests = scope.run(() => useCardRequests(() => agent, () => `t`, () => true))!;
    return { requests, stop: () => scope.stop() };
};

// The press the sandbox states, for a card that carries one: it goes the way the chat's strip does (pressWay.ts).
const stated = (card: FleetAgent): FleetAgent => {
    const ending: TurnEnding = { reason: `limit`, held: { ran: true }, ...(card.limitResetsAt === undefined ? {} : { resetsAt: card.limitResetsAt }) };
    return { ...card, press: { kind: `continue`, ending } };
};

// A re-run into a window still shut is only refused again, so the press books it for the reset; with none known (Cursor,
// Grok, Devin publish none) or one passed it sends the held turn now.
it.each([
    [`books the resend`, `a reset is ahead`, stranded(40 * 60), 1, 0],
    [`books the resend`, `a reset is ahead and the card states its press`, stated(stranded(40 * 60)), 1, 0],
    [`sends now`, `the window is open`, stranded(-60), 0, 1],
    [`sends now`, `the window is open and the card states its press`, stated(stranded(-60)), 0, 1],
    [`sends now`, `no reset is known`, stranded(undefined), 0, 1],
])(`%s while %s`, async (_way, _case, agent, booked, resumed) => {
    const { requests, stop } = requestsFor(agent);
    expect(requests.atReset.value).toBe(booked === 1);
    await requests.resend();
    stop();
    expect([setBreakPolicy.mock.calls.length, resumeHeldTurn.mock.calls.length]).toEqual([booked, resumed]);
});

// The strip's Continue rests after a refusal where nothing ran, and Send again is the same press on the same turn.
it(`rests while the sandbox says sending again would only be refused, and not where the press books the reset`, () => {
    const refused = (resetInSeconds: number | undefined, restsUntil: number): FleetAgent => {
        const card = stranded(resetInSeconds);
        return { ...card, chat: chatStateOf({ status: `error`, ending: { reason: `limit`, held: { ran: false } }, continues: { id: `r1`, restsUntil } }) };
    };
    const rests = (agent: FleetAgent): boolean => {
        const { requests, stop } = requestsFor(agent);
        const { value } = requests.resendRests;
        stop();
        return value;
    };
    expect(rests(refused(undefined, Date.now() + 60_000))).toBe(true);
    expect(rests(refused(undefined, Date.now() - 1))).toBe(false);
    expect(rests(refused(40 * 60, Date.now() + 60_000))).toBe(false);
});

it(`speaks a refused press in a chat-only window, even after its card closes`, async () => {
    const session = effectScope();
    session.run(startFleetNotices);
    const { receipt, dismissReceipt } = useNotifications();
    const card = effectScope();
    const requests = card.run(() => useCardRequests(() => stranded(undefined), () => `t`))!;
    const answer = Promise.withResolvers<void>();
    resumeHeldTurn.mockReturnValueOnce(answer.promise);
    const press = requests.resend();
    card.stop();
    answer.reject(new Error(`Still held`));
    await press;
    expect(receipt.value).toMatchObject({ title: `Still held`, tone: `problem` });
    expect(notice.value).toBeUndefined();
    session.stop();
    dismissReceipt();
});
