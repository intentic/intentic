import { Delayer, type Periodic, startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller, ExtensionHealth } from "@intentic/extension-api";
import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import type { Detail, FixRequest, Item, Snapshot } from "../wire.js";
import { createAutoFixer } from "./auto.js";
import { type ForgeDaemon, type ForgeItem, itemRefOf } from "./daemon.js";
import { type FixOutcome, startItemAgent } from "./fix.js";
import type { Git } from "./fixed-by.js";
import { closedItem } from "./lanes.js";
import { type RoundOutcome, runRound } from "./round.js";
import { itemIn, snapshotOf } from "./snapshot.js";
import type { StateDocument } from "./state.js";
import { wakeOn } from "./wake.js";

/* THE BACKEND'S ONE SERVICE, which the view's routes and the agent's tools call: the rounds of reading the forges, the
   snapshot, an item read whole, and the presses. A round runs every five minutes, and within a minute of a nudge: the
   forge's own webhook (the core hears it and says an issue or pull request moved, on the CI feed), a run finishing on a
   pull request's head, a press here. After a round the agent press is pressed for the items that ask for it and nobody
   was ever on (auto.ts), while the owner keeps this extension's job on the model ladder. Every write on the forge is a
   person's press, held to a maintainer by the routes; nothing here writes on its own. */

const EVERY_MS = 5 * 60_000;
const FIRST_MS = 5_000;
// A nudge waits this long for the rest of a burst (a push fires several hooks), and never longer than a minute.
const NUDGE_MS = 10_000;
const NUDGE_CEILING_MS = 60_000;
// Items read whole kept in memory, by id and the time the forge says each last moved.
const DETAILS_KEPT = 200;

export interface ServiceDeps {
    readonly daemon: ForgeDaemon;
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
    // The item whole: its description, comments and, for a pull request, what it changes; as the forge says it, and as
    // the view shows it.
    readonly whole: (item: Item) => Promise<ForgeItem>;
    readonly detail: (item: Item) => Promise<Detail>;
    // The connected account's login on a repository's forge.
    readonly login: (repo: string) => Promise<string | undefined>;
    // A round now, answered when it ends.
    readonly refresh: () => Promise<void>;
    // A round within a minute, for a caller that does not wait.
    readonly nudge: () => void;
    readonly heard: (events: readonly CiFeedEvent[]) => void;
    readonly fix: (item: Item, request: FixRequest, caller: ExtensionCaller | undefined) => Promise<FixOutcome>;
    readonly comment: (item: Item, body: string) => Promise<void>;
    readonly close: (item: Item, comment: string | undefined) => Promise<void>;
    readonly reopen: (item: Item) => Promise<void>;
    readonly merge: (item: Item, sha: string | undefined) => Promise<void>;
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

// A batch of alerts carries all the forge says of it, so there is nothing more to read.
const NOTHING_MORE: ForgeItem = { state: `open`, body: ``, comments: [] };

/** The item whole as the view shows it, each comment marked by whether the connected account wrote it. */
const detailOf = (read: ForgeItem, login: string | undefined): Detail => {
    const detail: Detail = {
        body: read.body,
        comments: read.comments.map((comment) => {
            const out: Detail[`comments`][number] = {
                body: comment.body,
                createdAt: comment.createdAt,
                own: login !== undefined && comment.author === login,
            };
            if (comment.author !== undefined) {
                out.author = comment.author;
            }
            if (comment.association !== undefined) {
                out.association = comment.association;
            }
            if (comment.url !== undefined) {
                out.url = comment.url;
            }
            return out;
        }),
    };
    if (read.diff !== undefined) {
        detail.diff = read.diff;
    }
    return detail;
};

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

// The agent press with nobody pressing (auto.ts): the plain press, as the extension. One pass at a time, off the
// round's own clock, so a person's Refresh never waits on an agent starting.
// `fresh`: what a round just turned up, left to the listener first. An automation woken on it is joined to the item by
// the next round, which then starts nothing; with none listening, the next round starts its agent.
const unaskedPresses = (deps: ServiceDeps, snapshot: Service[`snapshot`], fix: Service[`fix`]): ((fresh: ReadonlySet<string>) => void) => {
    const auto = createAutoFixer({
        jobs: deps.daemon.jobs,
        items: async () => (await snapshot()).items,
        roster: deps.daemon.roster,
        archivedIds: deps.daemon.archivedIds,
        fix: (item) => fix(item, {}, undefined),
        now: deps.now,
        log: deps.log,
    });
    let passing: Promise<void> | undefined;
    return (fresh) => {
        passing ??= auto
            .pass(fresh)
            .then(
                () => undefined,
                (error: Error) => deps.log(`a pass of starting agents without a press failed: ${errorMessage(error)}`),
            )
            .finally(() => {
                passing = undefined;
            });
    };
};

export const createService = (deps: ServiceDeps): Service => {
    let lastRound: RoundOutcome | undefined;
    let periodic: Periodic | undefined;
    const nudges = new Delayer<void>(NUDGE_MS, { maxWaitMs: NUDGE_CEILING_MS, unref: true });
    const readWhole = wholeReader(deps.daemon);
    let heads = new Set<string>();
    const alertsAskedAt = new Map<string, number>();

    const login = async (repo: string): Promise<string | undefined> => (await deps.state.read()).repos[repo]?.login;

    const snapshot = async (): Promise<Snapshot> =>
        snapshotOf(
            await deps.state.read(),
            await deps.daemon.roster(),
            (await deps.daemon.repos()).map((repo) => repo.repo),
        );

    const fix = async (item: Item, request: FixRequest, caller: ExtensionCaller | undefined): Promise<FixOutcome> => {
        const detail = await readWhole(item).catch((error: Error) => {
            deps.log(`could not read ${item.id} whole, so its agent starts from its title alone: ${errorMessage(error)}`);
            return undefined;
        });
        return startItemAgent(deps.daemon, item, request, { login: await login(item.repo), now: deps.now(), caller, detail });
    };

    const pressUnasked = unaskedPresses(deps, snapshot, fix);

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
        const wake = { daemon: deps.daemon, state: deps.state, log: deps.log, now: deps.now, login: (repo: string) => state.repos[repo]?.login };
        for (const [item, transition] of outcome.transitions) {
            void wakeOn(wake, item, transition);
        }
        if (only === undefined) {
            pressUnasked(new Set(outcome.transitions.map(([item]) => item.id)));
        }
    };

    // A round that starts after this call: one already running may have read the forge before what the caller knows.
    const fresh = async (): Promise<void> => {
        if (periodic === undefined) {
            await round();
            return;
        }
        if (periodic.running) {
            // allow(silent-catch): the round in flight failing says nothing about the next one, which is the one awaited.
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
        whole: readWhole,
        detail: async (item) => detailOf(await readWhole(item), await login(item.repo)),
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
        fix,
        ...writesOf(deps, round, nudge),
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
            periodic?.dispose();
            nudges.dispose();
        },
        health: () => healthOf(lastRound),
    };
};
