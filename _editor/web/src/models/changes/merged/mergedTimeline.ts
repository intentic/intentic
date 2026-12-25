import type { MergedCommit, MergedSession } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { LEAKED_TAIL } from "@intentic/sandbox-contract/text/model-answer";
import { dayOf } from "@intentic/ui/clock";

// THE HISTORY PANEL'S TIMELINE (features/workspace/changes/history): what was merged, a day at a time, one row per session.
//
// A row is WHAT CHANGED, in its commit's own few words, and when: one text, shut or open. The sentence written for the
// people using it says the same at twice the length (92 characters against 52 at the median, 2026-12-25), so it only
// decides how much a row stands out; the session is named after what was asked of it, which is often something else
// ("Explain muffin-h4tn code increase" made generated files leave the line counts), and waits for the press that opens it.

/** How much of the eye a row asks for. */
export type RowWeight =
    // One of the few of its day a reader should not miss.
    | "headline"
    | "plain"
    // Housekeeping: nobody using what was changed would notice.
    | "small";

/** What kind of change it is, off its commits' own type. */
export type RowKind = "breaking" | "new" | "fix" | "change";

export interface MergedRow {
    readonly type: "row";
    readonly key: string;
    /** Its newest merge. */
    readonly at: number;
    /** What changed, in a few words. */
    readonly lead: string;
    /** The person or program whose it is, where no session made it. */
    readonly by: string | undefined;
    readonly kind: RowKind;
    readonly weight: RowWeight;
    /** Newest first. */
    readonly commits: readonly MergedCommit[];
    /** The sessions whose chats can be opened from it. */
    readonly sessions: readonly MergedSession[];
    /** The repository it went into, where that is not the one most of the timeline is about. */
    readonly elsewhere: string | undefined;
    readonly additions: number;
    readonly deletions: number;
    /** Every commit of it was taken back since. */
    readonly reverted: boolean;
}

/** A version's release, standing where its commit does: what is above it is not released yet. */
export interface ReleaseMark {
    readonly type: "release";
    readonly key: string;
    readonly at: number;
    readonly tags: readonly string[];
}

/** The rest of a day, behind one line at its foot. */
export interface DayFold {
    readonly type: "fold";
    readonly key: string;
    readonly rows: readonly MergedRow[];
}

export interface TimelineDay {
    /** Local midnight. */
    readonly day: number;
    readonly entries: readonly (MergedRow | ReleaseMark | DayFold)[];
}

// A day's worth of emphasis, and all that a busy day shows: past a handful, everything stands out and nothing does.
const HEADLINES_A_DAY = 5;
// Rows past which a day shows only what mattered most (2026-12-24: this workspace merged 104 sessions' work in one).
const BUSY_DAY = 10;
// Lines, generated files left out, past which a change is worth knowing about whatever its commit says of it: a
// repository's language migration carries no note, since nobody using it would notice.
const BIG_LINES = 3_000;
// One or two small rows are shorter than a line saying they were left out.
const FOLD_FROM = 3;

// A conventional subject's head, by the types there are: "Note: the port moved" is a sentence, not a type.
const HEADER = /^(?<type>feat|fix|perf|refactor|chore|ci|tests?|docs|style|build|revert)(?:\([^)]*\))?!?:\s+(?<text>\S.*)$/iu;
// The types that say nobody using it would notice.
const INTERNAL = new Set([`refactor`, `chore`, `ci`, `test`, `tests`, `docs`, `style`, `build`]);
// What the sandbox commits of its own settings files (seams/config-commits), and a land nobody drafted a subject for.
const SETTINGS = `Settings: `;
const UNDRAFTED = `Agent: `;

const typeOf = (commit: MergedCommit): string | undefined => HEADER.exec(commit.subject)?.groups?.[`type`]?.toLowerCase();

// The forge's number a squash merge ends its subject with ("Restore the title (#80)"): the row opens on the change itself.
const PULL_NUMBER = /\s*\(#\d+\)$/u;

// A line of a list rather than of a paragraph: a capital first, and no full stop after its only sentence.
const asLine = (text: string): string => {
    const line = text.trim().replace(PULL_NUMBER, ``);
    const whole = line.indexOf(`.`) === line.length - 1 ? line.slice(0, -1) : line;
    return `${whole.charAt(0).toLocaleUpperCase()}${whole.slice(1)}`;
};

// What `git revert` calls its commit, around the subject it takes back.
const REVERT = /^Revert "(?<undone>.+)"$/u;

/** A commit's subject as a line: without its type and scope, or what a model leaked after it. */
export const plainSubject = (subject: string): string => {
    const clean = subject.replace(LEAKED_TAIL, ``).trim();
    const undone = REVERT.exec(clean)?.groups?.[`undone`];
    if (undone !== undefined) {
        return `Revert "${plainSubject(undone)}"`;
    }
    return asLine(HEADER.exec(clean)?.groups?.[`text`] ?? (clean.startsWith(UNDRAFTED) ? clean.slice(UNDRAFTED.length) : clean));
};

/** One time a session's work reached the main line. */
export interface Update {
    /** Its newest commit's sha. */
    readonly key: string;
    readonly at: number;
    readonly lead: string;
    readonly commits: readonly MergedCommit[];
}

// Work landing in several repositories is committed in each, seconds apart (2026-12-25: 30 at most), under one subject.
const ONE_LANDING_MS = 2 * 60_000;

/** A row's merges as the updates they were, newest first: a landing is one, however many repositories it reached. */
export const updatesOf = (commits: readonly MergedCommit[]): Update[] => {
    const updates: { key: string; at: number; subject: string; commits: MergedCommit[] }[] = [];
    for (const commit of commits) {
        const landing = updates.find(
            (update) => update.subject === commit.subject && update.at - commit.at < ONE_LANDING_MS && update.commits.every((other) => other.repo !== commit.repo),
        );
        if (landing === undefined) {
            updates.push({ key: commit.sha, at: commit.at, subject: commit.subject, commits: [commit] });
        } else {
            landing.commits.push(commit);
        }
    }
    return updates.map(({ key, at, subject, commits: held }) => ({ key, at, lead: plainSubject(subject), commits: held }));
};

const linesOf = ({ additions, deletions }: Pick<MergedCommit, "additions" | "deletions">): number => additions + deletions;

// The commit that speaks for the row: the newest a user would notice, else the biggest.
const speaker = (commits: readonly MergedCommit[]): MergedCommit =>
    commits.find((commit) => commit.breaking !== undefined) ??
    commits.find((commit) => commit.note !== undefined) ??
    commits.reduce((most, commit) => (linesOf(commit) > linesOf(most) ? commit : most));

const kindOf = (commits: readonly MergedCommit[]): RowKind => {
    if (commits.some((commit) => commit.breaking !== undefined)) {
        return `breaking`;
    }
    const types = commits.map(typeOf);
    return types.includes(`feat`) ? `new` : types.some((type) => type === `fix` || type === `perf`) ? `fix` : `change`;
};

const noticed = (commits: readonly MergedCommit[]): boolean => commits.some((commit) => commit.note !== undefined || commit.breaking !== undefined);

const housekeeping = (commit: MergedCommit): boolean =>
    commit.bot === true || commit.subject.startsWith(SETTINGS) || INTERNAL.has(typeOf(commit) ?? ``);

// What the reader wrote in the workspace themselves. They look for it here and know when they made it, while nothing the
// day is ranked by speaks for it: no note, no type, and no lines at all for a picture. So it is never folded, and takes
// no place from the work that is ranked (2026-12-25: two wallpapers saved that evening were one of 63 rows behind the line).
const isOwn = ({ commits }: Pick<MergedRow, "commits">): boolean => commits.some((commit) => commit.own === true);

const weightOf = (commits: readonly MergedCommit[], lines: number): RowWeight => {
    const written = commits.some((commit) => commit.bot !== true);
    if (written && (noticed(commits) || lines >= BIG_LINES)) {
        return `headline`;
    }
    return commits.every(housekeeping) && !isOwn({ commits }) ? `small` : `plain`;
};

const rowOf = (key: string, commits: readonly MergedCommit[], home: string | undefined, takenBack: ReadonlySet<string>): MergedRow | undefined => {
    const [newest] = commits;
    if (newest === undefined) {
        return undefined;
    }
    const sessions = [...new Map(commits.flatMap((commit) => commit.sessions).map((session) => [session.id, session])).values()];
    const additions = commits.reduce((sum, commit) => sum + commit.additions, 0);
    const deletions = commits.reduce((sum, commit) => sum + commit.deletions, 0);
    const reverted = commits.every((commit) => takenBack.has(commit.sha));
    return {
        type: `row`,
        key,
        at: newest.at,
        lead: plainSubject(speaker(commits).subject),
        by: sessions.length > 0 ? undefined : newest.author,
        kind: kindOf(commits),
        weight: reverted ? `plain` : weightOf(commits, additions + deletions),
        commits,
        sessions,
        elsewhere: commits.some((commit) => commit.repo === home) ? undefined : newest.repo,
        additions,
        deletions,
        reverted,
    };
};

// The commits a standing revert took back: one reverted again (git's "Reapply") is back in.
const takenBackIn = (commits: readonly MergedCommit[]): ReadonlySet<string> => {
    const undone = new Set<string>();
    // Newest first, so a revert is known to stand before what it reverted is reached.
    for (const commit of commits) {
        if (commit.reverts !== undefined && !undone.has(commit.sha)) {
            undone.add(commit.reverts);
        }
    }
    return undone;
};

const commonest = (values: readonly string[]): string | undefined => {
    const counts = new Map<string, number>();
    for (const value of values) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return [...counts].reduce<[string, number] | undefined>((most, each) => (most === undefined || each[1] > most[1] ? each : most), undefined)?.[0];
};

// How much a change is to a reader of the day: what breaks and what a user would notice, new things over fixes, and size on
// a scale where ten times the lines is one step, so a rewrite of the whole repository outranks a small note.
const crucial = (row: MergedRow): number =>
    Number(row.kind === `breaking`) * 2 + Number(noticed(row.commits)) * 1.5 + Number(row.kind === `new`) * 0.5 + Math.log10(linesOf(row) + 1);

// Releases with nothing left between them once a day is folded are said on one line, newest first.
const joinReleases = (entries: readonly (MergedRow | ReleaseMark)[]): (MergedRow | ReleaseMark)[] => {
    const joined: (MergedRow | ReleaseMark)[] = [];
    for (const entry of entries) {
        const last = joined.at(-1);
        if (entry.type === `release` && last?.type === `release`) {
            joined[joined.length - 1] = { ...last, tags: [...last.tags, ...entry.tags] };
        } else {
            joined.push(entry);
        }
    }
    return joined;
};

// The rows a day shows. A quiet one shows them all, but for a few or more of housekeeping; a busy one the handful that
// mattered most, since what a reader brings to a day of a hundred merges is which of them to know about, and with them
// whatever the reader did themselves.
const shownOf = (rows: readonly MergedRow[]): ReadonlySet<MergedRow> => {
    const own = rows.filter(isOwn);
    const others = rows.filter((row) => !isOwn(row));
    const small = others.filter((row) => row.weight === `small`);
    const told = small.length === rows.length ? others : others.filter((row) => row.weight !== `small`);
    if (others.length > BUSY_DAY) {
        return new Set([...own, ...told.toSorted((one, other) => crucial(other) - crucial(one)).slice(0, HEADLINES_A_DAY)]);
    }
    return new Set(small.length >= FOLD_FROM ? [...own, ...told] : rows);
};

const dayEntries = (rows: readonly MergedRow[], releases: readonly ReleaseMark[], day: number): TimelineDay[`entries`] => {
    const shown = shownOf(rows);
    const headlines = new Set(
        [...shown].filter((row) => row.weight === `headline`).toSorted((one, other) => crucial(other) - crucial(one)).slice(0, HEADLINES_A_DAY),
    );
    const drawn = rows.map((row): MergedRow => (row.weight === `headline` && !headlines.has(row) ? { ...row, weight: `plain` } : row));
    const rest = drawn.filter((_, index) => !shown.has(rows[index]!));
    return [
        ...joinReleases([...drawn.filter((_, index) => shown.has(rows[index]!)), ...releases].toSorted((one, other) => other.at - one.at)),
        ...(rest.length > 0 ? [{ type: `fold`, key: `fold:${String(day)}`, rows: rest } satisfies DayFold] : []),
    ];
};

/**
 * What was merged as the timeline draws it, newest day first. A session's merges of one day are one row, across the
 * repositories they reached; one that goes on for weeks has a row on each day it merged something, so a day holds what
 * happened on it. `within` keeps the open project's repositories only.
 */
export const mergedTimeline = (all: readonly MergedCommit[], within: (repo: string) => boolean = () => true): TimelineDay[] => {
    const commits = all.filter((commit) => within(commit.repo));
    const takenBack = takenBackIn(commits);
    const home = commonest(commits.map((commit) => commit.repo));
    const days = new Map<number, Map<string, MergedCommit[]>>();
    for (const commit of commits) {
        const day = dayOf(commit.at);
        const rows = days.get(day) ?? new Map<string, MergedCommit[]>();
        // One commit may take in several sessions' work: it goes under the first, and the row names them all. A program's
        // runs of a day are one row too: a formatter's ten commits say one thing.
        const key = commit.sessions[0]?.id ?? (commit.bot === true ? `bot:${commit.author ?? ``}` : commit.sha);
        rows.set(key, [...(rows.get(key) ?? []), commit]);
        days.set(day, rows);
    }
    return [...days]
        .toSorted(([one], [other]) => other - one)
        .map(([day, grouped]) => {
            const rows = [...grouped].flatMap(([key, of]) => rowOf(`${String(day)}:${key}`, of, home, takenBack) ?? []);
            const releases = [...grouped.values()].flat().flatMap((commit): ReleaseMark[] =>
                commit.tags === undefined ? [] : [{ type: `release`, key: `release:${commit.sha}`, at: commit.at, tags: commit.tags }],
            );
            return { day, entries: dayEntries(rows, releases, day) };
        });
};
