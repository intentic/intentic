import { resetSandboxScope } from "@intentic/extension-api";
import { bootSteps, daemonReady, setDaemonBoot } from "./useDaemonBoot";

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
