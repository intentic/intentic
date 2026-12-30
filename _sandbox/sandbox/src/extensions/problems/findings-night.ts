import { FINDINGS_START_DEFAULT, type Findings, type FindingsStart, FindingsStartSchema, type WaitingFinding } from "@intentic/sandbox-contract/schemas/findings";
import type { Zone } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";
import { opt } from "../../opt.js";
import { stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { JsonFile } from "../../store/json-file.js";
import { nudgedPass } from "../../workload/nudged-pass.js";
import { nextDaily } from "../../workload/zone-clock.js";

/* WHAT WAS FOUND THROUGH THE DAY STARTS AT NIGHT (2026-12-30). Each finding used to get its agent within seconds, so a
   sandbox with a few repositories and a product behind it had one on something at any hour, and the owner a card from it.
   Now they wait here for one moment a day and start together, still a few at once and so many a day (unasked-rule.ts). A
   source says which cannot wait. The owner moves the hour, leaves one out, starts them early, or has each start as it is
   found, which is how it was. */

const DAY_MS = 24 * 60 * 60_000;
// How long a night lasts: agents start a few at a time, and what is found meanwhile joins them.
const NIGHT_MS = 6 * 60 * 60_000;
// How long one left out is remembered after its source last named it.
const LEFT_MS = 30 * DAY_MS;

export const FindingsNightSchema = z.object({
    start: FindingsStartSchema,
    // When that was chosen, which the first night is counted from.
    startAt: z.number(),
    // The last night's moment already answered.
    nightAt: z.number().optional(),
    // Starts let through until then: every one, or those named, which is what waited when somebody pressed.
    open: z.object({ until: z.number(), ids: z.array(z.string()).optional() }).optional(),
    left: z.array(z.object({ id: z.string(), at: z.number() })),
});
export type FindingsNightState = z.infer<typeof FindingsNightSchema>;

export const findingsDocument = defineDocument({ path: stateRelPath(".intentic/records/findings.json"), schema: FindingsNightSchema, granularity: "object" });

// `startAt` 0 is nobody having chosen yet: the first night is counted from the first look at the clock.
const FRESH: FindingsNightState = { start: FINDINGS_START_DEFAULT, startAt: 0, left: [] };

export const fileFindingsNight = (path: string): JsonFile<FindingsNightState> => openDocument(findingsDocument, path, { fallback: () => FRESH });

// One problem owed an agent, as a pass over the sources read it.
export interface OwedFinding {
    readonly id: string;
    readonly since: number;
    readonly title?: string | undefined;
    readonly url?: string | undefined;
    readonly urgent?: boolean | undefined;
    readonly source: { readonly extension: string };
}

export interface FindingsNight {
    /** Of what is owed now, what may start now; the rest waits here, and is what the owner is shown. */
    readonly admit: <T extends OwedFinding>(owed: readonly T[]) => Promise<T[]>;
    /** Hears that some of what waits may start. */
    readonly onOpen: (listener: () => void) => () => void;
    readonly view: () => Promise<Findings>;
    readonly time: (start: FindingsStart) => Promise<Findings>;
    readonly leave: (id: string, left: boolean) => Promise<Findings>;
    readonly startNow: () => Promise<Findings>;
    readonly nextAt: () => Promise<number | undefined>;
    readonly start: () => void;
    readonly stop: () => void;
    // One look at the clock, for tests.
    readonly pass: () => Promise<void>;
}

export interface FindingsNightDeps {
    readonly file: JsonFile<FindingsNightState>;
    readonly zone: () => Promise<Zone>;
    readonly changed: () => void;
    readonly failed: (error: Error) => void;
    readonly now?: () => number;
}

const nextNight = ({ start, startAt, nightAt }: FindingsNightState, zone: Zone): number | undefined =>
    start.kind === "nightly" ? nextDaily(start.at, zone, Math.max(startAt, nightAt ?? 0)) : undefined;

// Whether the night, or a press, lets this one through.
const opened = ({ open, start }: FindingsNightState, id: string, now: number): boolean =>
    start.kind === "at-once" || (open !== undefined && now < open.until && (open.ids === undefined || open.ids.includes(id)));

export const createFindingsNight = ({ file, zone, changed, failed, now = Date.now }: FindingsNightDeps): FindingsNight => {
    // What the sources last said is owed and is not let through: nothing of it is kept, each source says it again.
    let waiting: readonly OwedFinding[] = [];
    const listeners = new Set<() => void>();
    const open = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };

    const clock = nudgedPass(
        async (_now, due) => {
            const read = await file.read();
            const state = read.startAt === 0 ? await file.update((current) => ({ ...current, startAt: now() })) : read;
            const at = nextNight(state, await zone());
            if (at === undefined) {
                return;
            }
            if (at > now()) {
                due(at);
                return;
            }
            // Late where the computer slept through it, and one night however many were missed.
            const next = await file.update((current) => ({ ...current, nightAt: now(), open: { until: now() + NIGHT_MS } }));
            due(nextNight(next, await zone()) ?? now() + DAY_MS);
            changed();
            open();
        },
        { failed },
    );

    const view = async (): Promise<Findings> => {
        const state = await file.read();
        const left = new Set(state.left.map(({ id }) => id));
        // In a night under way what still waits, waits for room.
        const starting = waiting.some(({ id }) => !left.has(id) && opened(state, id, now()));
        const at = starting ? now() : nextNight(state, await zone());
        return {
            start: state.start,
            ...opt("nextAt", at === undefined ? undefined : Math.max(at, now())),
            waiting: waiting.map(({ id, title = id, url, since, source }): WaitingFinding => ({ id, title, ...opt("url", url), since, source: source.extension, left: left.has(id) })),
        };
    };

    const write = async (change: (state: FindingsNightState) => FindingsNightState): Promise<Findings> => {
        await file.update(change);
        changed();
        clock.nudge();
        return view();
    };

    return {
        admit: async (owed) => {
            const state = await file.read();
            const left = new Set(state.left.map(({ id }) => id));
            const at = now();
            const through = owed.filter(({ id, urgent }) => !left.has(id) && (urgent === true || opened(state, id, at)));
            const held = owed.filter((finding) => !through.includes(finding));
            const moved = held.length !== waiting.length || held.some(({ id, title }, index) => waiting[index]?.id !== id || waiting[index]?.title !== title);
            waiting = held.map(({ id, title, url, since, source }) => ({ id, title, url, since, source: { extension: source.extension } }));
            if (moved) {
                changed();
            }
            return through;
        },
        onOpen: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        view,
        time: async (start) => {
            const { open: _open, ...rest } = await file.read();
            const answer = await write(({ left }) => ({ ...rest, left, start, startAt: now() }));
            if (start.kind === "at-once") {
                open();
            }
            return answer;
        },
        leave: async (id, out) => {
            const answer = await write((state) => ({
                ...state,
                left: [...state.left.filter((one) => one.id !== id && one.at > now() - LEFT_MS), ...(out ? [{ id, at: now() }] : [])],
            }));
            if (!out) {
                open();
            }
            return answer;
        },
        startNow: async () => {
            const ids = waiting.map(({ id }) => id);
            // A night under way already lets them through, and what joins it.
            const under = ({ open: standing }: FindingsNightState): boolean => standing !== undefined && standing.ids === undefined && now() < standing.until;
            const answer = await write((state) => (under(state) ? state : { ...state, open: { until: now() + NIGHT_MS, ids } }));
            open();
            return answer;
        },
        nextAt: async () => {
            // A night with nothing in it wakes no computer.
            const state = await file.read();
            const left = new Set(state.left.map(({ id }) => id));
            return waiting.some(({ id }) => !left.has(id)) ? nextNight(state, await zone()) : undefined;
        },
        start: () => {
            clock.start();
            clock.nudge();
        },
        stop: clock.stop,
        pass: () => clock.run(),
    };
};
