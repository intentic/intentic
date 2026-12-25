import type { HostCrashEvent } from "@intentic/sandbox-contract/schemas/hosts";
import { BOOT_AT, STARTED_AT } from "./memory-incident.testing.js";
import { CRASH_REPORTED_WITHIN_MS, crashesDuring, describePreviousRun, previousRunOf, restartCost } from "./restart-record.js";

const BOOT = "2026-11-02T19:36:45.094Z";
const crash = (at: string, kind: HostCrashEvent["kind"], code: string): HostCrashEvent => ({ id: `${code}@${at}`, at, kind, code });
const reset = crash("2026-11-02T19:30:52.000Z", "gpu-reset", "LiveKernelEvent 141");
const powerOff = crash("2026-11-02T19:35:10.000Z", "host-crash", "Kernel-Power 41");

test("a run's crashes are those from its start to just after the boot that followed it", () => {
    const late = crash(new Date(Date.parse(BOOT) + CRASH_REPORTED_WITHIN_MS + 1).toISOString(), "gpu-reset", "Display 4101");
    const before = crash("2026-11-02T18:00:00.000Z", "host-crash", "Kernel-Power 41");
    expect(crashesDuring([before, reset, powerOff, late], "2026-11-02T18:43:11.917Z", BOOT)).toEqual([reset, powerOff]);
});

test("a named ending refines only a kill, and without its post-mortem still says who did it", () => {
    const refine = (marker: Parameters<typeof previousRunOf>[0]["marker"]): string => previousRunOf({ marker, intent: undefined, now: BOOT_AT, namedEnding: "oom-victim" }).ended;
    expect(refine({ state: "running", pid: 65, startedAt: STARTED_AT })).toBe("oom-victim");
    expect(refine({ state: "exited", pid: 65, startedAt: STARTED_AT, exitCode: 0, graceful: true })).toBe("stopped");
    expect(refine(undefined)).toBe("unknown");
    expect(describePreviousRun({ ended: "netd-stuck", graceful: false })).toBe(
        "was killed by netd, which found it not answering (an event loop stopped for five minutes, or a start that never said hello)",
    );
    expect(describePreviousRun({ ended: "oom-victim", graceful: false })).toBe("was killed by the kernel's OOM killer, which chose the daemon itself");
});

test("a cut turn is told what became of /tmp: kept, gone, or gone but for the entries put back", () => {
    const rebuilt = { ended: "stopped", graceful: true, containerRestarted: true, tmpCleared: true } as const;
    expect(restartCost(rebuilt)).toContain("/tmp was emptied, so anything written there is gone.");
    expect(restartCost(rebuilt, 12)).toContain("/tmp was emptied; entries put back: 12. One that is not there now is gone.");
    expect(restartCost({ ...rebuilt, tmpCleared: false })).toContain("/tmp was kept.");
});
