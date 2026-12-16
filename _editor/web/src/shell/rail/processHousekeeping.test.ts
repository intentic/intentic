// A This-computer setup that ends while no rail is drawn (a window narrowed below the phone breakpoint, a guest's): the
// account's list is still asked for again, so the new sandbox's tile comes without a reload, and the setup is still put
// away once its sandbox is on the list, its tile marked ready. Nothing here mounts a rail: the runner does it alone.
import type { SandboxSummary } from "@intentic/api-contract";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import type { ProcessAction, ProcessReport } from "../../app/environments/processes/processReport";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { forgetPutAway, type HousekeepingSeams, startProcessHousekeeping } from "./processHousekeeping";

const setup = (state: ProcessReport[`state`], sandboxId = `fresh`): ProcessReport => ({
    id: `sandbox-setup:${sandboxId}`,
    kind: `sandbox-setup`,
    state,
    origin: `app`,
    subject: sandboxId,
    sandboxId,
});

const world = () => {
    const list = shallowRef<readonly ProcessReport[]>([]);
    const sandboxes = ref<readonly SandboxSummary[]>([sandboxSummary({ id: `open`, lastSeenAt: `2026-12-16T08:00:00Z` })]);
    const acted: string[] = [];
    const ready: string[] = [];
    let asked = 0;
    const seams: HousekeepingSeams = {
        list,
        sandboxes,
        activeSandboxId: ref(`open`),
        act: (report: ProcessReport, act: ProcessAction) => void acted.push(`${act} ${report.id}`),
        refresh: async () => {
            asked += 1;
        },
        markReady: (sandboxId) => void ready.push(sandboxId),
    };
    const scope = effectScope(true);
    scope.run(() => startProcessHousekeeping(seams));
    return { list, sandboxes, acted, ready, asked: () => asked, stop: () => scope.stop() };
};

afterEach(forgetPutAway);

it(`asks for the account's list again as a setup ends, and puts it away once its sandbox is there, marked ready`, async () => {
    const at = world();
    at.list.value = [setup(`running`)];
    await nextTick();
    expect(at.asked()).toBe(0);

    at.list.value = [setup(`done`)];
    await nextTick();
    expect({ asked: at.asked(), acted: at.acted }).toEqual({ asked: 1, acted: [] });

    // The list answered with the sandbox, checked in.
    at.sandboxes.value = [...at.sandboxes.value, sandboxSummary({ id: `fresh`, lastSeenAt: `2026-12-16T09:00:00Z` })];
    await nextTick();
    expect({ acted: at.acted, ready: at.ready }).toEqual({ acted: [`dismiss sandbox-setup:fresh`], ready: [`fresh`] });

    // The app's list repeats itself before it answers the press: put away once.
    at.list.value = [{ ...setup(`done`), at: 2 }];
    await nextTick();
    expect(at.acted).toHaveLength(1);
    at.stop();
});

it(`puts away the open sandbox's own setup without marking it ready, since the reader is in it`, async () => {
    const at = world();
    at.list.value = [setup(`done`, `open`)];
    await nextTick();
    expect({ acted: at.acted, ready: at.ready }).toEqual({ acted: [`dismiss sandbox-setup:open`], ready: [] });
    at.stop();
});
