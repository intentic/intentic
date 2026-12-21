import type { LimitResetClaim, LimitResetStatus } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { computed, effectScope, nextTick, ref } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";

// Pins what the strip may ask and how often: once per account, never on a timer, and a failure isn't cached as an
// answer. The daemon's probe rate-limits reads hard enough to cost neighboring meters their freshness.

// The ask and the claim, as the daemon answers each.
const answers = jest.fn();
const claims = jest.fn();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ usage: { limitReset: answers, claimLimitReset: claims } }) }));

const { askLimitReset, claimAndPick, claimLimitReset, limitResetFor, limitResetKey, limitResetNote, limitResetRun } = await import("./limitReset");
const { providerAccounts, setAccountUsage } = await import("../../../models/providers/providerAccounts");
const { Conversation } = await import("../../../models/conversations/session/conversation");
const { forgetOperations, operationRunning, startOperation } = await import("../../../workbench/operations/operations");
const { useScheduledWays } = await import("../panel/pane/scheduledSend");

const AVAILABLE: LimitResetStatus = { available: true };

// Fresh account name per test: avoids resetting the module's own dedupe state directly.
let next = 0;
const fresh = (): string => `account-${++next}`;

beforeEach(() => {
    answers.mockReset();
    claims.mockReset();
});

it(`asks once per account however many strips want the answer, and shares it`, async () => {
    const account = fresh();
    answers.mockResolvedValue(AVAILABLE);

    await Promise.all([askLimitReset(account), askLimitReset(account)]);
    expect(limitResetFor(account)).toEqual(AVAILABLE);
    await askLimitReset(account);

    expect(answers).toHaveBeenCalledTimes(1);
    expect(answers).toHaveBeenCalledWith({ account }, { context: { at: undefined } });
});

it(`asks the sandbox the conversation is homed in, not the one in front of the user`, async () => {
    const account = fresh();
    answers.mockResolvedValue(AVAILABLE);

    await askLimitReset(account, `sb-elsewhere`);
    expect(limitResetFor(account)).toEqual(AVAILABLE);

    expect(answers).toHaveBeenCalledWith({ account }, { context: { at: `sb-elsewhere` } });
});

it(`leaves a failed ask unanswered, so an unreachable daemon never becomes a durable "no"`, async () => {
    const account = fresh();
    answers.mockRejectedValueOnce(new Error(`unreachable`));

    await askLimitReset(account);
    expect(answers).toHaveBeenCalledTimes(1);
    expect(limitResetFor(account)).toBeUndefined();

    answers.mockResolvedValue(AVAILABLE);
    await askLimitReset(account);
    expect(limitResetFor(account)).toEqual(AVAILABLE);
    expect(answers).toHaveBeenCalledTimes(2);
});

it(`retires the offer on an answer about the account, and keeps it when the claim never landed`, async () => {
    const account = fresh();
    const offered = async (): Promise<void> => {
        answers.mockResolvedValue(AVAILABLE);
        await askLimitReset(account);
        expect(limitResetFor(account)).toEqual(AVAILABLE);
    };

    await offered();
    claims.mockResolvedValue({ result: `reset` });
    expect(await claimLimitReset(account)).toEqual({ result: `reset` });
    expect(claims).toHaveBeenCalledWith({ account }, { context: { at: undefined } });
    expect(limitResetFor(account)).toBeUndefined();

    for (const result of [`already_used`, `ineligible`, `not_limited`]) {
        await offered();
        claims.mockResolvedValue({ result });
        await claimLimitReset(account);
        expect(limitResetFor(account)).toBeUndefined();
    }

    await offered();
    claims.mockRejectedValue(new Error(`unreachable`));
    expect(await claimLimitReset(account)).toMatchObject({ result: `error` });
    expect(limitResetFor(account)).toEqual(AVAILABLE);
});

it(`hands back the daemon's own words for a refused claim, and "didn't answer" only when nothing answered`, async () => {
    const account = fresh();
    claims.mockRejectedValueOnce(new SandboxHttpError(500, `No account named ${account} on this sandbox.`));
    expect(await claimLimitReset(account)).toEqual({ result: `error`, detail: `No account named ${account} on this sandbox.` });

    claims.mockRejectedValueOnce(new TypeError(`Failed to fetch`));
    expect(await claimLimitReset(account)).toEqual({ result: `error`, detail: `Your sandbox didn't answer.` });
});

// The records read the account spent until the claim, so a send that follows names it as a hand pick rather than being
// moved elsewhere. THE FAILURE THIS PREVENTS: a reset claimed, then every Continue moved to another account (2026-11-12).
it(`picks the account by hand once its window is open, and leaves the pick alone when the claim changed nothing`, async () => {
    for (const [result, picked] of [[`reset`, true], [`not_limited`, true], [`already_used`, false], [`error`, false]] as const) {
        const account = fresh();
        const apply = jest.fn();
        claims.mockResolvedValue({ result });

        expect(await claimAndPick({ apply }, account)).toEqual({ result });

        expect(apply.mock.calls).toEqual(picked ? [[{ kind: `selectAccount`, account }]] : []);
    }
});

it(`says which kind of nothing happened, and says nothing at all about a reset that worked`, () => {
    expect(limitResetNote({ result: `reset` })).toBe(``);
    const notes = [`already_used`, `not_limited`, `ineligible`].map((result) => limitResetNote({ result } as never));
    expect(new Set(notes).size).toBe(3);
    expect(notes.every((note) => note !== ``)).toBe(true);
    expect(limitResetNote({ result: `error`, detail: `The provider answered 503.` })).toBe(`The provider answered 503.`);
    expect(limitResetNote({ result: `unavailable` })).toMatch(/try again/i);
    expect(limitResetNote({ result: `ineligible` })).toBe(`Anthropic didn't grant this account a reset. Its current limit still applies.`);
});

// Pins the send caret's "reset and send" (useScheduledWays) against the stopped turn's card, which spends the same
// once-a-week grant: both claim under the account's one ledger key, so neither presses a second while the other's claim
// is out, and the send it was pressed for is the claim's own work, which goes even once the pane that pressed is gone.
describe(`the send caret's "reset and send"`, () => {
    // A fresh account per test: the reset offer is cached per account for the page's life (limitReset.ts).
    let caretNext = 0;

    // The ways a pane's caret offers over a spent five-hour window, mounted in a scope standing for the pane.
    const caretOver = () => {
        caretNext += 1;
        const id = `spent-${caretNext}`;
        const account: OauthAccount = { id, label: `Claude`, connectedAt: 1 };
        providerAccounts.value = { ...providerAccounts.value, claude: [account] };
        setAccountUsage(`claude`, id, {
            groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 100, gates: `all` }] }],
            measuredAt: Date.now(),
        });
        const chat = new Conversation(`c-${caretNext}`);
        const apply = jest.spyOn(chat.selection, `apply`);
        const submit = jest.fn();
        const open = ref(true);
        const pane = effectScope();
        const ways = pane.run(() =>
            useScheduledWays({
                conversation: () => chat,
                waits: computed(() => true),
                serving: computed(() => id),
                accounts: computed(() => [account]),
                submit,
                open,
            }),
        )!;
        return { id, ways, submit, open, apply, pane };
    };

    // A claim held open until the test answers it.
    const heldClaim = () => {
        let answer: (claim: LimitResetClaim) => void = () => undefined;
        claims.mockImplementationOnce(
            () =>
                new Promise<LimitResetClaim>((resolve) => {
                    answer = resolve;
                }),
        );
        return { answer: (claim: LimitResetClaim): void => answer(claim) };
    };

    beforeEach(() => {
        answers.mockReset();
        answers.mockResolvedValue({ available: true });
        claims.mockReset();
    });

    afterEach(() => {
        forgetOperations();
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    });

    it(`claims on the account's ledger key, and sends from inside the claim even once the pane that pressed is gone`, async () => {
        const { id, ways, submit, apply, pane } = caretOver();
        const claim = heldClaim();

        const pressed = ways.resetAndSend();
        await nextTick();
        expect(claims).toHaveBeenCalledTimes(1);
        expect(operationRunning(limitResetKey(id))).toBe(true);
        expect(ways.resetting.value).toBe(true);

        // The reader switches chats: the pane, and everything scoped to it, goes.
        pane.stop();
        claim.answer({ result: `reset` });
        await pressed;

        expect(apply).toHaveBeenCalledWith({ kind: `selectAccount`, account: id });
        expect(submit.mock.calls).toEqual([[{ now: true }]]);
    });

    it(`presses no second claim while the stopped turn's card has one out on the same account`, async () => {
        const { id, ways, submit } = caretOver();
        const cards = heldClaim();
        // The card's own claim, as the strip starts it: the same key, the same run.
        const card = startOperation(limitResetKey(id), limitResetRun(() => claimLimitReset(id)));
        await nextTick();
        expect(ways.resetting.value).toBe(true);

        await ways.resetAndSend();
        expect(claims).toHaveBeenCalledTimes(1);
        expect(submit).not.toHaveBeenCalled();

        cards.answer({ result: `reset` });
        await card;
        expect(ways.resetting.value).toBe(false);
    });

    it(`says why nothing went when the claim opens nothing, and leaves the menu and the draft`, async () => {
        const { ways, submit, open } = caretOver();
        claims.mockResolvedValueOnce({ result: `already_used` });

        await ways.resetAndSend();

        expect(submit).not.toHaveBeenCalled();
        expect(open.value).toBe(true);
        expect(ways.note.value).toContain(`already`);
    });
});
