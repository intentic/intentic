import type { DeviceRun, RunOutput, RunTerminal } from "@intentic/sandbox-contract/schemas/run-targets";
import { DEMO_RUN_TARGETS } from "../account/settings";
import type { Doors } from "../doors";

// The Run view's computers. A start answers the terminal session the build and the launch run in, named as the daemon
// names a run's job session, for the editor to open. On ada-pc the shop's desktop app is running from a build three lands
// old (its Restart lights), its isolated twin fell over and is being built again, the workspace root's kiosk runs, and a
// program an agent started there with app_start, which no run.json names, runs beside them. Of the jobs, which this sandbox
// lists for a computer whatever state that is in, one is done, one is at work and one failed.

const AT = Date.UTC(2026, 9, 31, 9, 0);

const demoRuns = (): DeviceRun[] => [
    {
        device: `ada-pc`,
        id: `desktop-4f1c2a`,
        name: `desktop`,
        state: `running`,
        said: `running, pid 4120`,
        startedAt: new Date(AT).toISOString(),
        repo: `web`,
        ports: [7880],
        startedBy: `the Apps view`,
        builtFrom: { commit: `a91c3e2f04b7d15e`, changed: 4, at: new Date(AT - 120_000).toISOString() },
        landsSince: 3,
    },
    // Started by an agent's turn with app_start: no run.json names it, and the computer lists it all the same.
    {
        device: `ada-pc`,
        id: `price-sync-77aa01`,
        name: `price-sync.exe`,
        state: `running`,
        said: `running, pid 7020`,
        startedAt: new Date(AT - 2_700_000).toISOString(),
        ports: [],
        startedBy: `conversation "Supplier price sync"`,
    },
    // The workspace root's kiosk, started from the Apps view twenty minutes ago and still up.
    {
        device: `ada-pc`,
        id: `kiosk-2d7e90`,
        name: `kiosk`,
        state: `running`,
        said: `running, pid 6312`,
        startedAt: new Date(AT - 1_200_000).toISOString(),
        repo: `root`,
        ports: [],
        startedBy: `the Apps view`,
    },
    {
        device: `ada-pc`,
        id: `desktop-isolated-9b0e11`,
        name: `desktop-isolated`,
        state: `ended`,
        said: `exited with code 101`,
        exitCode: 101,
        startedAt: new Date(AT - 3_600_000).toISOString(),
        endedAt: new Date(AT - 3_590_000).toISOString(),
        ports: [],
    },
    {
        device: `ada-pc`,
        id: `job-till`,
        name: `till-update`,
        state: `ended`,
        said: `ada-pc runs 4.2.0`,
        exitCode: 0,
        startedAt: new Date(AT - 1_900_000).toISOString(),
        endedAt: new Date(AT - 700_000).toISOString(),
        repo: `web`,
        ports: [],
    },
    { device: `build-box`, id: `job-tags`, name: `price-tags`, state: `running`, said: ``, startedAt: new Date(AT - 240_000).toISOString(), repo: `web`, ports: [] },
    {
        device: `ada-air`,
        id: `job-photos`,
        name: `backup-photos`,
        state: `ended`,
        said: `Copy the photos: ada-air does not answer, neither on the shop's network nor through its own connection`,
        exitCode: 1,
        startedAt: new Date(AT - 5_400_000).toISOString(),
        endedAt: new Date(AT - 5_340_000).toISOString(),
        repo: `web`,
        ports: [],
    },
    // Its work is on no computer: on the sandbox's lane.
    {
        device: `sandbox`,
        id: `job-help`,
        name: `help-pages`,
        state: `ended`,
        said: `41 pages published`,
        exitCode: 0,
        startedAt: new Date(AT - 900_000).toISOString(),
        endedAt: new Date(AT - 600_000).toISOString(),
        repo: `web`,
        ports: [],
    },
];

const TERMINALS: Readonly<Record<string, RunTerminal[]>> = {
    "ada-pc": [{ repo: `web`, target: `desktop-isolated`, session: `job-run-web-desktop-isolated-ada-pc` }],
    "build-box": [{ repo: `web`, target: `price-tags`, session: `job-run-web-price-tags-build-box` }],
};

const DEMO_LOG = [
    `shop 0.14.2 starting`,
    `loaded 312 products from the local cache`,
    `listening on 127.0.0.1:7880`,
    `client 127.0.0.1:52114 connected`,
    `GET /api/cart 200 3ms`,
];

const PHOTOS_LOG = [`Look for the laptop`, `looking on the shop's network`, `Copy the photos: ada-air does not answer, neither on the shop's network nor through its own connection`];

export const runsDoors = {
    targets: () => DEMO_RUN_TARGETS,
    start: ({ repo, target, device }) => ({ session: `run-${repo}-${target}-${device}`.replaceAll(/[^a-zA-Z0-9_-]/gu, `-`) }),
    // The running desktop app, followed again in a terminal of its own.
    attach: ({ repo, target, device }) => ({ session: `job-run-${repo}-${target}-${device}`.replaceAll(/[^a-zA-Z0-9-]/gu, `-`) }),
    // desktop-isolated is being built again in its terminal, so its row offers that terminal and a Stop.
    active: ({ device }) => ({
        runs: demoRuns().filter((run) => run.device === device),
        terminals: TERMINALS[device] ?? [],
    }),
    stop: ({ target, id }) => ({ stopped: [{ id: id ?? `${target}-4f1c2a`, text: `Stopped ${id ?? target}, with everything it started.` }] }),
    output: ({ id, since }) => {
        const run = demoRuns().find((entry) => entry.id === id);
        const log = id === `job-photos` ? PHOTOS_LOG : DEMO_LOG;
        const answer: RunOutput = { total: log.join(`\n`).length, lines: since === undefined ? log : [] };
        if (run !== undefined) {
            answer.run = run;
        }
        return answer;
    },
} satisfies Doors<`runs`>;
