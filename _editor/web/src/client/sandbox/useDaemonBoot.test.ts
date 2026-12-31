import { resetSandboxScope } from "@intentic/extension-api";
import { areaReady, bootSteps, daemonReady, setDaemonBoot, stuckBoot } from "./useDaemonBoot";

// Assuming NOT ready of a daemon that has said nothing (not connected yet, or too old to) would gate every query on a
// fact nobody has reported, which is a workspace that never opens.
it(`holds reads only while the daemon says its boot is still converging, and forgets that on a switch`, () => {
    resetSandboxScope();
    expect(daemonReady.value).toBe(true);
    setDaemonBoot(undefined);
    expect(daemonReady.value).toBe(true);

    const converging = { ready: false, startedAt: 1_000, steps: [{ key: `registry`, label: `Loading conversations`, state: `running` as const }] };
    setDaemonBoot(converging);
    expect([daemonReady.value, bootSteps.value.length]).toEqual([false, 1]);
    // A failed step degrades one subsystem and the gate still opens.
    setDaemonBoot({ ...converging, ready: true, steps: [{ key: `sshHosts`, label: `Linking ssh hosts`, state: `failed`, ms: 3 }] });
    expect(daemonReady.value).toBe(true);

    setDaemonBoot(converging);
    resetSandboxScope();
    expect([daemonReady.value, bootSteps.value]).toEqual([true, []]);
});

// One stuck step of a daemon that opens in areas holds what needs it, and the reader is told which and what is not held.
it(`opens an area ahead of the rest of the boot, and names the step the rest is stuck on`, () => {
    resetSandboxScope();
    const step = { key: `rootRepo`, label: `Preparing the workspace repo`, state: `running` as const };
    const areas = { files: `open`, terminals: `open`, settings: `degraded`, agents: `opening`, extensions: `opening`, automations: `opening` };
    setDaemonBoot({ ready: false, startedAt: 1_000, steps: [step], areas });
    expect([areaReady(`files`), areaReady(`settings`), areaReady(`agents`), areaReady(undefined)]).toEqual([true, true, false, false]);
    expect(stuckBoot.value).toBeUndefined();

    setDaemonBoot({ ready: false, startedAt: 1_000, steps: [{ ...step, overdue: true }], areas });
    expect(stuckBoot.value).toEqual({
        step: `rootRepo`,
        label: `Preparing the workspace repo`,
        closed: [`agents`, `extensions`, `automations`],
        open: [`files`, `terminals`, `settings`],
    });

    // A daemon that opens all at once says nothing of areas: each is as ready as the whole.
    setDaemonBoot({ ready: false, startedAt: 1_000, steps: [step] });
    expect(areaReady(`files`)).toBe(false);
});
