import type { PanelSummary } from "@intentic/sandbox-contract/schemas/panels";
import type { DeviceRun, RepoRunTargets, RunTargetsList, RunTerminal } from "@intentic/sandbox-contract/schemas/run-targets";
import type { PreviewTarget } from "../../models/preview/previewModel";
import { type RunRow, runRowsOf, runsAt, SANDBOX, undeclaredRow } from "./runRows";

/* THE APPS VIEW'S LANES, one per place an app can run: the sandbox first, then each of the owner's computers. Pure:
   what every repository can run (runRows.ts), the live sandbox targets, the computers and what each one says runs on it
   in, lanes out. A lane answers "what runs here, and what could I start here":
   - `active`: what is running, starting (its build or push still going in a terminal) or fell over there. On a computer
     that is whatever the machine reports, whoever started it: a program no run.json names is listed too, by its own name.
     In the sandbox, likewise every app it serves that no row names: a port forwarded or left running for the person, a
     monorepo's `_apps/` instance (which also waits under `idle` while stopped).
     A job at work is among them, and one that failed.
   - `idle`: what can be started there and is not running, a job that is done included. A computer target appears on the
     lane of the computer its file names, or on every computer when it names none, so a lane is not a copy of every other
     lane.
   - `elsewhere`: the rest that could start on this computer, each set up for another one: one more machine on that app's
     card, and on the computer's own page everything it can run.
   - `runnable`: every computer target in scope, whatever computer it names: what makes a computer with nothing on it a lane.
   The page draws them turned about, an icon for each app with its places under it (own/ownApps.ts). */

export type RunDevice = RunTargetsList[`devices`][number];

// Why a computer cannot take a run now: asleep, an agent too old to run programs, or its switch off.
export type RunBlock = `offline` | `agentTooOld` | `switchOff`;

const blockOf = (device: RunDevice): RunBlock | undefined => {
    if (!device.online) {
        return `offline`;
    }
    if (!device.programs) {
        return `agentTooOld`;
    }
    return device.allowed ? undefined : `switchOff`;
};

// What one computer said runs on it (the daemon's `runs.active`); undefined while unread.
interface DeviceRunList {
    readonly runs: readonly DeviceRun[];
    readonly terminals: readonly RunTerminal[];
    readonly error?: string | undefined;
}

// running: up (or answering, in the sandbox). starting: a sandbox server not answering yet, or a computer's build, push
// or launch still going in its terminal. unknown: its process is alive but the computer cannot say it is this run.
// failed: its newest run there ended with a failing code. done: a job that ended well, its result still to be read. idle:
// nothing of it runs there.
export type RunState = `running` | `starting` | `unknown` | `failed` | `done` | `idle`;

export interface RunItem {
    // Unique within its lane: the repository and the row's key, or the computer's run id for a program no row names.
    readonly key: string;
    readonly repo: string | undefined;
    // What the repository declares; undefined for a program the computer runs that no run.json in scope names.
    readonly row: RunRow | undefined;
    // On a computer: the newest run of it there, and the terminal it is still being built or followed in.
    readonly run: DeviceRun | undefined;
    readonly terminal: RunTerminal | undefined;
    readonly state: RunState;
}

export interface RunnableTarget {
    readonly repo: string;
    readonly row: RunRow;
}

export interface RunLane {
    // SANDBOX, or the computer's id.
    readonly place: string;
    readonly device: RunDevice | undefined;
    readonly block: RunBlock | undefined;
    readonly active: readonly RunItem[];
    readonly idle: readonly RunItem[];
    // What could start here but names another computer; empty for the sandbox and for a computer that takes no run now.
    readonly elsewhere: readonly RunItem[];
    readonly runnable: readonly RunnableTarget[];
    // Why the computer's list could not be read, so an empty lane is not taken for "nothing runs there".
    readonly listError: string | undefined;
}

// One repository's run sources, as the view reads them.
export interface RunRepo {
    readonly repo: string;
    readonly declared: RepoRunTargets | undefined;
    readonly panel: PanelSummary | undefined;
}

interface RunLaneInput {
    // Every repository with something to run, in or out of scope: a computer's program is matched to its target by
    // name across all of them, so a program of a repository out of scope is not mistaken for one no file names.
    readonly repos: readonly RunRepo[];
    readonly live: readonly PreviewTarget[];
    readonly devices: readonly RunDevice[];
    readonly runsOn: (device: string) => DeviceRunList | undefined;
    // Whether the view shows a repository's runs now (the open project); undefined is a program no repository is known
    // for. Narrowed to one repository after (narrowLanes), so the picker can count every repository's runs.
    readonly inScope: (repo: string | undefined) => boolean;
    // The places with programs installed (apps/nativeApps.ts), by lane: SANDBOX or a computer's id. Each is a lane, for
    // its dock, even when nothing a repository declares runs there.
    readonly docked?: ReadonlySet<string> | undefined;
}

interface Declared {
    readonly repo: string;
    readonly row: RunRow;
}

// What needs the reader first: a failure, then what is still on its way, then what is up.
const ORDER = { failed: 0, starting: 1, unknown: 2, running: 3, done: 4, idle: 5 } as const satisfies Record<RunState, number>;
const atRest = (item: RunItem): boolean => item.state === `idle` || item.state === `done`;
export const byState = (left: RunItem, right: RunItem): number => ORDER[left.state] - ORDER[right.state];

const sandboxState = (row: RunRow): RunState => {
    const target = row.sandbox;
    if (target?.running !== true) {
        return `idle`;
    }
    return target.healthy ? `running` : `starting`;
};

const computerState = (run: DeviceRun | undefined, terminal: RunTerminal | undefined): RunState => {
    if (run?.state === `running`) {
        return `running`;
    }
    if (terminal !== undefined) {
        return `starting`;
    }
    if (run?.state === `unknown`) {
        return `unknown`;
    }
    return run?.exitCode !== undefined && run.exitCode !== 0 ? `failed` : `idle`;
};

// What the sandbox serves that no repository's row claims, each an app of its own: a forwarded port or a server an agent
// left for the person, and a monorepo's `_apps/` instance, running or not. A repository's own server counts only while it
// runs (stopped, Start's row stands for it); the public folder's page is Public's, not an app.
const undeclaredApps = (live: readonly PreviewTarget[], every: readonly Declared[]): RunItem[] => {
    const claimed = new Set(every.flatMap(({ row }) => (row.sandboxId === undefined ? [] : [row.sandboxId])));
    return live
        .filter((target) => !claimed.has(target.id) && (target.kind === `port` || target.kind === `app` || (target.kind === `repo` && target.running)))
        .map((target): RunItem => {
            const row = undeclaredRow(target);
            return { key: target.id, repo: target.repo, row, run: undefined, terminal: undefined, state: sandboxState(row) };
        });
};

const jobState = (run: DeviceRun | undefined): RunState => {
    if (run === undefined) {
        return `idle`;
    }
    if (run.state !== `ended`) {
        return `running`;
    }
    return run.exitCode === 0 ? `done` : `failed`;
};

// A job, on the lane of the computer it works on. This sandbox says how it goes, and needs nothing of the computer for it.
const jobItem = ({ repo, row }: Declared, list: DeviceRunList | undefined): RunItem => {
    const run = list?.runs.find((candidate) => candidate.repo === repo && candidate.name === row.name);
    const terminal = list?.terminals.find((open) => open.repo === repo && open.target === row.name);
    return { key: `${repo}/${row.key}`, repo, row, run, terminal, state: jobState(run) };
};

const sandboxItem = ({ repo, row }: Declared): RunItem => ({ key: `${repo}/${row.key}`, repo, row, run: undefined, terminal: undefined, state: sandboxState(row) });

// The sandbox's own apps, and the jobs for a computer it does not know, which have no lane of their own to be on.
const sandboxLane = (rows: readonly Declared[], strangers: readonly RunItem[], known: ReadonlySet<string>, runsOn: RunLaneInput[`runsOn`]): RunLane => {
    const items = [
        ...rows.filter(({ row }) => runsAt(row, SANDBOX)).map(sandboxItem),
        ...rows.flatMap((entry) => (entry.row.job && entry.row.device !== undefined && !known.has(entry.row.device) ? [jobItem(entry, runsOn(entry.row.device))] : [])),
        ...strangers,
    ];
    return {
        place: SANDBOX,
        device: undefined,
        block: undefined,
        active: items.filter((item) => !atRest(item)).toSorted(byState),
        idle: items.filter(atRest),
        elsewhere: [],
        runnable: [],
        listError: undefined,
    };
};

const READINESS = { ready: 0, agentTooOld: 1, switchOff: 1, offline: 2 } as const satisfies Record<RunBlock | `ready`, number>;

// Whether an idle target is listed on this computer's lane: the computer its file names, or every one when it names
// none or names one this sandbox does not know.
const placedOn = (row: RunRow, device: string, known: ReadonlySet<string>): boolean =>
    row.device === undefined || row.device === device || !known.has(row.device);

const computerLane = (device: RunDevice, scoped: readonly Declared[], every: readonly Declared[], input: RunLaneInput): RunLane => {
    const block = blockOf(device);
    const list = input.runsOn(device.id);
    const runs = list?.runs ?? [];
    const known = new Set(input.devices.map((candidate) => candidate.id));
    const targets = scoped.filter(({ row }) => row.computers);
    // A job is ready whatever blocks the lane.
    const jobs = scoped.filter(({ row }) => row.job && row.device === device.id).map((entry) => jobItem(entry, list));
    const claimed = new Set(jobs.flatMap(({ run }) => (run === undefined ? [] : [run.id])));
    const items = targets.map(({ repo, row }): RunItem => {
        // The machine lists newest first; a run started before this sandbox last came up names no repository.
        const run = runs.find((candidate) => candidate.name === row.name && (candidate.repo === undefined || candidate.repo === repo));
        if (run !== undefined) {
            claimed.add(run.id);
        }
        const terminal = list?.terminals.find((open) => open.repo === repo && open.target === row.name);
        return { key: `${repo}/${row.key}`, repo, row, run, terminal, state: computerState(run, terminal) };
    });
    // Programs running there that no target in scope claimed: an agent's app_start, a terminal's `devices start`, or a
    // target of a repository whose file has since changed. Kept to the scope by the repository they were started from.
    const strangers = runs
        .filter((run) => run.state !== `ended` && !claimed.has(run.id))
        .map((run): RunItem => {
            const repo = run.repo ?? every.find(({ row }) => (row.computers || row.job) && row.name === run.name)?.repo;
            return { key: `run:${run.id}`, repo, row: undefined, run, terminal: undefined, state: computerState(run, undefined) };
        })
        .filter((item) => input.inScope(item.repo));
    const idle = items.filter((item) => item.state === `idle`);
    // On a computer that cannot take a run, only what names it waits for it: the rest can run elsewhere.
    const waitsHere = (item: RunItem): boolean =>
        item.row !== undefined && (block === undefined ? placedOn(item.row, device.id, known) : item.row.device === device.id);
    return {
        place: device.id,
        device,
        block,
        active: [...[...jobs, ...items].filter((item) => !atRest(item)), ...strangers].toSorted(byState),
        idle: [...jobs.filter(atRest), ...idle.filter(waitsHere)],
        elsewhere: block === undefined ? idle.filter((item) => !waitsHere(item)) : [],
        runnable: targets,
        listError: list?.error,
    };
};

export const runLanesOf = (input: RunLaneInput): RunLane[] => {
    const every = input.repos.flatMap(({ repo, declared, panel }) => runRowsOf(repo, declared, panel, input.live).map((row): Declared => ({ repo, row })));
    const scoped = every.filter(({ repo }) => input.inScope(repo));
    const sandbox = sandboxLane(
        scoped,
        undeclaredApps(input.live, every).filter((item) => input.inScope(item.repo)),
        new Set(input.devices.map((device) => device.id)),
        input.runsOn,
    );
    const computers = input.devices
        .map((device) => computerLane(device, scoped, every, input))
        // A computer is a lane while something in scope can run on one, or while it runs something of the scope's, or while
        // programs are installed on it (its dock). One that cannot take a run is otherwise a lane only while a target
        // waits for it by name: its card, not this view, is where it is set up.
        .filter(
            (lane) =>
                lane.active.length + lane.idle.length > 0 || (lane.block === undefined && lane.runnable.length > 0) || input.docked?.has(lane.place) === true,
        )
        // Those that can take a run first, then those refusing until a switch is turned, then those asleep; by name within.
        .toSorted((left, right) => READINESS[left.block ?? `ready`] - READINESS[right.block ?? `ready`] || left.place.localeCompare(right.place));
    const sandboxShown = sandbox.active.length + sandbox.idle.length > 0 || input.docked?.has(SANDBOX) === true;
    return [...(sandboxShown ? [sandbox] : []), ...computers];
};

const up = (item: RunItem): boolean => item.state === `running` || item.state === `unknown`;

// How many programs run across the lanes, of one repository when it is named: what the view's title row and the
// repository picker count.
export const runningCount = (lanes: readonly RunLane[], repo?: string): number =>
    lanes.reduce((sum, lane) => sum + lane.active.filter((item) => up(item) && (repo === undefined || item.repo === repo)).length, 0);

// A lane as one repository sees it: its rows. A program no repository is known for (an agent's app_start, a forwarded
// port) is never narrowed away: it may be this one's, and the rail's badge counts it.
export const narrowLane = (lane: RunLane, repo: string | undefined): RunLane =>
    repo === undefined
        ? lane
        : {
              ...lane,
              active: lane.active.filter((item) => item.repo === repo || item.repo === undefined),
              idle: lane.idle.filter((item) => item.repo === repo),
              elsewhere: lane.elsewhere.filter((item) => item.repo === repo),
              runnable: lane.runnable.filter((target) => target.repo === repo),
          };

// The lanes as one repository sees them: only the places it runs in or runs something on, and those with programs
// installed, which belong to the place and not to a repository.
export const narrowLanes = (lanes: readonly RunLane[], repo: string | undefined, docked?: ReadonlySet<string>): RunLane[] => {
    if (repo === undefined) {
        return [...lanes];
    }
    return lanes
        .map((lane) => narrowLane(lane, repo))
        .filter(
            (lane) =>
                lane.active.length > 0 || docked?.has(lane.place) === true || lane.idle.length > 0 || lane.runnable.length > 0,
        );
};

// How many programs up, starting or fallen over the narrowed lanes leave out: another repository's, which the rail's
// badge still counts, so the view says them beside its own count.
export const hiddenActive = (all: readonly RunLane[], narrowed: readonly RunLane[]): number => {
    const count = (lanes: readonly RunLane[]): number => lanes.reduce((sum, lane) => sum + lane.active.length, 0);
    return count(all) - count(narrowed);
};
