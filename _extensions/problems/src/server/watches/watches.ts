import type { Watch } from "../../wire.js";
import { type Check, CHECKS_FILE, faultsOf, type LastCommit } from "./checks.js";
import type { FeedConnection } from "../daemon.js";
import type { Declaration } from "./declared.js";
import { feedOf } from "./feeds.js";
import { read } from "./fetch.js";
import type { Reading, State, Watched } from "./state.js";

/* EVERYTHING WATCHED, one shape for a check, a feed and a checks file that cannot be read, and one round of reading
   what is due. */

const FEED_EVERY_MS = 60_000;
// A feed's own service restarts now and then; its problems stand meanwhile.
const FEED_HOLD_MS = 15 * 60_000;

export interface Source {
    readonly watched: Watched;
    readonly everyMs: number;
    readonly shown: Pick<Watch, "kind" | "name" | "repo" | "url">;
    // Its answer, or `unreachable` when nobody answered.
    readonly take: (now: number) => Promise<Omit<Reading, "watched"> & { readonly unreachable?: boolean }>;
}

const checkSource = (repo: string, check: Check, lastCommit: LastCommit): Source => ({
    watched: { key: `check:${repo}:${check.name}`, where: check.name, severity: check.severity, title: check.name, url: check.url, hint: check.hint, holdMs: check.for },
    everyMs: check.every,
    shown: { kind: `check`, name: check.name, repo, url: check.url },
    take: async (now) => {
        const answer = await read(check.url);
        return `unreachable` in answer
            ? { faults: [`No answer: ${answer.unreachable}`], unreachable: true }
            : { faults: await faultsOf(check, answer, now, (named, paths, before) => lastCommit(named ?? repo, paths, before)) };
    },
});

const feedSource = ({ id, url, key }: FeedConnection): Source => ({
    watched: { key: `feed:${id}`, where: id, severity: `warning`, title: `${id} cannot be read`, url, holdMs: FEED_HOLD_MS },
    everyMs: FEED_EVERY_MS,
    shown: { kind: `feed`, name: id, url },
    take: async () => {
        const answer = await read(url, key === `` ? {} : { authorization: `Bearer ${key}` });
        if (`unreachable` in answer) {
            return { faults: [`No answer: ${answer.unreachable}`], unreachable: true };
        }
        const feed = feedOf(answer);
        return `fault` in feed ? { faults: [feed.fault] } : { faults: [], problems: feed.problems };
    },
});

const brokenFile = (repo: string, broken: string): Source => ({
    watched: { key: `file:${repo}`, where: repo, severity: `warning`, title: `${CHECKS_FILE} cannot be used`, holdMs: 0 },
    everyMs: 0,
    shown: { kind: `check`, name: CHECKS_FILE, repo, url: `` },
    take: async () => ({ faults: [broken] }),
});

export const sourcesOf = (declared: readonly Declaration[], feeds: readonly FeedConnection[], lastCommit: LastCommit): readonly Source[] => [
    ...feeds.map(feedSource),
    ...declared.flatMap(({ repo, checks, broken }) => (broken === undefined ? checks.map((check) => checkSource(repo, check, lastCommit)) : [brokenFile(repo, broken)])),
];

// A round lands a moment early or late on its minute.
const EARLY_MS = 5_000;
const due = ({ watched, everyMs }: Source, state: State, now: number): boolean => now - (state.watches[watched.key]?.readAt ?? 0) >= everyMs - EARLY_MS;

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

/** What the sources due now say. Nothing at all when none of several hosts answered: then it is this sandbox that is
 *  offline, which says nothing of them. */
export const readDue = async (sources: readonly Source[], state: State, now: number, all = false): Promise<readonly Reading[]> => {
    const taken = await Promise.all(sources.filter((source) => all || due(source, state, now)).map(async (source) => ({ source, reading: await source.take(now) })));
    const asked = taken.filter(({ source }) => source.shown.url !== ``);
    const offline = new Set(asked.map(({ source }) => hostOf(source.shown.url))).size > 1 && asked.every(({ reading }) => reading.unreachable === true);
    return (offline ? taken.filter(({ source }) => source.shown.url === ``) : taken).map(({ source, reading }) => ({ watched: source.watched, faults: reading.faults, problems: reading.problems }));
};

/** How each watched thing stands, for the view. */
export const watchesOf = (sources: readonly Source[], state: State): readonly Watch[] =>
    sources.map(({ watched, shown }) => {
        const standing = state.watches[watched.key];
        const open = state.open.some((each) => each.watch === watched.key && each.told === undefined);
        return { key: watched.key, ...shown, state: standing?.readAt === undefined ? `unread` : open ? `problem` : standing.failingSince === undefined ? `ok` : `failing`, readAt: standing?.readAt };
    });
