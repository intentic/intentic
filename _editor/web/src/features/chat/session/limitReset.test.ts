import type { LimitResetClaim, LimitResetStatus } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { computed, effectScope, nextTick, ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const answers = jest.fn<(input: { account: string }, options?: object) => Promise<LimitResetStatus>>();
const claims = jest.fn<(input: { account: string }, options?: object) => Promise<LimitResetClaim>>();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ usage: { limitReset: answers, claimLimitReset: claims } }) }));

const { askLimitReset, claimAndPick, claimLimitReset, limitResetFor, limitResetKey, limitResetRun } = await import("./limitReset");
const { providerAccounts, setAccountUsage } = await import("../../../models/providers/providerAccounts");
const { Conversation } = await import("../../../models/conversations/session/conversation");
const { forgetOperations, startOperation } = await import("../../../workbench/operations/operations");
const { useScheduledWays } = await import("../panel/pane/scheduledSend");

// The provider's once-a-week reopening of a spent window: asked once per account, since the endpoint rate-limits hard
// enough to cost the usage meters their readings, and claimed once, since a second claim is the week's grant gone.
const AVAILABLE: LimitResetStatus = { available: true };
// The answers are kept per account for the page's life, so each case takes one of its own.
let accounts = 0;
const fresh = (): string => `account-${(accounts += 1)}`;

beforeEach(() => {
    answers.mockReset().mockResolvedValue(AVAILABLE);
    claims.mockReset();
});

it(`asks the chat's own sandbox once per account, and again only after an ask that failed`, async () => {
    const account = fresh();
    answers.mockRejectedValueOnce(new Error(`unreachable`));
    await askLimitReset(account, `sb-elsewhere`);
    expect(limitResetFor(account)).toBeUndefined();
    await Promise.all([askLimitReset(account, `sb-elsewhere`), askLimitReset(account, `sb-elsewhere`)]);
    await askLimitReset(account, `sb-elsewhere`);
    expect(limitResetFor(account)).toEqual(AVAILABLE);
    expect(answers.mock.calls).toEqual([
        [{ account }, { context: { at: `sb-elsewhere` } }],
        [{ account }, { context: { at: `sb-elsewhere` } }],
    ]);
});

// The records read the account spent until the claim, so what is sent next names it as a hand pick: once a reset was
// claimed, and then every Continue moved to another account (2026-11-12).
it.each<[LimitResetClaim[`result`], { offered: boolean; picked: boolean }]>([
    [`reset`, { offered: false, picked: true }],
    [`not_limited`, { offered: false, picked: true }],
    [`already_used`, { offered: false, picked: false }],
    [`ineligible`, { offered: false, picked: false }],
    [`unavailable`, { offered: true, picked: false }],
    [`error`, { offered: true, picked: false }],
])(`a claim answered %s leaves %j`, async (result, left) => {
    const account = fresh();
    await askLimitReset(account);
    claims.mockResolvedValue({ result });
    const apply = jest.fn();
    expect(await claimAndPick({ apply }, account)).toEqual({ result });
    expect(limitResetFor(account)).toEqual(left.offered ? AVAILABLE : undefined);
    expect(apply.mock.calls).toEqual(left.picked ? [[{ kind: `selectAccount`, account }]] : []);
});

it(`hands back the daemon's own words for a refused claim, not that nothing answered`, async () => {
    claims.mockRejectedValueOnce(new SandboxHttpError(500, `No account named x.`)).mockRejectedValueOnce(new TypeError(`Failed to fetch`));
    expect(await claimLimitReset(`x`)).toEqual({ result: `error`, detail: `No account named x.` });
    expect(await claimLimitReset(`x`)).toEqual({ result: `error`, detail: expect.not.stringContaining(`fetch`) });
});

// The caret and the stopped turn's card spend the same grant, so both claim under the account's one ledger key, and the
// send it was pressed for is the claim's own work.
describe(`the send caret's "reset and send"`, () => {
    // A pane's caret over a spent five-hour window.
    const caret = () => {
        const id = fresh();
        const account: OauthAccount = { id, label: `Claude`, connectedAt: 1 };
        providerAccounts.value = { ...providerAccounts.value, claude: [account] };
        const windows = [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 100, gates: `all` as const }];
        setAccountUsage(`claude`, id, { groups: [{ id: `plan`, gates: `all`, windows }], measuredAt: Date.now() });
        const chat = new Conversation(id);
        const submit = jest.fn();
        const open = ref(true);
        const pane = effectScope();
        const ways = pane.run(() =>
            useScheduledWays({ conversation: () => chat, waits: computed(() => true), anyway: computed(() => false), serving: computed(() => id), accounts: computed(() => [account]), submit, open }),
        )!;
        return { id, ways, submit, open, pane };
    };

    afterEach(() => {
        forgetOperations();
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    });

    it(`sends from inside the claim, even once the pane that pressed is gone`, async () => {
        const { ways, submit, pane } = caret();
        const claim = Promise.withResolvers<LimitResetClaim>();
        claims.mockReturnValueOnce(claim.promise);
        const pressed = ways.resetAndSend();
        await nextTick();
        expect(ways.resetting.value).toBe(true);
        pane.stop();
        claim.resolve({ result: `reset` });
        await pressed;
        expect(submit.mock.calls).toEqual([[{ now: true }]]);
    });

    it(`presses no second claim while the stopped turn's card has one out on the same account`, async () => {
        const { id, ways, submit } = caret();
        const claim = Promise.withResolvers<LimitResetClaim>();
        claims.mockReturnValueOnce(claim.promise);
        const card = startOperation(limitResetKey(id), limitResetRun(() => claimLimitReset(id)));
        await nextTick();
        await ways.resetAndSend();
        expect([ways.resetting.value, claims.mock.calls.length, submit.mock.calls.length]).toEqual([true, 1, 0]);
        claim.resolve({ result: `reset` });
        await card;
        expect(ways.resetting.value).toBe(false);
    });

    it(`says why nothing went when the claim opens nothing, and leaves the menu open`, async () => {
        const { ways, submit, open } = caret();
        claims.mockResolvedValueOnce({ result: `already_used` });
        await ways.resetAndSend();
        expect([submit.mock.calls.length, open.value, ways.note.value]).toEqual([0, true, expect.stringMatching(/\S/u)]);
    });
});
