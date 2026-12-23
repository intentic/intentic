import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { SandboxSummary } from "@intentic/api-contract";
import { computed, effectScope, type EffectScope, ref, shallowRef } from "vue";
import { initialConnection } from "../../../../client/sandbox/connection";
import { setDaemonBoot } from "../../../../client/sandbox/useDaemonBoot";
import { sandboxSummary } from "../../../../testing/sandboxSummary";
import { type OpenSandbox, sandboxWait, startSandboxWaits, useSandboxWait } from "./sandboxWait";
import { UNLEARNED, wakePace } from "./wakePace";

const active = shallowRef<SandboxSummary>();
const online = ref(false);
const reachable = ref(false);
const refused = shallowRef<OpenSandbox[`activeWakeRefused`][`value`]>();
const open: OpenSandbox = {
    active: computed(() => active.value),
    activeSandboxId: computed(() => active.value?.id),
    connection: computed(() => ({ ...initialConnection, phase: online.value ? (`online` as const) : (`retrying` as const) })),
    reachable: computed(() => reachable.value),
    activeWakeRefused: computed(() => refused.value),
};

const asleep = sandboxSummary({ id: `sb-1`, name: `acme`, sleep: { heardAt: `2026-12-23T10:00:00.000Z`, wakeable: true } });
const awake = sandboxSummary({ id: `sb-1`, name: `acme` });
const other = sandboxSummary({ id: `sb-2`, name: `beta` });

let scope: EffectScope;
const reading = () => scope.run(() => useSandboxWait(() => undefined, open))!;

// One clock for the gate and the lane's card, from the press to a sandbox that can be used.
describe(`the wait under way`, () => {
    beforeEach(() => {
        jest.useFakeTimers();
        localStorage.clear();
        resetSandboxScope();
        active.value = undefined;
        reachable.value = false;
        online.value = false;
        refused.value = undefined;
        scope = effectScope();
        scope.run(() => startSandboxWaits(open));
    });
    afterEach(() => {
        active.value = undefined;
        scope.stop();
        jest.useRealTimers();
    });

    it(`is a wake from the press on a sandbox known to sleep, and stays one when the list says it is up`, () => {
        active.value = asleep;
        expect(sandboxWait.value).toMatchObject({ sandboxId: `sb-1`, wake: true });
        active.value = awake;
        expect(sandboxWait.value?.wake).toBe(true);
    });

    it(`is no wake for a sandbox that is up and only slow to answer`, () => {
        active.value = awake;
        expect(sandboxWait.value?.wake).toBe(false);
    });

    it(`begins again for another sandbox, and ends when the open one can be used`, () => {
        active.value = asleep;
        active.value = other;
        expect(sandboxWait.value).toMatchObject({ sandboxId: `sb-2`, wake: false });
        reachable.value = true;
        expect(sandboxWait.value).toBeUndefined();
    });

    it(`teaches the next wake how long this one took`, () => {
        active.value = asleep;
        jest.setSystemTime(Date.now() + 6_000);
        reachable.value = true;
        expect(wakePace(`sb-1`, `own`).expectedMs).toBe(6_000);
    });

    it(`teaches nothing when the reader left before it ended`, () => {
        active.value = asleep;
        jest.setSystemTime(Date.now() + 6_000);
        active.value = other;
        reachable.value = true;
        expect(wakePace(`sb-1`, `own`)).toEqual(UNLEARNED.own);
    });

    it(`never turns the ring back, even over a stream that drops halfway through the boot`, () => {
        active.value = asleep;
        const read = reading();
        online.value = true;
        setDaemonBoot({ ready: false, startedAt: 0, steps: [{ key: `a`, label: `A`, state: `done` }] });
        const reached = read.value?.share ?? 0;
        expect(reached).toBeGreaterThan(0.9);
        online.value = false;
        expect(read.value).toMatchObject({ title: `Waking acme`, share: reached });
    });

    it(`stops reading as one once the platform refused the wake`, () => {
        active.value = asleep;
        const read = reading();
        refused.value = { sandboxId: `sb-1`, kind: `hours`, message: `` };
        expect(read.value).toBeUndefined();
    });
});
