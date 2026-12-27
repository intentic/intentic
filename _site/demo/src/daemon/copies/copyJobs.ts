import type { CopyItem, CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { pushRuntime } from "../runtimePush";
import { LAPTOP_ITEMS } from "./copyItems";

// COPIES THAT MOVE: one thing after another as the daemon does it, each travelling in steps, then put in place, then in,
// with every step pushed on the `copies` domain. Three things travel at once at most, and one item of the first copy
// fails, so what to do about it is there to be pressed.

const TICK = 600;
const TRAVELS = 5;
const SETS_UP = 3;
const AT_ONCE = 3;

/** The newest first, as the daemon keeps them. */
export const copyJobs: CopyJob[] = [];

const steps = new Map<string, number>();
// The first item of this name fails once, then copies when it is tried again.
const failsOnce = new Set([`app:thunderbird`]);
let timer: ReturnType<typeof setInterval> | undefined;
let made = 0;

const travels = (item: CopyJobItem): boolean => item.phase === `copying` || item.phase === `setting-up`;

const detailOf = (item: CopyJobItem): string | undefined =>
    item.kind === `app` ? `Installing ${item.label}` : item.kind === `browser` ? `Closing ${item.label} here` : undefined;

const next = (item: CopyJobItem): Partial<CopyJobItem> => {
    if (item.id === `app:telegram` || item.id === `ai-account:claude`) {
        return { next: { kind: `sign-in` } };
    }
    if (item.kind === `environment`) {
        return { next: { kind: `rebuild` } };
    }
    if (item.kind === `automation`) {
        return { next: { kind: `turn-on`, note: `It is off here, so it does not run in both sandboxes.` } };
    }
    if (item.kind === `extension`) {
        return { next: { kind: `turn-on`, note: `It waits for your yes under Extensions, as it did there.` } };
    }
    return {};
};

const landed = (item: CopyJobItem): CopyJobItem => ({
    id: item.id,
    kind: item.kind,
    label: item.label,
    mark: item.mark,
    phase: `done`,
    progress: item.progress === undefined ? undefined : { done: item.progress.total ?? item.progress.done, total: item.progress.total },
    undoable: replaced.has(item.id),
    ...(item.kind === `app` ? { app: `debian:${item.id.slice(4)}` } : {}),
    ...next(item),
});

// The items that were here and different when picked, so what they replaced is kept.
const replaced = new Set<string>();

const moved = (item: CopyJobItem): CopyJobItem => {
    const step = (steps.get(item.id) ?? 0) + 1;
    steps.set(item.id, step);
    const total = item.progress?.total ?? 0;
    if (item.phase === `copying`) {
        if (step < TRAVELS) {
            return { ...item, progress: { done: Math.round((total * step) / TRAVELS), total } };
        }
        if (failsOnce.delete(item.id)) {
            return {
                ...item,
                phase: `failed`,
                progress: undefined,
                error: `${item.label} is open in the other sandbox and is writing to its files. Close it there, then try again.`,
            };
        }
        const detail = detailOf(item);
        steps.set(item.id, 0);
        return detail === undefined ? landed(item) : { ...item, phase: `setting-up`, detail, progress: { done: total, total } };
    }
    return step < SETS_UP ? item : landed(item);
};

const totals = (items: readonly CopyJobItem[], sizes: ReadonlyMap<string, number>): CopyJob[`progress`] => ({
    done: items.reduce((sum, item) => sum + (item.phase === `done` ? (sizes.get(item.id) ?? 0) : travels(item) ? (item.progress?.done ?? 0) : 0), 0),
    total: [...sizes.values()].reduce((sum, size) => sum + size, 0),
});

const sizesOf = new Map<string, ReadonlyMap<string, number>>();

const put = (job: CopyJob): CopyJob => {
    const at = copyJobs.findIndex((each) => each.id === job.id);
    if (at === -1) {
        copyJobs.unshift(job);
    } else {
        copyJobs[at] = job;
    }
    pushRuntime(`copies`);
    return job;
};

const advance = (job: CopyJob): void => {
    let room = AT_ONCE - job.items.filter(travels).length;
    const items = job.items.map((item): CopyJobItem => {
        if (travels(item)) {
            return moved(item);
        }
        if (item.phase === `waiting` && room > 0) {
            room -= 1;
            return { ...item, phase: `copying`, progress: { done: 0, total: sizesOf.get(job.id)?.get(item.id) ?? 0 } };
        }
        return item;
    });
    const over = !items.some((item) => travels(item) || item.phase === `waiting`);
    put({
        ...job,
        items,
        phase: over ? `done` : `running`,
        progress: totals(items, sizesOf.get(job.id) ?? new Map()),
        updatedAt: Date.now(),
        endedAt: over ? Date.now() : undefined,
    });
};

const tick = (): void => {
    const going = copyJobs.filter((job) => job.phase === `running`);
    if (going.length === 0) {
        clearInterval(timer);
        timer = undefined;
        return;
    }
    for (const job of going) {
        advance(job);
    }
};

const run = (): void => {
    timer ??= setInterval(tick, TICK);
};

const waiting = (item: CopyItem): CopyJobItem => ({
    id: item.id,
    kind: item.kind,
    label: item.label,
    mark: item.mark,
    phase: `waiting`,
    undoable: false,
});

export const beginCopy = (from: CopyJob[`from`], items: readonly CopyItem[]): CopyJob => {
    made += 1;
    const id = `copy-${made}`;
    sizesOf.set(id, new Map(items.map((item) => [item.id, Math.round(item.bytes ?? 0)])));
    for (const item of items) {
        steps.delete(item.id);
        if (item.state === `changed`) {
            replaced.add(item.id);
        }
    }
    const now = Date.now();
    const job = put({
        id,
        from,
        phase: `running`,
        items: items.map(waiting),
        progress: totals(items.map(waiting), sizesOf.get(id)!),
        startedAt: now,
        updatedAt: now,
    });
    run();
    return job;
};

export const retryCopy = (job: CopyJob, ids: readonly string[] | undefined): CopyJob => {
    const again = put({
        ...job,
        phase: `running`,
        endedAt: undefined,
        items: job.items.map((item) =>
            (ids?.includes(item.id) ?? item.phase === `failed`)
                ? { id: item.id, kind: item.kind, label: item.label, mark: item.mark, phase: `waiting`, undoable: false }
                : item,
        ),
    });
    run();
    return again;
};

export const undoCopy = (job: CopyJob, ids: readonly string[] | undefined): CopyJob =>
    put({
        ...job,
        items: job.items.map((item) =>
            (ids?.includes(item.id) ?? true) && item.undoable ? { ...item, phase: `undone`, undoable: false, next: undefined } : item,
        ),
    });

export const stopCopy = (job: CopyJob): CopyJob =>
    put({
        ...job,
        phase: `cancelled`,
        endedAt: Date.now(),
        items: job.items.map((item) =>
            item.phase === `waiting` || travels(item) ? { ...item, phase: `cancelled`, progress: undefined, detail: undefined } : item,
        ),
    });

/* ---- Copies that stand where a picture needs them ------------------------------------------------------------------ */

const pickable = LAPTOP_ITEMS.filter((item) => item.state === `new` && item.recommended);

const standing = (phase: CopyJob[`phase`], face: (item: CopyItem, at: number) => Partial<CopyJobItem>, note?: string): CopyJob => {
    const id = `copy-${phase}`;
    sizesOf.set(id, new Map(pickable.map((item) => [item.id, Math.round(item.bytes ?? 0)])));
    const items = pickable.map((item, at): CopyJobItem => {
        const drawn = { ...waiting(item), ...face(item, at) };
        return drawn.phase === `done` ? { ...landed(drawn), ...(face(item, at).undoable === true ? { undoable: true } : {}) } : drawn;
    });
    const now = Date.now();
    return {
        id,
        from: { sandboxId: `demo-laptop`, name: `ada-laptop` },
        phase,
        note,
        items,
        progress: totals(items, sizesOf.get(id)!),
        startedAt: now - 4 * 60_000,
        updatedAt: now,
        endedAt: phase === `done` || phase === `cancelled` ? now - 30_000 : undefined,
    };
};

const half = (item: CopyItem): CopyJobItem[`progress`] => ({ done: Math.round((item.bytes ?? 0) * 0.45), total: Math.round(item.bytes ?? 0) });

/** Under way, and standing still so it can be looked at. */
export const standingRun = (paused: boolean): CopyJob => ({
    ...standing(`running`, (item, at) =>
        item.id === `app:discord`
            ? { phase: `setting-up`, detail: `Installing Discord`, progress: { done: item.bytes ?? 0, total: item.bytes ?? 0 } }
            : at < 4
              ? { phase: `done` }
              : item.id === `files:Pictures` || item.id === `repo:bakery-site`
                ? { phase: `copying`, progress: half(item) }
                : {},
    ),
    ...(paused ? { phase: `paused` as const } : {}),
});

/** Over, with something of every sort left for the person. */
export const standingDone = (): CopyJob =>
    standing(`done`, (item) =>
        item.id === `app:thunderbird`
            ? { phase: `failed`, error: `Thunderbird is open in the other sandbox and is writing to its files. Close it there, then try again.` }
            : { phase: `done`, ...(item.id === `repo:invoices` ? { undoable: true } : {}) },
    );
