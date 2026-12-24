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

const pressFor = async (agent: FleetAgent) => {
    const scope = effectScope();
    const requests = scope.run(() => useCardRequests(() => agent, () => `t`, () => true))!;
    const atReset = requests.atReset.value;
    await requests.resend();
    scope.stop();
    return atReset;
};

// A re-run into a window still shut is only refused again: the press books it for the reset, as the chat's answer does.
it(`books the resend for the reset while the allowance is still spent`, async () => {
    expect(await pressFor(stranded(40 * 60))).toBe(true);
    expect(setBreakPolicy).toHaveBeenCalledWith(`a1`, `limit`, `resend`);
    expect(resumeHeldTurn).not.toHaveBeenCalled();
});

it(`sends the held turn now once the window is open or no reset is known`, async () => {
    for (const agent of [stranded(-60), stranded(undefined)]) {
        expect(await pressFor(agent)).toBe(false);
    }
    expect(resumeHeldTurn).toHaveBeenCalledTimes(2);
    expect(setBreakPolicy).not.toHaveBeenCalled();
});

// The card's press goes the way the chat's strip does for the same reopen (pressWay.ts), from a sandbox that states the
// press too: a reset ahead books the resend, none known (Cursor, Grok, Devin publish none) or one passed sends it now.
it(`goes the strip's way from a card that states its press`, async () => {
    const withPress = (resetInSeconds: number | undefined): FleetAgent => {
        const card = stranded(resetInSeconds);
        const ending: TurnEnding = card.limitResetsAt === undefined ? { reason: `limit`, held: { ran: true } } : { reason: `limit`, resetsAt: card.limitResetsAt, held: { ran: true } };
        return { ...card, press: { kind: `continue`, ending } };
    };
    expect(await pressFor(withPress(40 * 60))).toBe(true);
    expect(setBreakPolicy).toHaveBeenCalledTimes(1);
    expect(await pressFor(withPress(undefined))).toBe(false);
    expect(await pressFor(withPress(-60))).toBe(false);
    expect(resumeHeldTurn).toHaveBeenCalledTimes(2);
});

// The strip's Continue rests after a refusal where nothing ran, and Send again is the same press on the same turn.
it(`rests while the sandbox says sending again would only be refused, and not where the press books the reset`, () => {
    const refused = (resetInSeconds: number | undefined, restsUntil: number): FleetAgent => {
        const card = stranded(resetInSeconds);
        return { ...card, chat: chatStateOf({ status: `error`, ending: { reason: `limit`, held: { ran: false } }, continues: { id: `r1`, restsUntil } }) };
    };
    const rests = (agent: FleetAgent): boolean => {
        const scope = effectScope();
        const { resendRests } = scope.run(() => useCardRequests(() => agent, () => `t`, () => true))!;
        const { value } = resendRests;
        scope.stop();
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
