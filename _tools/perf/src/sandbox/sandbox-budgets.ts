import type { Budget } from "../baseline.js";

const only = (scenario: string, metric: string): Pick<Budget, "reads" | "value"> => ({
    reads: [scenario],
    value: (measured) => measured[scenario]![metric]!,
});

/**
 * What a whole sandbox may cost, after the reliability design's budget table (2026-12). Most limits there are ones the
 * daemon does not keep yet: `unmet` says where it stands and why. Times are read on a CI runner that has other work, so a
 * limit on where it stands today is wide: it fails on a sandbox that got worse, not on a busy morning.
 */
export const SANDBOX_BUDGETS: readonly Budget[] = [
    {
        name: "slow-disk: the daemon's longest main-loop pause, ms",
        claim: "a slow disk never stops the daemon answering: nothing on its main loop waits for a sync",
        ...only("slow-disk", "loop.worstPauseMs"),
        max: 100,
        // 983 to 3,098 on 2026-12-31. In an owner's sandbox one pause was 5.2 s.
        unmet: { today: 8_000, because: "SQLite writes the conversations database on the daemon's one thread, and its syncs come three in a row" },
    },
    {
        name: "idle: memory of the whole sandbox, kB",
        // 447,874 to 493,975 on 2026-12-31, with no gateway connected. The design's limit is no more than today, so a tenth
        // above it, for what V8 has not collected when it is read.
        claim: "what is rebuilt for reliability is paid for within the memory a sandbox holds today",
        ...only("idle", "memory.allKb"),
        max: 540_000,
    },
    {
        name: "idle: memory of the extensions' backends, kB",
        // 111,230 to 117,136 on 2026-12-31, in one process. The design measured 123 MB with the backends in one thread that
        // names the culprit, 330 MB with a thread each and 575 MB with a process each.
        claim: "the image's own backends share one runtime; only a faulty one is given its own",
        ...only("idle", "memory.extensionHostKb"),
        max: 160_000,
    },
    {
        name: "daemon-kill: until the daemon is ready again, ms",
        claim: "a daemon that died is back before anybody has reloaded the page",
        ...only("daemon-kill", "daemon.readyMs"),
        max: 3_000,
        // 4,141 to 4,584 on 2026-12-31, on a busy machine.
        unmet: { today: 12_000, because: "netd waits one to two seconds before it starts the next daemon, and the start itself takes two more" },
    },
    {
        name: "daemon-kill: longest time without a file read, ms",
        claim: "files are served by a process that outlives the daemon",
        ...only("daemon-kill", "files.gapMs"),
        // Ten reads' worth of the scenario's 50 ms, so one slow read is no gap.
        max: 500,
        unmet: { today: 12_000, because: "the daemon itself reads every file it serves" },
    },
    {
        name: "download: CPU ms per GB",
        claim: "a file goes from the disk to the network without passing through JavaScript",
        ...only("download", "cpu.msPerGb"),
        max: 500,
        // 6,260 to 7,415 on 2026-12-31 with other work on the machine; the reliability design read 4,500 on an idle one.
        unmet: { today: 14_000, because: "Node copies the file out of the disk and into a socket to netd, which copies it once more" },
    },
];
