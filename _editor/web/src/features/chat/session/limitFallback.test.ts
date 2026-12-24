import { PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { providerRefusals, setAccountUsage, usageByAccount } from "../../../models/providers/providerAccounts";
import { fallbackAccount, fallbackLabel } from "./limitFallback";

// Which account a refused turn may be offered to go on with, and every case where it must be offered none. Refused on
// `a`; the figures are each account's own five-hour window, as last read.
const account = (id: string, extra: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: id, email: `${id}@example.com`, connectedAt: 1, ...extra });
const reading = (utilization: number): AccountUsage => ({
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization, gates: `all` }] }],
    measuredAt: Date.now(),
});
const refused = (kind: `limit` | `entitlement`, ...ids: string[]) => ids.map((id) => ({ kind, account: id, message: `refused` }));
const [A, B, C] = [account(`a`), account(`b`), account(`c`)] as const;

interface Case {
    readonly provider?: `claude` | `devin`;
    readonly read?: Record<string, number>;
    readonly refusals?: ReturnType<typeof refused>;
    readonly accounts: readonly OauthAccount[];
}

it.each<[string, Case, string | undefined]>([
    [`the account with the most room, not the first connected`, { read: { a: 99, b: 70, c: 12 }, accounts: [A, B, C] }, `c`],
    [`one just short of the spent line`, { read: { a: 99, b: SPENT_UTILIZATION - 1 }, accounts: [A, B] }, `b`],
    [`none at the spent line`, { read: { a: 99, b: SPENT_UTILIZATION }, accounts: [A, B] }, undefined],
    [`none a standing refusal names, whatever it last read`, { read: { a: 10, b: 10 }, refusals: refused(`limit`, `b`), accounts: [A, B] }, undefined],
    [`one nobody has measured only once every measured one is refused`, { read: { a: 99, b: SPENT_UTILIZATION }, accounts: [A, B, C] }, `c`],
    // The Devin chat of 2026-10-29: refused for its weekly quota, offered nothing, with two accounts nothing had refused.
    [`one nothing has refused where the provider publishes no allowance`, { provider: `devin`, refusals: refused(`limit`, `a`, `b`), accounts: [A, B, C] }, `c`],
    [`none where that provider refused them all`, { provider: `devin`, refusals: refused(`limit`, `a`, `b`), accounts: [A, B] }, undefined],
    [`none whose organisation refused its seat`, { read: { a: 99, b: 0 }, accounts: [A, account(`b`, { seatRefusal: `disabled` })] }, undefined],
    [`none refused its entitlement`, { read: { a: 99, b: 0 }, refusals: refused(`entitlement`, `b`), accounts: [A, B] }, undefined],
    [`none that needs reconnecting`, { read: { a: 99, b: 5 }, accounts: [A, account(`b`, { needsReauth: true })] }, undefined],
    [`nothing when the refused account is the only one`, { read: { a: 99 }, accounts: [A] }, undefined],
])(`offers %s`, (_name, { provider = `claude`, read = {}, refusals = [], accounts }, offered) => {
    usageByAccount.value = {};
    Object.entries(read).forEach(([id, percent]) => setAccountUsage(provider, id, reading(percent)));
    providerRefusals.value = { [provider]: refusals.map((refusal) => ({ ...refusal, at: Date.now() })) };
    expect(fallbackAccount(provider, `a`, accounts)?.id).toBe(offered);
});

it(`names an account by the part of its address a person recognises, or its label where a pasted key has none`, () => {
    expect([fallbackLabel(B), fallbackLabel({ id: `x`, label: `Work key`, connectedAt: 1 })]).toEqual([`b`, `Work key`]);
});
