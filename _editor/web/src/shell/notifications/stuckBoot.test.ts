// The card for a sandbox that answers while a step of its boot never ends: what it says, and that it is said once.
import "@intentic/testing/dom";
import { effectScope, type EffectScope, ref } from "vue";
import { sandboxIs } from "../../testing/sandboxAnswering";

const gated = ref(false);
jest.doMock(`../../features/sandbox/gates/workspaceShown`, () => ({ useSandboxGateState: () => ({ gated }) }));
const { setDaemonBoot } = await import("../../client/sandbox/useDaemonBoot");
const { useNotifications } = await import("../../workbench/notifications/notifications");
const { holdStuckBoot } = await import("./stuckBoot");

const step = { key: `rootRepo`, label: `Preparing the workspace repo`, state: `running` as const };
const areas = { files: `open`, terminals: `open`, settings: `open`, agents: `opening`, extensions: `opening`, automations: `opening` };
const { notifications } = useNotifications();
const cards = () => notifications.value.filter(({ id }) => id === `sandbox-stuck-boot`);

let scope: EffectScope;
beforeEach(() => {
    gated.value = false;
    sandboxIs(`online`);
    scope = effectScope();
    scope.run(() => holdStuckBoot(() => ({ meta: {}, params: {} })));
});
afterEach(() => {
    scope.stop();
    sandboxIs(`idle`);
    setDaemonBoot(undefined);
});

it(`names the step and what works meanwhile, over a workspace on screen, until it is put away`, () => {
    setDaemonBoot({ ready: false, startedAt: 0, steps: [step], areas });
    expect(cards()).toEqual([]);

    setDaemonBoot({ ready: false, startedAt: 0, steps: [{ ...step, overdue: true }], areas });
    expect(cards()[0]).toMatchObject({
        tone: `warning`,
        detail: `Stuck on “Preparing the workspace repo”. Files, terminals and settings work meanwhile. If it stays like this, restart the sandbox.`,
    });
    // A page the gate stands in front of: the gate says it.
    gated.value = true;
    expect(cards()).toEqual([]);
    gated.value = false;

    cards()[0]?.dismiss?.();
    expect(cards()).toEqual([]);
});

it(`promises nothing where a daemon that opens all at once is stuck`, () => {
    setDaemonBoot({ ready: false, startedAt: 0, steps: [{ ...step, overdue: true }] });
    expect(cards()[0]?.detail).toBe(`Stuck on “Preparing the workspace repo”. If it stays like this, restart the sandbox.`);
});
