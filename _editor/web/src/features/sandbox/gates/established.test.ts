// Whether there is something of the last visit to paint, which a tree read while the daemon still opens is not.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { effectScope, type EffectScope, ref } from "vue";

const hasSnapshot = ref(false);
jest.doMock(`../../../models/workspace/tree/useWorkspaceTree`, () => ({ useWorkspaceTree: () => ({ hasSnapshot }) }));
const { setDaemonBoot } = await import("../../../client/sandbox/useDaemonBoot");
const { useSandboxEstablished } = await import("./established");

const opening = { ready: false, startedAt: 0, steps: [], areas: { files: `open`, agents: `opening` } };
const DONE = { ready: true, startedAt: 0, steps: [] };

let scope: EffectScope;
beforeEach(() => {
    hasSnapshot.value = false;
    resetSandboxScope();
    scope = effectScope();
});
afterEach(() => {
    scope.stop();
    setDaemonBoot(undefined);
});

it(`counts a tree read during a first boot only once the boot is over`, () => {
    const established = scope.run(useSandboxEstablished)!;
    setDaemonBoot(opening);
    hasSnapshot.value = true;
    expect(established.value).toBe(false);
    // Asked by a page mounted since, too.
    expect(scope.run(useSandboxEstablished)!.value).toBe(false);
    setDaemonBoot(DONE);
    expect(established.value).toBe(true);
});

it(`keeps the last visit's page through a boot`, () => {
    hasSnapshot.value = true;
    const established = scope.run(useSandboxEstablished)!;
    setDaemonBoot(opening);
    expect(established.value).toBe(true);
});
