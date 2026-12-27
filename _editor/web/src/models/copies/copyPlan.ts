import type { CopyItem, CopyItemKind, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";

// WHAT THE COPY PAGE OFFERS AND WHAT IS TICKED ON IT (features/sandbox/copy). Pure, so the rules a person relies on are
// pinned without a window: what "everything" takes, what a folder's tick means for what is in it, what stays behind
// without sign-ins, and whether it fits. A tick is an id of the plan or of a folder's `children`, so it holds across a
// re-read of the same sandbox.

export type CopyGroupId = `apps` | `accounts` | `files` | `agents` | `tools` | `conversations`;

/** The groups in the order the page draws them: what a person misses first on a new machine leads. */
const COPY_GROUPS: readonly CopyGroupId[] = [`apps`, `accounts`, `files`, `agents`, `tools`, `conversations`];

const GROUP_OF: Readonly<Record<CopyItemKind, CopyGroupId>> = {
    app: `apps`,
    browser: `accounts`,
    "ai-account": `accounts`,
    connection: `accounts`,
    secret: `accounts`,
    repo: `files`,
    files: `files`,
    instructions: `agents`,
    settings: `agents`,
    role: `agents`,
    skill: `agents`,
    automation: `agents`,
    workflow: `agents`,
    extension: `tools`,
    environment: `tools`,
    conversations: `conversations`,
};
// Within a group, kind by kind in the order above.
const KIND_ORDER: readonly CopyItemKind[] = [
    `app`,
    `browser`,
    `ai-account`,
    `connection`,
    `secret`,
    `repo`,
    `files`,
    `instructions`,
    `settings`,
    `role`,
    `skill`,
    `automation`,
    `workflow`,
    `environment`,
    `extension`,
    `conversations`,
];

export interface CopyGroup {
    readonly id: CopyGroupId;
    /** What can be copied and is not here yet. */
    readonly fresh: readonly CopyItem[];
    /** Here, but different: ticking one replaces what is here. */
    readonly changed: readonly CopyItem[];
    readonly same: readonly CopyItem[];
    readonly blocked: readonly CopyItem[];
}

const inOrder = (items: readonly CopyItem[]): readonly CopyItem[] =>
    items.toSorted((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) || left.label.localeCompare(right.label));

export const copyGroups = (items: readonly CopyItem[]): readonly CopyGroup[] => {
    const ordered = inOrder(items);
    return COPY_GROUPS.map((id): CopyGroup => {
        const mine = ordered.filter((item) => GROUP_OF[item.kind] === id);
        return {
            id,
            fresh: mine.filter((item) => item.state === `new`),
            changed: mine.filter((item) => item.state === `changed`),
            same: mine.filter((item) => item.state === `same`),
            blocked: mine.filter((item) => item.state === `blocked`),
        };
    }).filter((group) => group.fresh.length + group.changed.length + group.same.length + group.blocked.length > 0);
};

/** Whether anything of the plan is left to copy: nothing new, nothing different. */
export const nothingToCopy = (items: readonly CopyItem[]): boolean => !items.some((item) => item.state === `new` || item.state === `changed`);

const canBePicked = (item: CopyItem): boolean => item.state === `new` || item.state === `changed`;

// THE FOLDERS OPENED SO FAR, by the id of the one opened: what is in it, one level down.
export type CopyTree = ReadonlyMap<string, readonly CopyItem[]>;
export type Picks = ReadonlySet<string>;

const parentsOf = (tree: CopyTree): ReadonlyMap<string, string> => {
    const parents = new Map<string, string>();
    for (const [parent, children] of tree) {
        for (const child of children) {
            parents.set(child.id, parent);
        }
    }
    return parents;
};

// The folders `id` lies in, the nearest first.
const above = (id: string, parents: ReadonlyMap<string, string>): readonly string[] => {
    const chain: string[] = [];
    for (let at = parents.get(id); at !== undefined; at = parents.get(at)) {
        chain.push(at);
    }
    return chain;
};

// Everything opened under `id`, however deep.
const under = (id: string, tree: CopyTree): readonly CopyItem[] => (tree.get(id) ?? []).flatMap((child) => [child, ...under(child.id, tree)]);

export type Tick = `on` | `some` | `off`;

/** How an item's box is drawn: ticked itself or by the folder it lies in, ticked in part below, or not. */
export const tickOf = (id: string, picks: Picks, tree: CopyTree): Tick => {
    if (picks.has(id) || above(id, parentsOf(tree)).some((parent) => picks.has(parent))) {
        return `on`;
    }
    return under(id, tree).some((child) => picks.has(child.id)) ? `some` : `off`;
};

const without = (picks: Picks, ids: Iterable<string>): Set<string> => {
    const next = new Set(picks);
    for (const id of ids) {
        next.delete(id);
    }
    return next;
};

const untick = (item: CopyItem, picks: Picks, tree: CopyTree): Picks => {
    const next = without(picks, [item.id, ...under(item.id, tree).map((child) => child.id)]);
    const chain = above(item.id, parentsOf(tree));
    const whole = chain.findIndex((parent) => next.has(parent));
    if (whole === -1) {
        return next;
    }
    // Ticked by a folder above it: that folder's tick becomes one on each of the others in it, on every level between.
    const path = [item.id, ...chain.slice(0, whole + 1)];
    next.delete(chain[whole]!);
    for (const folder of chain.slice(0, whole + 1)) {
        for (const child of tree.get(folder) ?? []) {
            if (canBePicked(child) && !path.includes(child.id)) {
                next.add(child.id);
            }
        }
    }
    return next;
};

const tick = (item: CopyItem, picks: Picks, tree: CopyTree, known: ReadonlyMap<string, CopyItem>): Picks => {
    const next = without(
        picks,
        under(item.id, tree).map((child) => child.id),
    );
    next.add(item.id);
    // The last box of a new folder ticks the folder, which then takes what is not listed in it too. One that is here and
    // different stays as its parts: naming it would replace the whole of it.
    for (const folder of above(item.id, parentsOf(tree))) {
        const children = (tree.get(folder) ?? []).filter(canBePicked);
        if (known.get(folder)?.state !== `new` || !children.every((child) => next.has(child.id))) {
            break;
        }
        for (const child of children) {
            next.delete(child.id);
        }
        next.add(folder);
    }
    return next;
};

/** The picks after a press on `item`'s box. */
export const pressItem = (item: CopyItem, picks: Picks, tree: CopyTree, items: readonly CopyItem[]): Picks => {
    if (!canBePicked(item)) {
        return picks;
    }
    return tickOf(item.id, picks, tree) === `on` ? untick(item, picks, tree) : tick(item, picks, tree, byId(items, tree));
};

/** How the box over several items stands. */
export const tickOfAll = (items: readonly CopyItem[], picks: Picks, tree: CopyTree): Tick => {
    const ticks = items.map((item) => tickOf(item.id, picks, tree));
    if (ticks.length > 0 && ticks.every((each) => each === `on`)) {
        return `on`;
    }
    return ticks.some((each) => each !== `off`) ? `some` : `off`;
};

/** The picks after a press on the box over several items: all of them, or none once all are ticked. */
export const pressAll = (items: readonly CopyItem[], picks: Picks, tree: CopyTree): Picks => {
    const ids = items.flatMap((item) => [item.id, ...under(item.id, tree).map((child) => child.id)]);
    const next = without(picks, ids);
    if (tickOfAll(items, picks, tree) !== `on`) {
        for (const item of items) {
            next.add(item.id);
        }
    }
    return next;
};

const byId = (items: readonly CopyItem[], tree: CopyTree): ReadonlyMap<string, CopyItem> =>
    new Map([...items, ...[...tree.values()].flat()].map((item) => [item.id, item]));

/** What is ticked before anybody touches it: everything that is recommended and not here yet. */
export const recommendedPicks = (items: readonly CopyItem[]): Picks =>
    new Set(items.filter((item) => item.recommended && item.state === `new`).map((item) => item.id));

/**
 * What an address asks for (`?pick=app:discord`), found in the plan: by its id, or by its name in that kind, since an app's
 * tile in one place knows its listing and in another its title.
 */
export const askedPicks = (asked: readonly string[], items: readonly CopyItem[]): readonly CopyItem[] =>
    asked.flatMap((wanted) => {
        const cut = wanted.indexOf(`:`);
        const kind = wanted.slice(0, cut);
        const name = wanted.slice(cut + 1).toLowerCase();
        const found = items.find((item) => item.id === wanted) ?? items.find((item) => item.kind === kind && item.label.toLowerCase() === name);
        return found === undefined ? [] : [found];
    });

/** The picks a newly read plan keeps of the ones made on the last: whatever is still there to copy. */
export const keptPicks = (picks: Picks, items: readonly CopyItem[], tree: CopyTree): Picks => {
    const known = byId(items, tree);
    return new Set(
        [...picks].filter((id) => {
            const item = known.get(id);
            return item !== undefined && canBePicked(item);
        }),
    );
};

// WITHOUT SIGN-INS AND KEYS these are nothing: a browser's profile, a provider's account and a secret are their
// credential. Everything else arrives signed out (the daemon's kinds, `withoutCredentials`).
const ONLY_CREDENTIALS: ReadonlySet<CopyItemKind> = new Set([`browser`, `ai-account`, `secret`]);

/** Stays behind while sign-ins and keys do. */
export const staysBehind = (item: Pick<CopyItem, `kind` | `credentials`>, credentials: boolean): boolean =>
    !credentials && item.credentials && ONLY_CREDENTIALS.has(item.kind);

/** Arrives, but signed out. */
export const arrivesSignedOut = (item: Pick<CopyItem, `kind` | `credentials`>, credentials: boolean): boolean =>
    !credentials && item.credentials && !ONLY_CREDENTIALS.has(item.kind);

export interface CopyTally {
    /** What goes, the plan's items and the picked parts of its folders. */
    readonly items: readonly CopyItem[];
    readonly bytes: number;
    /** Whether every size in `bytes` is known. */
    readonly sized: boolean;
    /** How many of them replace something that is here. */
    readonly replacing: number;
    /** How many ticked ones stay behind without sign-ins and keys. */
    readonly behind: number;
    /** Whether anything ticked holds a sign-in or a key, so the switch is worth drawing. */
    readonly holdsCredentials: boolean;
}

/** What the ticks among `items` (and in their folders) come to. */
export const tallyOf = (items: readonly CopyItem[], picks: Picks, tree: CopyTree, credentials: boolean): CopyTally => {
    const ticked = items.flatMap((item) => [item, ...under(item.id, tree)]).filter((item) => picks.has(item.id) && canBePicked(item));
    const going = ticked.filter((item) => !staysBehind(item, credentials));
    return {
        items: going,
        bytes: going.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
        sized: going.every((item) => item.bytes !== undefined),
        replacing: going.filter((item) => item.state === `changed`).length,
        behind: ticked.length - going.length,
        holdsCredentials: ticked.some((item) => item.credentials),
    };
};

export interface CopyRoom {
    /** How much more room it needs than the disk has. */
    readonly short: number;
    /** What to leave out to make it fit, the largest first: as few as do it, and no more than three. */
    readonly leaveOut: readonly CopyItem[];
}

const SUGGESTED = 3;

/** What does not fit, or undefined when it does (or the disk does not say). */
export const roomOf = (tally: CopyTally, freeBytes: number | undefined): CopyRoom | undefined => {
    if (freeBytes === undefined || tally.bytes <= freeBytes) {
        return undefined;
    }
    const short = tally.bytes - freeBytes;
    const largest = tally.items.filter((item) => (item.bytes ?? 0) > 0).toSorted((left, right) => (right.bytes ?? 0) - (left.bytes ?? 0));
    // The smallest one that frees enough by itself, since it costs the person least; else the largest few.
    const enough = largest.findLast((item) => (item.bytes ?? 0) >= short);
    return { short, leaveOut: enough === undefined ? largest.slice(0, SUGGESTED) : [enough] };
};

/** The items a search finds, by name and by what tells two of a kind apart. */
export const matching = (items: readonly CopyItem[], query: string): readonly CopyItem[] => {
    const words = query
        .trim()
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== ``);
    return words.length === 0
        ? items
        : items.filter((item) => {
              const text = `${item.label} ${item.detail ?? ``}`.toLowerCase();
              return words.every((word) => text.includes(word));
          });
};

// A PLAN IS READ AGAIN when what it says may no longer be so: past the offer behind it, after a copy that changed what is
// here, or when it has stood a while. The last one stays drawn meanwhile.
const STANDS_MS = 10 * 60_000;

export const planStale = (plan: Pick<CopyPlan, `readAt` | `expiresAt`>, now: number, lastEndedAt = 0): boolean =>
    now >= plan.expiresAt || now - plan.readAt > STANDS_MS || lastEndedAt > plan.readAt;
