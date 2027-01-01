import { formatWhen, timeAgo } from "@intentic/extension-ui/format";
import { t } from "./i18n.js";
import { atWork, owedOf } from "./owed";
import { type Item, refOf } from "./wire";

/* HOW THE VIEW READS THE SNAPSHOT: which section an item sits in, in the order they owe a decision, the repositories in
   the order they ask, and the one line under a row's title. Pure, so the order that decides what a reader sees first is
   tested without a browser. */

export type SectionId = `fix` | `waiting` | `review` | `merge` | `working` | `others` | `blocked` | `closed`;

// Owed first (something to start, an agent waiting on the reader, a review asked of them, a merge), then what needs nobody.
const SECTION_ORDER: readonly SectionId[] = [`fix`, `waiting`, `review`, `merge`, `working`, `others`, `blocked`, `closed`];

export const sectionOf = (item: Item): SectionId => {
    switch (owedOf(item)) {
        case `unowned`:
        case `handed-back`:
        case `checks`:
            return `fix`;
        case `answer`:
        case `held`:
        case `ship`:
        case `close`:
            return `waiting`;
        case `review`:
            return `review`;
        case `merge`:
            return `merge`;
        case undefined:
            break;
    }
    if (item.lane === `closed`) {
        return `closed`;
    }
    if (atWork(item)) {
        return `working`;
    }
    return item.blocked === undefined ? `others` : `blocked`;
};

const byOrder = (left: Item, right: Item): number =>
    SECTION_ORDER.indexOf(sectionOf(left)) - SECTION_ORDER.indexOf(sectionOf(right)) || right.updatedAt - left.updatedAt;

export interface Section {
    readonly id: SectionId;
    readonly items: readonly Item[];
}

export const sectionsOf = (items: readonly Item[]): Section[] =>
    SECTION_ORDER.map((id) => ({ id, items: items.filter((item) => sectionOf(item) === id).toSorted((left, right) => right.updatedAt - left.updatedAt) })).filter(
        (section) => section.items.length > 0,
    );

export interface RepoGroup {
    readonly repo: string;
    readonly owed: number;
    readonly items: readonly Item[];
}

/** One group per repository, the one owing most first, its items in section order: the board's shape when the reader
 *  looks at every repository at once. */
export const repoGroupsOf = (items: readonly Item[], repos: readonly string[]): RepoGroup[] =>
    repos
        .map((repo) => {
            const own = items.filter((item) => item.repo === repo);
            return { repo, owed: own.filter((item) => owedOf(item) !== undefined).length, items: own.toSorted(byOrder) };
        })
        .filter((group) => group.items.length > 0)
        .toSorted((left, right) => right.owed - left.owed);

/** The labels worth drawing on a row: one every item in view wears tells the reader nothing about this one. */
export const telling = (item: Item, inView: readonly Item[]): readonly string[] =>
    inView.length < 3 ? item.labels : item.labels.filter((label) => !inView.every((other) => other.labels.includes(label)));

/** What stands between a pull request and a merge, or what is true of an issue, in a few words; undefined when the
 *  section already says it. */
export const factOf = (item: Item, now: number = Date.now()): string | undefined => {
    if (item.lane === `closed`) {
        return t(`describe.closedHere`);
    }
    if (item.batchAt !== undefined) {
        return item.batchAt > now ? t(`describe.nextBatch`, { when: formatWhen(item.batchAt, now) }) : t(`describe.nextBatchSoon`);
    }
    if (item.blocked !== undefined) {
        return t(`describe.blocked`);
    }
    if (item.fixedBy !== undefined) {
        return item.fixedBy.pushed ? t(`describe.fixedPushed`, { sha: item.fixedBy.sha.slice(0, 7) }) : t(`describe.fixedLocal`, { sha: item.fixedBy.sha.slice(0, 7) });
    }
    const pull = item.pull;
    if (pull === undefined) {
        return item.lane === `others` && item.assignees.length > 0 ? t(`describe.assigned`, { who: item.assignees.join(`, `) }) : undefined;
    }
    if (pull.draft) {
        return t(`describe.draft`);
    }
    if (item.lane === `pipelines`) {
        return t(`describe.onPipelines`);
    }
    if (item.lane === `author`) {
        return pull.review === `changes-requested` ? t(`describe.changesRequested`) : t(`describe.conflicts`);
    }
    if (item.lane === `others`) {
        if (pull.checks === `pending`) {
            return t(`describe.checksRunning`);
        }
        return pull.reviewers.length > 0 ? t(`describe.reviewOf`, { who: pull.reviewers.join(`, `) }) : t(`describe.reviewRequired`);
    }
    return item.lane === `merge` ? t(`describe.into`, { base: pull.base }) : undefined;
};

/** What an item goes by: its own title, or for a batch of alerts how much it still holds, which says what they are. */
export const titleOf = (item: Item): string => {
    if (item.alerts === undefined) {
        return item.title;
    }
    if (item.kind === `dependabot`) {
        const packages = new Set(item.alerts.map((alert) => alert.rule)).size;
        return t(`describe.dependabot`, { count: packages }, packages);
    }
    const count = item.alerts.length;
    return item.kind === `malware` ? t(`describe.malware`, { count }, count) : t(`describe.codeScanning`, { count }, count);
};

// "Bump vite from 6.2.4 to 6.3.1", as Dependabot and Renovate title one, a commit's type before it or not.
const BUMP = /^(?:\w+(?:\([^)]*\))?!?:\s*)?(?:bump|update)(?: dependency)? (\S+) from v?(\S+) to v?(\S+)/iu;
// "fix(cart): the total is NaN", a commit's own form, whose scope is what it is about.
const SCOPED = /^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)\(([^)]+)\)!?:\s*(\S.*)$/iu;

/** A title taken apart as a list draws it: what it is about, and what about it. Only what a program worded, or the author
 *  marked off; any other is left whole, since people look an issue up by the words it was opened with. */
export const shortOf = (item: Item): { readonly subject: string; readonly detail: string } | undefined => {
    if (item.alerts !== undefined) {
        return { subject: titleOf(item), detail: item.title };
    }
    const [, name, from, to] = BUMP.exec(item.title) ?? [];
    if (name !== undefined) {
        return { subject: name, detail: `${from} → ${to}` };
    }
    const [, scope, rest] = SCOPED.exec(item.title) ?? [];
    return scope === undefined || rest === undefined ? undefined : { subject: scope, detail: rest };
};

/** What stands beside that title: its number on the forge, or what the batch is about, the worst first. */
export const handleOf = (item: Item): string => (item.alerts === undefined ? refOf(item) : item.title);

/** The line under a row's title: its number, who opened it, how long ago it moved, what stands in its way, and the
 *  labels worth reading (`telling`). Its repository is the group or the rail's pick, so the line never repeats it, and an
 *  open batch lists what it is about right below. */
export const descriptionOf = (item: Item, now: number, labels: readonly string[] = [], open = false): string =>
    [
        open && item.alerts !== undefined ? undefined : handleOf(item),
        item.author === undefined ? undefined : item.own ? t(`describe.you`) : item.author,
        // What waits for the next batch is dated by that, not by the last.
        item.batchAt === undefined ? timeAgo(item.updatedAt, { now, days: true }) : undefined,
        factOf(item, now),
        ...labels,
    ]
        .filter((part) => part !== undefined && part !== ``)
        .join(` · `);
