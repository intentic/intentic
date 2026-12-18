// Pins which account fallbackAccount may offer a refused turn, and every case where it must offer none.
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { fallbackAccount, fallbackLabel } from "./limitFallback";
import { providerRefusals, setAccountUsage, usageByAccount } from "../../../models/providers/providerAccounts";
import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";

const account = (id: string, extra: Partial<OauthAccount> = {}): OauthAccount => ({
    id,
    label: id,
    email: `${id}@example.com`,
    connectedAt: 1,
    ...extra,
});

// Five-hour pool at the given fill; `gates: "all"` makes it the pool usagePercent compares every model against.
const reading = (percent: number): AccountUsage => ({
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: percent, gates: `all` }] }],
    measuredAt: Date.now(),
});

const ACCOUNTS = [account(`a`), account(`b`), account(`c`)];

beforeEach(() => {
    usageByAccount.value = {};
    providerRefusals.value = {};
});

it(`offers a connected account whose own reading has room`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    setAccountUsage(`claude`, `b`, reading(10));

    expect(fallbackAccount(`claude`, `a`, ACCOUNTS)?.id).toBe(`b`);
});

// usageStatusFor folds in providerRefusals (spentByRefusal), so a stale room reading can't override a standing refusal.
it(`never offers the account a standing refusal names, whatever its last reading said`, () => {
    setAccountUsage(`claude`, `a`, reading(10));
    setAccountUsage(`claude`, `b`, reading(10));
    providerRefusals.value = { claude: [{ kind: `limit`, account: `b`, at: Date.now(), message: `usage limit reached` }] };

    expect(fallbackAccount(`claude`, `a`, [account(`a`), account(`b`)])?.id).toBeUndefined();
});

// A reading that went stale is no refusal (account-moves.ts, the shinobi-society audit of 2026-11-17); one that could
// still serve keeps an unread account out.
it(`offers an account nobody has measured only once every measured one is refused`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    expect(fallbackAccount(`claude`, `a`, ACCOUNTS)?.id).toBe(`b`);

    setAccountUsage(`claude`, `b`, reading(SPENT_UTILIZATION));
    expect(fallbackAccount(`claude`, `a`, ACCOUNTS)?.id).toBe(`c`);
});

// The 2026-10-29 Devin chat: refused for its weekly quota, offered nothing, with two accounts nothing had refused.
it(`offers an account nothing has refused where the provider publishes no allowance, never one refused`, () => {
    providerRefusals.value = { devin: [{ kind: `limit`, account: `a`, at: Date.now(), message: `Your weekly usage quota has been exhausted.` }] };
    expect(fallbackAccount(`devin`, `a`, ACCOUNTS)?.id).toBe(`b`);

    providerRefusals.value = {
        devin: [`a`, `b`].map((id) => ({ kind: `limit` as const, account: id, at: Date.now(), message: `Your weekly usage quota has been exhausted.` })),
    };
    expect(fallbackAccount(`devin`, `b`, ACCOUNTS)?.id).toBe(`c`);
    expect(fallbackAccount(`devin`, `c`, [account(`b`), account(`c`)])?.id).toBeUndefined();
});

it(`does not offer an idle account whose organisation refused its seat`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    setAccountUsage(`claude`, `b`, reading(0));
    setAccountUsage(`claude`, `c`, reading(60));

    expect(fallbackAccount(`claude`, `a`, [account(`a`), account(`b`, { seatRefusal: `Your organization has disabled Claude Code.` }), account(`c`)])?.id).toBe(`c`);
    // Nor one an entitlement refusal on file names, whatever the meters say.
    providerRefusals.value = { claude: [{ kind: `entitlement`, account: `b`, at: Date.now(), message: `No seat.` }] };
    expect(fallbackAccount(`claude`, `a`, [account(`a`), account(`b`)])?.id).toBeUndefined();
});

it(`does not offer an account that needs reconnecting`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    setAccountUsage(`claude`, `b`, reading(5));

    expect(fallbackAccount(`claude`, `a`, [account(`a`), account(`b`, { needsReauth: true })])?.id).toBeUndefined();
});

it(`treats the contract's one spent line as spent, and anything short of it as room`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    setAccountUsage(`claude`, `b`, reading(SPENT_UTILIZATION));
    const two = [account(`a`), account(`b`)];

    expect(fallbackAccount(`claude`, `a`, two)?.id).toBeUndefined();

    setAccountUsage(`claude`, `b`, reading(SPENT_UTILIZATION - 1));
    expect(fallbackAccount(`claude`, `a`, two)?.id).toBe(`b`);
});

it(`picks the account with the most room, not the first connected`, () => {
    setAccountUsage(`claude`, `a`, reading(99));
    setAccountUsage(`claude`, `b`, reading(70));
    setAccountUsage(`claude`, `c`, reading(12));

    expect(fallbackAccount(`claude`, `a`, ACCOUNTS)?.id).toBe(`c`);
});

it(`offers nothing when the refused account is the only connection`, () => {
    setAccountUsage(`claude`, `a`, reading(99));

    expect(fallbackAccount(`claude`, `a`, [account(`a`)])?.id).toBeUndefined();
});

// Second case has no email at all, as a pasted API key would leave it.
it(`names an account by the part of its address a person recognises`, () => {
    expect(fallbackLabel(account(`b`, { email: `radarsu@gmail.com` }))).toBe(`radarsu`);
    expect(fallbackLabel({ id: `x`, label: `Work key`, connectedAt: 1 })).toBe(`Work key`);
});

