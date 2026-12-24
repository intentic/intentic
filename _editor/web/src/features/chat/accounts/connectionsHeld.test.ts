// jsdom: the import chain reaches app-wide singletons that read browser globals (window.env) as they load.
import "@intentic/testing/dom";
import type { PlanLimitsHeld, PlanLimitsRefreshed } from "@intentic/sandbox-contract/contracts/usage.contract";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// What a connection read learns about accounts the provider is holding reads off, on arrival as on a press.

// Every connection read answers empty; the plan-limits re-measure is the one a test holds.
const refreshPlanLimits = jest.fn<(input: { force?: boolean }) => Promise<PlanLimitsRefreshed>>();
const models = jest.fn(async (_input: { provider: string }) => ({ models: [], default: `` }));
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        usage: { refreshPlanLimits },
        accounts: { accounts: async () => ({ accounts: [] }) },
        translator: { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }) },
        agent: { refusals: async () => ({ refusals: {}, switchOffs: {} }) },
        providers: { list: async () => ({ native: [], agents: [], endpoints: [], loops: {} }), models },
    }),
}));

const { heldAccounts, refreshConnections } = await import("../../../models/conversations/accounts/useChat-accounts");
const { accountsLoaded } = await import("../../../models/providers/providerAccounts");

const HELD: PlanLimitsHeld[] = [{ provider: `claude`, account: `a`, resumesAt: 1_800_000_000 }];

// The arrival read holds for the daemon's sweep by design, and is no account list, so the capacity rail's skeleton and
// every "checking" chip must not wait on it.
it(`opens the account gate on the lists while the plan-limits hold is still out`, async () => {
    const measured = Promise.withResolvers<PlanLimitsRefreshed>();
    refreshPlanLimits.mockReturnValue(measured.promise);
    accountsLoaded.value = false;
    const connections = refreshConnections();

    // One macrotask: every read that answered has had its microtasks run, and the held one has not answered.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const opened = accountsLoaded.value;
    // Released either way: a read left in flight would be joined by the next test's refreshConnections.
    measured.resolve({ ok: true, held: [] });
    await connections;
    expect(opened).toBe(true);
});

// Unforced on arrival: arriving at a screen must not spend the endpoint budget the number depends on. A press also reads
// the open chat's model list again (2026-12-17: a model a refusal had taken off a plan since upgraded stayed out of the
// open picker). A daemon that does not answer withdraws nothing.
it(`learns what is held on arrival and again on a press, and keeps it through a daemon that is gone`, async () => {
    models.mockClear();
    refreshPlanLimits.mockResolvedValue({ ok: true, held: HELD });
    await refreshConnections();
    expect(refreshPlanLimits).toHaveBeenLastCalledWith(expect.objectContaining({ force: false }));
    expect(heldAccounts.value).toEqual(HELD);
    expect(models).not.toHaveBeenCalled();

    refreshPlanLimits.mockRejectedValue(new Error(`daemon is unreachable`));
    await refreshConnections(true);
    expect(refreshPlanLimits).toHaveBeenLastCalledWith(expect.objectContaining({ force: true }));
    expect(heldAccounts.value).toEqual(HELD);

    refreshPlanLimits.mockResolvedValue({ ok: true, held: [] });
    models.mockClear();
    await refreshConnections(true);
    expect(heldAccounts.value).toEqual([]);
    expect(models).toHaveBeenCalledTimes(1);
});
