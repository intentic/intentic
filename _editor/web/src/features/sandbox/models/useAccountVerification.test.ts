import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { effectScope } from "vue";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";

const ADA = { provider: `gemini`, name: `ada.json` } as const;
const LIN = { provider: `gemini`, name: `lin.json` } as const;

// The accounts whose owner is still wanted, as the daemon's own rows say it.
const waiting = new Set<string>();
const rows = (): TranslatorAccounts => ({
    codex: [],
    grok: [],
    kimi: [],
    gemini: [ADA, LIN].map(({ name }) => ({
        name,
        label: name,
        ...(waiting.has(name) ? { cooling: { reason: `Verify your account to continue.`, verify: `https://accounts.google.com/signin/continue` } } : {}),
    })),
});
const daemon = jest.fn(async (procedure: string, input?: unknown): Promise<unknown> => {
    switch (procedure) {
        case `translator.verification`:
            return { verification: waiting.has((input as typeof ADA).name) ? `wanted` : `clear` };
        case `translator.accounts`:
            return rows();
        case `usage.refreshPlanLimits`:
            return { ok: true, held: [] };
        default:
            throw new Error(`${procedure} is not answered here`);
    }
});
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: namedSandboxRpc(daemon) }));

const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
const { translatorAccounts } = await import("../../../models/providers/providerAccounts");
const { startVerificationWatch, useAccountVerification } = await import("./useAccountVerification");

const asked = (procedure: string): unknown[] => daemon.mock.calls.filter(([name]) => name === procedure).map(([, input]) => input);
const comeBack = (): void => {
    window.dispatchEvent(new Event(`focus`));
    document.dispatchEvent(new Event(`visibilitychange`));
};

const watching = effectScope();
beforeEach(() => {
    [ADA, LIN].forEach(({ name }) => waiting.add(name));
    translatorAccounts.value = rows();
    daemon.mockClear();
});
afterAll(() => {
    watching.stop();
    setDaemonRoutes(undefined);
});

test("a return asks the sandbox about each opened account alone, and measures nobody else's", async () => {
    watching.run(startVerificationWatch);
    setDaemonRoutes([`translator.verification`, `translator.accounts`]);
    const verifications = useAccountVerification();
    verifications.value.opened(ADA);
    verifications.value.opened(LIN);
    waiting.delete(ADA.name);

    comeBack();
    await waitFor(() => expect(verifications.value.phaseOf(LIN)).toBe(`wanted`));
    expect(asked(`translator.verification`)).toEqual([ADA, LIN]);
    expect(asked(`usage.refreshPlanLimits`)).toEqual([]);
    await waitFor(() => expect(translatorAccounts.value.gemini[0]).toEqual({ name: ADA.name, label: ADA.name }));
});

test("a sandbox that cannot be asked about one account is measured once for all of them", async () => {
    setDaemonRoutes([`translator.accounts`, `usage.refreshPlanLimits`]);
    const verifications = useAccountVerification();
    verifications.value.opened(ADA);
    verifications.value.opened(LIN);
    waiting.delete(ADA.name);

    comeBack();
    expect(verifications.value.phaseOf(LIN)).toBe(`asking`);
    await waitFor(() => expect(verifications.value.phaseOf(LIN)).toBe(`wanted`));
    expect(asked(`usage.refreshPlanLimits`)).toEqual([{ force: true }]);
    expect(asked(`translator.verification`)).toEqual([]);
    expect(translatorAccounts.value.gemini[0]).toEqual({ name: ADA.name, label: ADA.name });
});
