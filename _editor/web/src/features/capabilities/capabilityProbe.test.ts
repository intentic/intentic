// Pins the form's Test: what it asks the daemon to dial, that a second press while one is in flight does nothing, that it
// is offered over a stored connection whose service can be asked, and that "no test exists" retires the button.
import "@intentic/testing/dom";
import type { CapabilityProbe, CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { NoticeModel } from "@intentic/ui";
import { effectScope, type EffectScope, ref } from "vue";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import type { ProcedureInput } from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// The one daemon call under test; each case says what it answers.
const probe = jest.fn<(input: ProcedureInput<`capabilities.probe`>) => Promise<CapabilityProbe>>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ capabilities: { probe } }) }));

const { useCapabilityForm } = await import("./capabilityForm");
const { useCapabilityProbe } = await import("./capabilityProbe");
const { forgetOperations } = await import("../../workbench/operations/operations");

const SSH = CAPABILITY_CATALOG.find((entry) => entry.id === `ssh`)!;
const MCP = CAPABILITY_CATALOG.find((entry) => entry.id === `custom`)!;
const STORED: CapabilitySummary = { id: `tools`, kind: `mcp`, status: { state: `active` }, config: { url: `https://mcp.acme.dev/mcp` }, secrets: [] };
const ANSWERED: CapabilityProbe = { checked: true, ok: true, message: `Reached it.` };

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    probe.mockReset();
    forgetOperations();
});

// The Test over a real form on the SSH tile, answered by `answer`.
const testOn = (entry: CapabilityCatalogEntry | undefined, answer: () => Promise<CapabilityProbe>, editing?: CapabilitySummary) => {
    probe.mockImplementation(answer);
    const state = {
        selected: ref(entry),
        editing: ref(editing),
        instances: ref<readonly CapabilitySummary[]>([]),
        capabilities: ref<readonly CapabilitySummary[]>([]),
        device: ref(``),
        recommendationFor: (): CapabilityRecommendation | undefined => undefined,
        contributionOf: () => undefined,
        error: ref<NoticeModel | null>(null),
    };
    const scope = effectScope();
    scopes.push(scope);
    return scope.run(() => {
        const form = useCapabilityForm(state);
        return { state, form, test: useCapabilityProbe({ selected: state.selected, form, editing: state.editing }), scope };
    })!;
};

describe(`the Test`, () => {
    it(`dials the service with the form's answers under the name it would be saved as, and shows what it said`, async () => {
        const { form, test } = testOn(SSH, async () => ({ checked: true, ok: false, message: `Permission denied (publickey).` }));
        Object.assign(form.values, { host: ` ops.acme.dev `, user: `ada`, auth: `key`, privateKey: `KEY` });
        form.name.value = `Ops Box`;

        await test.runProbe();

        expect(probe.mock.calls).toEqual([
            [
                {
                    id: `Ops-Box`,
                    kind: `ssh`,
                    config: { host: `ops.acme.dev`, port: `22`, user: `ada`, auth: `key`, privateKey: `KEY`, adminPasswordOf: `user` },
                },
            ],
        ]);
        expect(form.probeResult.value).toEqual({ checked: true, ok: false, message: `Permission denied (publickey).` });
        expect(test.probing.value).toBe(false);
    });

    it(`drops a second press while the first is still out, and clears the last answer as it starts`, async () => {
        let answer: (probe: CapabilityProbe) => void = () => undefined;
        const { form, test } = testOn(SSH, () => new Promise((resolve) => (answer = resolve)));
        form.probeResult.value = { checked: true, ok: false, message: `an older answer` };

        const first = test.runProbe();
        void test.runProbe();
        expect([test.probing.value, probe.mock.calls.length]).toEqual([true, 1]);
        expect(form.probeResult.value).toBeUndefined();

        answer({ checked: true, ok: true, message: `Connected.` });
        await first;
        expect([test.probing.value, form.probeResult.value?.message]).toEqual([false, `Connected.`]);
    });

    it(`is offered over a stored connection whose service can be asked, until it says no test exists`, async () => {
        const { test } = testOn(MCP, async () => ({ checked: false, ok: false, message: `Nothing to test for this connection.` }), STORED);
        expect(test.canProbe.value).toBe(true);

        await test.runProbe();
        expect(test.canProbe.value).toBe(false);

        // A new connection is asked about by the press that adds it; an SSH host has nothing to be asked with.
        expect(testOn(MCP, async () => ANSWERED).test.canProbe.value).toBe(false);
        expect(testOn(SSH, async () => ANSWERED, { ...STORED, kind: `ssh` }).test.canProbe.value).toBe(false);
        expect(testOn(undefined, async () => ANSWERED).test.canProbe.value).toBe(false);
    });

    it(`says it could not test when the daemon refuses, and is ready to try again`, async () => {
        const { test } = testOn(
            MCP,
            async () => {
                throw new Error(`sandbox unreachable`);
            },
            STORED,
        );

        await test.runProbe();

        expect(test.failure.value).toEqual({ tone: `danger`, title: `Could not test that connection.`, detail: `sandbox unreachable` });
        expect([test.probing.value, test.canProbe.value]).toEqual([false, true]);
    });

    // The dial is the tile's: a form opened again mid-test finds it still out, and cannot send a second one.
    it(`is still testing on a form opened again while the first dial is out, and keeps how it ended`, async () => {
        let refuse: (error: Error) => void = () => undefined;
        const first = testOn(SSH, () => new Promise((_resolve, reject) => (refuse = reject)));
        const pressed = first.test.runProbe();
        first.scope.stop();

        const again = testOn(SSH, async () => ({ checked: true, ok: true, message: `Connected.` }));
        expect(again.test.probing.value).toBe(true);
        await again.test.runProbe();
        expect(probe).toHaveBeenCalledTimes(1);

        refuse(new Error(`sandbox unreachable`));
        await pressed;
        expect(again.test.probing.value).toBe(false);
        expect(again.test.failure.value?.detail).toBe(`sandbox unreachable`);
        // What it said belongs to the form that asked, and that one is gone.
        expect(again.form.probeResult.value).toBeUndefined();
    });
});
