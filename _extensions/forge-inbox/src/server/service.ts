import { Delayer, type Periodic, startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller, ExtensionHealth, ExtensionServerApi, Problem, ProblemAttempt } from "@intentic/extension-api";
import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import { type Detail, fixBase, type FixRequest, type Item, type ScannersVerb, type Snapshot } from "../wire.js";
import { type ForgeDaemon, type ForgeFile, type ForgeItem, itemRefOf } from "./daemon.js";
import type { Git } from "./fixed-by.js";
import { closedItem } from "./lanes.js";
import { titleOf } from "./brief.js";
import { FORGE_FIX, problemOf, startsUnasked, type Transition, urgent, wakeMessageOf } from "./problems.js";
import { type RoundOutcome, runRound, withBlocks } from "./round.js";
import { itemIn, snapshotOf } from "./snapshot.js";
import type { StateDocument } from "./state.js";

/* THE BACKEND'S ONE SERVICE, which the view's routes and the agent's tools call: the rounds of reading the forges, the
   snapshot, an item read whole, and the presses. A round runs every five minutes, and within a minute of a nudge: the
   forge's own webhook (the core hears it and says an issue or pull request moved, on the CI feed), a run finishing on a
   pull request's head, a press here. After a round the sandbox is told that what an agent may start on without a press may
   have moved (problems.ts), and starts it while the owner keeps this extension's job on the model ladder. Every write on
   the forge is a person's press, held to a maintainer by the routes; nothing here writes on its own. */

const EVERY_MS = 5 * 60_000;
const FIRST_MS = 5_000;
// A nudge waits this long for the rest of a burst (a push fires several hooks), and never longer than a minute.
const NUDGE_MS = 10_000;
const NUDGE_CEILING_MS = 60_000;
// Items read whole kept in memory, by id and the time the forge says each last moved.
const DETAILS_KEPT = 200;

export interface ServiceDeps {
    readonly daemon: ForgeDaemon;
    // The sandbox's agents on problems (`api.problems`).
    readonly problems: ExtensionServerApi["problems"];
    readonly state: StateDocument;
    readonly git: Git;
    readonly dirOf: (repo: string) => string;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

// A press the item does not take now, or the forge refused for a reason the reader can act on (a merge blocked).
export class ActionRefused extends Error {}

export interface Service {
    readonly snapshot: () => Promise<Snapshot>;
    readonly item: (id: string) => Promise<Item | undefined>;
    // The item whole (its description, comments and, for a pull request, what it changes) as an agent is given it: the
    // words of whoever is blocked left out; and as the view shows it.
    readonly given: (item: Item) => Promise<ForgeItem>;
    readonly detail: (item: Item) => Promise<Detail>;
    // One file a pull request changes, before and after; undefined for a path it does not change.
    readonly file: (item: Item, path: string) => Promise<ForgeFile | undefined>;
    // The connected account's login on a repository's forge.
    readonly login: (repo: string) => Promise<string | undefined>;
    // A round now, answered when it ends.
    readonly refresh: () => Promise<void>;
    // A round within a minute, for a caller that does not wait.
    readonly nudge: () => void;
    readonly heard: (events: readonly CiFeedEvent[]) => void;
    readonly fix: (item: Item, request: FixRequest, caller: ExtensionCaller | undefined) => Promise<ProblemAttempt>;
    readonly comment: (item: Item, body: string) => Promise<void>;
    readonly close: (item: Item, comment: string | undefined) => Promise<void>;
    readonly reopen: (item: Item) => Promise<void>;
    readonly merge: (item: Item, sha: string | undefined) => Promise<void>;
    // GitHub's dependency alerts for these repositories: switched on, or left off and never asked about again.
    readonly scanners: (verb: ScannersVerb, repos: readonly string[]) => Promise<void>;
    readonly start: () => void;
    readonly stop: () => void;
    readonly health: () => ExtensionHealth;
}

const healthOf = (round: RoundOutcome | undefined): ExtensionHealth => {
    if (round === undefined) {
        return { state: `starting`, detail: `reading the forges for the first time` };
    }
    if (round.repos > 0 && round.failing.length === round.repos) {
        return { state: `degraded`, detail: `the forge could not be read for ${round.failing.join(`, `)}: Issues & PRs says why` };
    }
    return { state: `ok` };
};

// What stands in a blocked person's words.
const LEFT_OUT = `(Left out: whoever wrote this is blocked in this sandbox.)`;

// An item whole as an agent is given it. Somebody new kept out by a flood of new accounts is still read: only one blocked
// by name is not.
const givenReader =
    (daemon: ForgeDaemon, whole: (item: Item) => Promise<ForgeItem>): ((item: Item) => Promise<ForgeItem>) =>
    async (item) => {
        const read = await whole(item);
        const blocked = await daemon.blocked(read.comments.map((comment) => comment.parameters));
        const leaves = (at: number): boolean => blocked.has(at) && blocked.get(at)?.kind !== `newcomers`;
        return { ...read, comments: read.comments.map((comment, at) => (leaves(at) ? { ...comment, body: LEFT_OUT } : comment)) };
    };

// A batch of alerts carries all the forge says of it, so there is nothing more to read.
const NOTHING_MORE: ForgeItem = { state: `open`, body: ``, comments: [] };

/** The item whole as the view shows it, each comment marked by whether the connected account wrote it. */
const detailOf = (read: ForgeItem, login: string | undefined): Detail => ({
    body: read.body,
    comments: read.comments.map(({ body, createdAt, author, association, url }) => ({
        body,
        createdAt,
        author,
        association,
        url,
        own: login !== undefined && author === login,
    })),
    diff: read.diff,
});

// Whether a CI frame says something on the board may have moved: an item's own hook, or a run on a pull request's head.
const movesBoard = (event: CiFeedEvent, heads: ReadonlySet<string>): boolean =>
    event.kind === `item` || (event.kind === `run` && heads.has(`${event.run.repo}\u0000${event.run.branch}`));

// An item read whole, kept by id until the forge says it moved (its `updatedAt`), the oldest let go past DETAILS_KEPT.
const wholeReader = (daemon: ForgeDaemon): ((item: Item) => Promise<ForgeItem>) => {
    const details = new Map<string, { readonly updatedAt: number; readonly read: ForgeItem }>();
    return async (item) => {
        if (item.alerts !== undefined) {
            return NOTHING_MORE;
        }
        const kept = details.get(item.id);
        if (kept !== undefined && kept.updatedAt === item.updatedAt) {
            return kept.read;
        }
        const read = await daemon.item(itemRefOf(item));
        details.delete(item.id);
        details.set(item.id, { updatedAt: item.updatedAt, read });
        if (details.size > DETAILS_KEPT) {
            const oldest = details.keys().next().value;
            if (oldest !== undefined) {
                details.delete(oldest);
            }
        }
        return read;
    };
};

type Writes = Pick<Service, `comment` | `close` | `reopen` | `merge`>;

// The forge writes, each a person's press the routes let through: the board follows at once (a closed item kept a day
// with Reopen, a merged one gone), and the next round says what the forge says.
const writesOf = (deps: ServiceDeps, reread: (repo: string) => Promise<void>, nudge: () => void): Writes => {
    // Drops an item from its repository's open list, as a close or a merge leaves it, before the next round says so.
    const dropOpen = async (item: Item): Promise<void> => {
        await deps.state.update((state) => ({
            ...state,
            items: { ...state.items, [item.repo]: (state.items[item.repo] ?? []).filter((held) => held.id !== item.id) },
        }));
    };
    return {
        comment: async (item, body) => {
            await deps.daemon.comment(itemRefOf(item), body);
            nudge();
        },
        close: async (item, comment) => {
            await deps.daemon.close(itemRefOf(item), comment);
            await deps.state.update((state) => ({ ...state, closed: { ...state.closed, [item.id]: closedItem(item, deps.now()) } }));
            await dropOpen(item);
            nudge();
        },
        reopen: async (item) => {
            await deps.daemon.reopen(itemRefOf(item));
            await deps.state.update((state) => {
                const closed = { ...state.closed };
                delete closed[item.id];
                return { ...state, closed };
            });
            // Read its repository again now, so the item is back on the board in its lane when the press answers.
            await reread(item.repo).catch((error: Error) => deps.log(`could not read ${item.repo} again after a reopen: ${errorMessage(error)}`));
        },
        merge: async (item, sha) => {
            const merged = await deps.daemon.merge(item.repo, item.number, sha ?? item.pull?.headSha);
            if (!merged.merged) {
                throw new ActionRefused(merged.message ?? `${item.host === `gitlab` ? `GitLab` : `GitHub`} would not merge it.`);
            }
            await dropOpen(item);
            nudge();
        },
    };
};

// GitHub's dependency alerts, a person's one answer for every repository they saw listed. Each is asked for by itself, so
// one GitHub refuses leaves the rest switched on, and is said in its words.
const scannersOf =
    (deps: ServiceDeps, reread: (repos: readonly string[]) => void): Service[`scanners`] =>
    async (verb, repos) => {
        if (verb === `leave`) {
            await deps.state.update((state) => ({ ...state, leftOff: [...new Set([...state.leftOff, ...repos])] }));
            return;
        }
        const on: string[] = [];
        const refusals: string[] = [];
        for (const repo of repos) {
            try {
                await deps.daemon.alertsOn(repo);
                on.push(repo);
            } catch (error) {
                refusals.push(`${repo}: ${errorMessage(error)}`);
            }
        }
        // Gone from the question at once; the next round reads what GitHub found.
        await deps.state.update((state) => ({
            ...state,
            repos: Object.fromEntries(Object.entries(state.repos).map(([name, repo]) => [name, on.includes(name) ? { ...repo, off: repo.off?.filter((kind) => kind === `code-scanning`) } : repo])),
        }));
        reread(on);
        if (refusals.length > 0) {
            throw new ActionRefused(refusals.join(`\n`));
        }
    };

interface AgentDesk {
    readonly fix: Service[`fix`];
    // Hands what a round turned up to the listener and, after a whole one, tells the sandbox that what is owed an agent may have moved.
    readonly turnedUp: (transitions: RoundOutcome[`transitions`], whole: boolean) => void;
    readonly dispose: () => void;
}

// The agents on items, through the sandbox's own service for them (`api.problems`): a press, what an agent may start on
// without one, and the wake that hands an item to whichever automation listens.
const agentDesk = (deps: ServiceDeps, snapshot: Service[`snapshot`], given: Service[`given`], login: Service[`login`]): AgentDesk => {
    // An item as its agent is told it, from its title alone when the forge will not give the rest just now.
    const told = async (item: Item) => {
        const detail = await given(item).catch((error: Error) => {
            deps.log(`could not read ${item.id} whole, so its agent is told its title alone: ${errorMessage(error)}`);
            return undefined;
        });
        return [detail, { login: await login(item.repo), now: deps.now() }] as const;
    };
    const problem = async (item: Item): Promise<Problem> => problemOf(item, ...(await told(item)));

    // What the last whole round turned up, left to the listener first: an automation woken on it is joined to the item by
    // the next round, which then starts nothing; with none listening, the next round's agent is this item's.
    let turned: ReadonlySet<string> = new Set();
    const desk = deps.problems.source({
        job: FORGE_FIX,
        owed: async () =>
            (await snapshot()).items
                .filter((item) => !turned.has(item.id) && startsUnasked(item))
                .map((item) => ({ id: fixBase(item.id), since: item.updatedAt, title: titleOf(item), url: item.url, parameters: item.parameters ?? [], urgent: urgent(item), problem: () => problem(item) })),
    });

    // The conversation the wake opened is kept by item, so the row shows that agent too.
    const wake = async (item: Item, transition: Transition): Promise<void> => {
        // A blocked one wakes nobody, so the forge is not asked for the rest of it; the sandbox still hears it came.
        const words: Awaited<ReturnType<typeof told>> = item.blocked === undefined ? await told(item) : [undefined, { login: undefined, now: deps.now() }];
        const woken = await desk.wake(wakeMessageOf(item, transition, ...words));
        if (woken !== undefined) {
            await deps.state.update((state) => ({ ...state, woken: { ...state.woken, [item.id]: woken } }));
        }
    };

    return {
        fix: async (item, request, caller) => desk.start(await problem(item), { as: caller, ...request }),
        turnedUp: (transitions, whole) => {
            for (const [item, transition] of transitions) {
                wake(item, transition).catch((error: Error) => deps.log(`could not keep who was woken on ${item.id}: ${errorMessage(error)}`));
            }
            if (whole) {
                turned = new Set(transitions.map(([item]) => item.id));
                desk.owedChanged();
            }
        },
        dispose: desk.dispose,
    };
};

export const createService = (deps: ServiceDeps): Service => {
    let lastRound: RoundOutcome | undefined;
    let periodic: Periodic | undefined;
    const nudges = new Delayer<void>(NUDGE_MS, { maxWaitMs: NUDGE_CEILING_MS, unref: true });
    const readWhole = wholeReader(deps.daemon);
    const given = givenReader(deps.daemon, readWhole);
    let heads = new Set<string>();
    const alertsAskedAt = new Map<string, number>();

    const login = async (repo: string): Promise<string | undefined> => (await deps.state.read()).repos[repo]?.login;

    const snapshot = async (): Promise<Snapshot> => {
        const board = snapshotOf(
            await deps.state.read(),
            await deps.daemon.roster(),
            (await deps.daemon.repos()).map((repo) => repo.repo),
        );
        return { ...board, items: await withBlocks(deps, board.items) };
    };

    const desk = agentDesk(deps, snapshot, given, login);

    const round = async (only?: string): Promise<void> => {
        const outcome = await runRound({ ...deps, alertsAskedAt }, only);
        if (only === undefined) {
            lastRound = outcome;
        }
        const state = await deps.state.read();
        heads = new Set(
            Object.values(state.items)
                .flat()
                .flatMap((item) => (item.pull === undefined ? [] : [`${item.repo}\u0000${item.pull.head}`])),
        );
        desk.turnedUp(outcome.transitions, only === undefined);
    };

    // A round that starts after this call: one already running may have read the forge before what the caller knows.
    const fresh = async (): Promise<void> => {
        if (periodic === undefined) {
            await round();
            return;
        }
        if (periodic.running) {
            // the round in flight failing says nothing about the next one, which is the one awaited.
            await periodic.runNow().catch(() => undefined);
        }
        await periodic.runNow();
    };

    const nudge = (): void => {
        nudges.trigger(fresh).catch((error: Error) => deps.log(`a round of reading the forges failed: ${errorMessage(error)}`));
    };

    return {
        snapshot,
        item: async (id) => itemIn(await deps.state.read(), await deps.daemon.roster(), id),
        given,
        detail: async (item) => detailOf(await readWhole(item), await login(item.repo)),
        file: async (item, path) => {
            const diff = (await readWhole(item)).diff;
            const file = diff?.changed.find((each) => each.path === path);
            if (file === undefined || diff?.from === undefined || diff.to === undefined) {
                return undefined;
            }
            return deps.daemon.file({ repo: item.repo, number: item.number, path, was: file.was, status: file.status, from: diff.from, to: diff.to });
        },
        login,
        refresh: () => {
            alertsAskedAt.clear();
            return fresh();
        },
        nudge,
        heard: (events) => {
            if (events.some((event) => movesBoard(event, heads))) {
                nudge();
            }
        },
        fix: desk.fix,
        ...writesOf(deps, round, nudge),
        scanners: scannersOf(deps, (repos) => {
            for (const repo of repos) {
                alertsAskedAt.delete(repo);
            }
            nudge();
        }),
        start: () => {
            periodic ??= startPeriodic({
                warmupMs: FIRST_MS,
                // allow(product-polling): a forge pushes only to a webhook the owner registered (the core's, which nudges a
                // round from the CI feed); without one, and for what no hook says (a review asked, checks turning), a
                // round reads each repository's open items every five minutes, one request a repository.
                everyMs: EVERY_MS,
                run: () => round(),
                onError: (error) => deps.log(`a round of reading the forges failed: ${errorMessage(error)}`),
            });
        },
        stop: () => {
            desk.dispose();
            periodic?.dispose();
            nudges.dispose();
        },
        health: () => healthOf(lastRound),
    };
};
