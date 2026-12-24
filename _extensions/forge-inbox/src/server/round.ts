import { errorMessage } from "@intentic/base/errors";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { Alert, Item, RepoState } from "../wire.js";
import { batched, batchItems } from "./alerts.js";
import type { ForgeDaemon, ForgeRepo } from "./daemon.js";
import { fixedByOf, type Git, readCommits } from "./fixed-by.js";
import { itemsOf } from "./lanes.js";
import type { Transition } from "./problems.js";
import { pruned, type State, type StateDocument } from "./state.js";

/* ONE ROUND: every mapped repository's open issues and pull requests read through the daemon (one read a repository),
   joined with the runs the Pipelines board shows and with the commits in the workspace that say they fix an issue, then
   kept. What appeared or started failing since the last round is handed back for the listener; an issue closed on the
   forge is simply no longer listed, so it leaves the board. A repository the forge would not answer keeps what it showed
   last, with the reason beside it. GitHub's security alerts are read beside them, less often, and cut into batches
   (alerts.ts). */

// Most wakes one round hands on: a repository whose issues arrive by the dozen does not open a dozen conversations at once.
const WAKES_PER_ROUND = 10;
// Blocked items handed on beside them, which the sandbox counts and starts nobody on: a flood of one blocked account's must
// not take the place of everybody else's.
const BLOCKED_PER_ROUND = 100;

/** Items with the block that keeps agents off each, as the sandbox holds them now. A sandbox that would not say leaves
 *  them unmarked: it compares each again itself before any agent starts. */
export const withBlocks = async ({ daemon, log }: { readonly daemon: Pick<ForgeDaemon, `blocked`>; readonly log: (message: string) => void }, items: readonly Item[]): Promise<Item[]> => {
    const blocked = await daemon.blocked(items.map((item) => item.parameters)).catch((error: Error) => {
        log(`could not ask which items are blocked, so none is marked: ${errorMessage(error)}`);
        return new Map<number, { readonly block: string }>();
    });
    return items.map(({ blocked: _before, ...item }, at) => {
        const block = blocked.get(at)?.block;
        return block === undefined ? item : { ...item, blocked: block };
    });
};

// How long a listing that still shows an item a person just closed from here is read as the forge being behind.
const CLOSE_SETTLES_MS = 60_000;

// How often a repository's security alerts are read. Rounds come as often as once a minute on a busy day, and each of
// these reads spends the REST allowance the agents' own `gh` shares; Refresh asks at once.
const ALERTS_EVERY_MS = 15 * 60_000;

export interface RoundDeps {
    readonly daemon: Pick<ForgeDaemon, `repos` | `items` | `alerts` | `ciRuns` | `blocked`>;
    // When each repository's alerts were last asked for (ms); an entry taken out is asked for on the next round.
    readonly alertsAskedAt: Map<string, number>;
    readonly state: StateDocument;
    readonly git: Git;
    // Where a repository's checkout is.
    readonly dirOf: (repo: string) => string;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

export interface RoundOutcome {
    readonly repos: number;
    readonly failing: readonly string[];
    readonly transitions: readonly (readonly [Item, Transition])[];
}

const commitUrlOf =
    (repo: ForgeRepo) =>
    (sha: string): string =>
        repo.host === `gitlab` ? `${repo.url}/-/commit/${sha}` : `${repo.url}/commit/${sha}`;

const repoStateOf = (repo: ForgeRepo, polledAt: number | undefined, truncated: boolean, problem: string | undefined): RepoState => {
    const state: RepoState = { repo: repo.repo, host: repo.host, project: repo.project, url: repo.url, truncated };
    if (repo.login !== undefined) {
        state.login = repo.login;
    }
    if (polledAt !== undefined) {
        state.polledAt = polledAt;
    }
    if (problem !== undefined) {
        state.problem = problem;
    }
    return state;
};

// `alerts` is absent when they were not asked for this round, or could not be read (`alertsProblem`): the last read stands.
type AlertsRead = { readonly alerts?: readonly Alert[]; readonly alertsProblem?: string };
type Read = ({ readonly ok: true; readonly items: Item[]; readonly truncated: boolean } & AlertsRead) | { readonly ok: false; readonly problem: string };

const readAlerts = async (deps: RoundDeps, repo: ForgeRepo): Promise<AlertsRead> => {
    if (repo.host !== `github` || deps.now() - (deps.alertsAskedAt.get(repo.repo) ?? 0) < ALERTS_EVERY_MS) {
        return {};
    }
    deps.alertsAskedAt.set(repo.repo, deps.now());
    try {
        return { alerts: await deps.daemon.alerts(repo.repo) };
    } catch (error) {
        deps.log(`could not read the security alerts of ${repo.project}: ${errorMessage(error)}`);
        return { alertsProblem: errorMessage(error) };
    }
};

const readRepo = async (deps: RoundDeps, repo: ForgeRepo, runs: readonly PipelineRun[]): Promise<Read> => {
    try {
        const { issues, pulls, truncated } = await deps.daemon.items(repo.repo);
        const { pushed, local } = await readCommits(deps.git, deps.dirOf(repo.repo));
        const fixedBy = fixedByOf(new Set(issues.map((issue) => issue.number)), pushed, local, commitUrlOf(repo));
        return { ok: true, items: itemsOf({ repo: repoStateOf(repo, undefined, truncated, undefined), issues, pulls, runs, fixedBy }), truncated, ...(await readAlerts(deps, repo)) };
    } catch (error) {
        return { ok: false, problem: errorMessage(error) };
    }
};

// An item a person closed from here a moment ago that the forge still lists open is the forge being behind; one listed
// open later than that was reopened there, and stops being kept as closed.
interface Settled {
    readonly items: Item[];
    readonly reopened: string[];
}
const settled = (state: State, items: readonly Item[], now: number): Settled => {
    const behind = (item: Item): boolean => {
        const closed = state.closed[item.id];
        return closed !== undefined && now - (closed.closedAt ?? 0) < CLOSE_SETTLES_MS;
    };
    return { items: items.filter((item) => !behind(item)), reopened: items.filter((item) => state.closed[item.id] !== undefined && !behind(item)).map((item) => item.id) };
};

/** What appeared or turned since the last round. A repository's first round only learns what is there: an install must
 *  not wake an agent on every issue already open. */
export const transitionsOf = (items: readonly Item[], seen: Readonly<Record<string, number>>, failing: Readonly<Record<string, string>>, firstRound: boolean): [Item, Transition][] =>
    firstRound
        ? []
        : items.flatMap((item): [Item, Transition][] => {
              if (seen[item.id] === undefined) {
                  return [[item, item.kind === `issue` ? `issue_new` : `pull_new`]];
              }
              const pull = item.pull;
              return pull !== undefined && pull.checks === `failure` && failing[item.id] !== pull.headSha ? [[item, `checks_failing`]] : [];
          });

export interface Kept {
    readonly state: State;
    readonly transitions: [Item, Transition][];
}

/** What one repository's read makes of the state, and what it turned up for the listener. */
export const keptRead = (state: State, repo: ForgeRepo, read: Read, now: number): Kept => {
    const before = state.repos[repo.repo];
    if (!read.ok) {
        return { state: { ...state, repos: { ...state.repos, [repo.repo]: repoStateOf(repo, before?.polledAt, before?.truncated ?? false, read.problem) } }, transitions: [] };
    }
    const { items, reopened } = settled(state, read.items, now);
    const transitions = transitionsOf(items, state.seen, state.failing, before?.polledAt === undefined);
    const seen = { ...state.seen };
    const failing = { ...state.failing };
    for (const item of items) {
        seen[item.id] ??= now;
        if (item.pull?.checks === `failure`) {
            failing[item.id] = item.pull.headSha;
        } else {
            delete failing[item.id];
        }
    }
    const closed = { ...state.closed };
    for (const id of reopened) {
        delete closed[id];
    }
    const repoState = repoStateOf(repo, now, read.truncated, undefined);
    const alertsProblem = read.alerts === undefined ? (read.alertsProblem ?? before?.alertsProblem) : undefined;
    if (alertsProblem !== undefined) {
        repoState.alertsProblem = alertsProblem;
    }
    const batches = read.alerts === undefined ? state.batches : batched(state.batches, repo.repo, read.alerts, now);
    const alertItems = read.alerts === undefined ? (state.items[repo.repo] ?? []).filter((item) => item.alerts !== undefined) : batchItems(batches, repoState, read.alerts);
    return {
        state: { ...state, repos: { ...state.repos, [repo.repo]: repoState }, items: { ...state.items, [repo.repo]: [...items, ...alertItems] }, seen, failing, closed, batches },
        transitions,
    };
};

// A repository no longer mapped to a forge leaves the board with its items.
const forgetGone = (state: State, live: ReadonlySet<string>): State => ({
    ...state,
    repos: Object.fromEntries(Object.entries(state.repos).filter(([repo]) => live.has(repo))),
    items: Object.fromEntries(Object.entries(state.items).filter(([repo]) => live.has(repo))),
    batches: Object.fromEntries(Object.entries(state.batches).filter(([, batch]) => live.has(batch.repo))),
});

/** Reads the repositories named (every mapped one by default) and keeps what they hold now. */
export const runRound = async (deps: RoundDeps, only?: string): Promise<RoundOutcome> => {
    const repos = await deps.daemon.repos();
    const live = new Set(repos.map((repo) => repo.repo));
    const reading = only === undefined ? repos : repos.filter((repo) => repo.repo === only);
    const runs = await deps.daemon.ciRuns().catch((error: Error) => {
        deps.log(`could not read the Pipelines board's runs, so no failing check is joined to it this round: ${errorMessage(error)}`);
        return [];
    });
    const failing: string[] = [];
    const transitions: [Item, Transition][] = [];
    for (const repo of reading) {
        const read = await readRepo(deps, repo, runs);
        if (!read.ok) {
            failing.push(repo.repo);
            deps.log(`could not read ${repo.project} on ${repo.host}: ${read.problem}`);
        }
        await deps.state.update((state) => {
            const kept = keptRead(state, repo, read, deps.now());
            transitions.push(...kept.transitions);
            return kept.state;
        });
    }
    await deps.state.update((state) => pruned(only === undefined ? forgetGone(state, live) : state, deps.now()));
    const marked = await withBlocks(deps, transitions.map(([item]) => item));
    const turned = transitions.flatMap(([, transition], at): [Item, Transition][] => {
        const item = marked[at];
        return item === undefined ? [] : [[item, transition]];
    });
    const open = turned.filter(([item]) => item.blocked === undefined);
    if (open.length > WAKES_PER_ROUND) {
        deps.log(`${open.length} issues and pull requests appeared or started failing at once; the first ${WAKES_PER_ROUND} are handed to the listener, the rest only shown`);
    }
    return { repos: reading.length, failing, transitions: [...open.slice(0, WAKES_PER_ROUND), ...turned.filter(([item]) => item.blocked !== undefined).slice(0, BLOCKED_PER_ROUND)] };
};
