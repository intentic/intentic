import { isDeepStrictEqual } from "node:util";
import type { HostAway, HostLeft, HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { PeerPresence } from "../../peers/peer-hub.js";

/* A COMPUTER THAT WENT AWAY AND STAYED AWAY (2026-12-09). On 12-08 at 19:42 Intentic was removed from jurek, which also
   ran the self-hosted Windows CI runner, and it stayed gone for 27 hours. The only trace in the sandbox was the hub's
   "peer disconnected" line and the deployments board's line once a minute; nothing told the owner, and main's CI fix agent
   ended turn after turn with "Owner step: on jurek…" that nobody read. This watch tells the owner, through the sandbox's
   push and the attention row the editor draws from the hosts roster (HostSummary.away):
   - a computer that says it is leaving (POST /system/hosts/leaving, sent by its uninstall) is told at once, with what it
     said;
   - a computer whose socket dropped and that stays away past AWAY_GRACE_MS is told once;
   - either clears the moment it connects again (its push replaced, its row gone), and a computer revoked or whose card
     went is forgotten without a word.
   Only a computer's native side is watched (the connection named after its card): a WSL distro asleep beside a live
   Windows is the ordinary state of a PC, and the native side's state is the machine's own everywhere else.
   What it remembers is kept on the history volume (away-store.ts), so a restart neither forgets a computer it already
   told of nor tells it again, and a computer that was connected when the sandbox stopped and never came back is still
   noticed: it counts as away from the restart. */

// EIGHTEEN HOURS. Long enough that the ordinary absences never alarm: a network blip or a reboot is minutes, a Windows
// update's reboots under an hour, and a laptop shut for the night is away 8 to 16 hours (shut at 18:00, opened at 10:00
// is 16). Short enough that a computer gone for good is said the same day it went: jurek's 27 hours would have been told
// at hour 18. A laptop shut for a whole weekend is told once on the Saturday, which is true and asks nothing twice.
const AWAY_GRACE_MS = 18 * 60 * 60_000;

// After a restart, nothing remembered is told for this long: a computer whose record says it has been away past the
// grace may only have been unable to reach a stopped sandbox, and dials back within a minute of the sandbox's return.
const AWAY_BOOT_SETTLE_MS = 10 * 60_000;

// What is kept per computer. `connected` while it holds a socket, `since` being when it attached; otherwise away since
// `since`, with what it said as it went (`left`) and when the owner was told (`told`).
export interface AwayRecord {
    readonly since: number;
    readonly connected?: true;
    readonly left?: HostLeft;
    readonly told?: number;
}

export interface AwayStore {
    readonly read: () => Promise<Readonly<Record<string, AwayRecord>>>;
    readonly write: (records: Readonly<Record<string, AwayRecord>>) => Promise<void>;
}

// What the owner is told: `left` and `away` once per absence, `back` only for a computer they were told of.
export type AwayNotice =
    | { readonly kind: "left"; readonly id: string; readonly left: HostLeft }
    | { readonly kind: "away"; readonly id: string; readonly since: number }
    | { readonly kind: "back"; readonly id: string; readonly since: number };

// One grace running, and how to call it off.
export interface AwayTimer {
    readonly cancel: () => void;
}
export type AwayClock = (run: () => void, ms: number) => AwayTimer;

const realClock: AwayClock = (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return { cancel: () => clearTimeout(timer) };
};

export interface ComputerAwayDeps {
    readonly store: AwayStore;
    readonly tell: (notice: AwayNotice) => Promise<void>;
    // Which connections are a computer's native side; every other is ignored.
    readonly tracks: (id: string) => boolean;
    // The hub's say on whether it holds a socket now, asked again before anything is told.
    readonly online: (id: string) => boolean;
    // Whether it is still enrolled: a computer revoked while its grace ran is no news.
    readonly enrolled: (id: string) => Promise<boolean>;
    // The roster's answer moved (a computer told of, or back): the editor reads it again.
    readonly changed: () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
    readonly graceMs?: number;
    readonly settleMs?: number;
    readonly clock?: AwayClock;
}

export interface ComputerAway {
    // Reads what the last run kept, merges it under what this run already heard, arms the graces still running, and
    // starts following `watch` (the hub's presence); `holding` is every connection holding a socket now. Resolves the
    // stop, which clears the timers and stops following.
    readonly start: (watch: (listener: (event: PeerPresence) => void) => () => void, holding: readonly string[]) => Promise<() => void>;
    readonly heard: (event: PeerPresence) => void;
    // A computer said it is leaving on purpose: told at once.
    readonly leaving: (id: string, left: HostLeft) => void;
    // What the roster says of a computer: present only once the owner was told, and only while it holds no socket.
    readonly away: (id: string) => HostAway | undefined;
}

// The watch's whole state, handed to each rule below.
interface Watch {
    readonly deps: ComputerAwayDeps;
    readonly graceMs: number;
    readonly clock: AwayClock;
    readonly records: Map<string, AwayRecord>;
    readonly graces: Map<string, AwayTimer>;
}

const persist = (watch: Watch): void => {
    void watch.deps.store
        .write(Object.fromEntries(watch.records))
        .catch((err: Error) => watch.deps.logger.warn({ err }, "hosts: could not keep which computers are away"));
};

const say = (watch: Watch, notice: AwayNotice): void => {
    void watch.deps
        .tell(notice)
        .catch((err: Error) => watch.deps.logger.warn({ err, id: notice.id }, "hosts: could not tell the owner about a computer that went away"));
};

const disarm = (watch: Watch, id: string): void => {
    watch.graces.get(id)?.cancel();
    watch.graces.delete(id);
};

const arm = (watch: Watch, id: string, ms: number): void => {
    disarm(watch, id);
    const judge = (): void =>
        void due(watch, id).catch((err: Error) => watch.deps.logger.warn({ err, id }, "hosts: could not judge a computer that went away"));
    watch.graces.set(id, watch.clock(judge, Math.max(0, ms)));
};

// It holds a socket: whatever it was, it is here now, and the owner hears it is back if they were told it went.
const connected = (watch: Watch, id: string, save = true): void => {
    disarm(watch, id);
    const before = watch.records.get(id);
    if (before?.connected === true) {
        return;
    }
    watch.records.set(id, { since: watch.deps.now(), connected: true });
    if (save) {
        persist(watch);
    }
    if (before?.told !== undefined) {
        watch.deps.logger.info({ id, awayForMs: watch.deps.now() - before.since }, "hosts: a computer the owner was told of is back");
        watch.deps.changed();
        say(watch, { kind: "back", id, since: before.since });
    }
};

// Its last socket dropped: away from now, unless it already was (a leaving message comes before the socket closes).
const disconnected = (watch: Watch, id: string): void => {
    const before = watch.records.get(id);
    if (before !== undefined && before.connected !== true) {
        return;
    }
    watch.records.set(id, { since: watch.deps.now() });
    persist(watch);
    arm(watch, id, watch.graceMs);
};

const forget = (watch: Watch, id: string): void => {
    disarm(watch, id);
    const before = watch.records.get(id);
    if (watch.records.delete(id)) {
        persist(watch);
        if (before?.told !== undefined) {
            watch.deps.changed();
        }
    }
};

// The grace ran out: told once, unless it came back, was told already, or is no longer anybody's computer. A timer that
// fired early by the wall clock (a suspend, a clock change) waits out the rest.
const due = async (watch: Watch, id: string): Promise<void> => {
    watch.graces.delete(id);
    const record = watch.records.get(id);
    if (record === undefined || record.connected === true || record.told !== undefined) {
        return;
    }
    if (watch.deps.online(id)) {
        connected(watch, id);
        return;
    }
    const remaining = record.since + watch.graceMs - watch.deps.now();
    if (remaining > 0) {
        arm(watch, id, remaining);
        return;
    }
    if (!(await watch.deps.enrolled(id))) {
        forget(watch, id);
        return;
    }
    // Read again: a connect may have landed while the enrollment was read.
    if (watch.records.get(id) !== record) {
        return;
    }
    watch.records.set(id, { ...record, told: watch.deps.now() });
    persist(watch);
    watch.deps.logger.info(
        { id, awayForMs: watch.deps.now() - record.since },
        "hosts: a computer stayed away past the grace period; telling the owner",
    );
    watch.deps.changed();
    say(watch, { kind: "away", id, since: record.since });
};

const rekeyed = (watch: Watch, from: string, to: string): void => {
    const record = watch.records.get(from);
    disarm(watch, from);
    const deleted = watch.records.delete(from);
    if (record === undefined || !watch.deps.tracks(to)) {
        if (deleted) {
            persist(watch);
            if (record?.told !== undefined) {
                watch.deps.changed();
            }
        }
        return;
    }
    watch.records.set(to, record);
    persist(watch);
    if (record.told !== undefined) {
        watch.deps.changed();
    }
    if (record.connected !== true && record.told === undefined) {
        arm(watch, to, record.since + watch.graceMs - watch.deps.now());
    }
};

const heard = (watch: Watch, event: PeerPresence): void => {
    if (event.kind === "rekeyed") {
        rekeyed(watch, event.from, event.to);
    } else if (!watch.deps.tracks(event.id)) {
        return;
    } else if (event.kind === "connected") {
        connected(watch, event.id);
    } else if (event.kind === "disconnected") {
        disconnected(watch, event.id);
    } else {
        forget(watch, event.id);
    }
};

// One computer the last run kept. Heard from since boot, it stays as heard, except that one the owner was told of and
// that is back now is said to be back. Kept as connected and holding no socket now, it went while the sandbox was
// stopped or has not dialled back yet: away from now, its grace starting over. Nothing kept is told before the settle.
const adoptOne = (watch: Watch, id: string, record: AwayRecord, holding: ReadonlySet<string>): void => {
    const heardSince = watch.records.get(id);
    if (heardSince !== undefined || holding.has(id)) {
        const here = holding.has(id) || heardSince?.connected === true;
        if (here && record.told !== undefined && record.connected !== true) {
            watch.records.set(id, record);
            connected(watch, id, false);
        }
        return;
    }
    const now = watch.deps.now();
    const away: AwayRecord = record.connected === true ? { since: now } : record;
    watch.records.set(id, away);
    if (away.told === undefined) {
        arm(watch, id, Math.max(watch.deps.settleMs ?? AWAY_BOOT_SETTLE_MS, away.since + watch.graceMs - now));
    }
};

const start = async (
    watch: Watch,
    follow: (listener: (event: PeerPresence) => void) => () => void,
    holding: readonly string[],
): Promise<() => void> => {
    const unfollow = follow((event) => heard(watch, event));
    for (const id of holding.filter(watch.deps.tracks)) {
        connected(watch, id, false);
    }
    const kept = await watch.deps.store.read().catch((err: Error) => {
        watch.deps.logger.warn({ err }, "hosts: could not read which computers were away; every one starts over");
        return {};
    });
    const live = new Set(holding);
    for (const [id, record] of Object.entries(kept).filter(([key]) => watch.deps.tracks(key))) {
        adoptOne(watch, id, record, live);
    }
    if (!isDeepStrictEqual(Object.fromEntries(watch.records), kept)) {
        persist(watch);
    }
    watch.deps.changed();
    return () => {
        unfollow();
        for (const id of watch.graces.keys()) {
            disarm(watch, id);
        }
    };
};

const leaving = (watch: Watch, id: string, left: HostLeft): void => {
    if (!watch.deps.tracks(id)) {
        watch.deps.logger.info({ id, ...left }, "hosts: an environment of a computer said it is leaving");
        return;
    }
    disarm(watch, id);
    const now = watch.deps.now();
    watch.records.set(id, { since: now, left, told: now });
    persist(watch);
    watch.deps.logger.info({ id, ...left }, "hosts: a computer said it is leaving; telling the owner");
    watch.deps.changed();
    say(watch, { kind: "left", id, left });
};

export const createComputerAway = (deps: ComputerAwayDeps): ComputerAway => {
    const watch: Watch = { deps, graceMs: deps.graceMs ?? AWAY_GRACE_MS, clock: deps.clock ?? realClock, records: new Map(), graces: new Map() };
    return {
        start: (follow, holding) => start(watch, follow, holding),
        heard: (event) => heard(watch, event),
        leaving: (id, left) => leaving(watch, id, left),
        away: (id) => {
            const record = watch.records.get(id);
            if (record === undefined || record.connected === true || record.told === undefined || deps.online(id)) {
                return undefined;
            }
            return record.left === undefined ? { since: record.since } : { since: record.since, left: record.left };
        },
    };
};

// The roster as the editor reads it (GET /system/hosts), each computer the owner was told is gone saying since when and
// what it said: a card's id is its native side's connection key.
export const awayOnRoster = (summaries: readonly HostSummary[], watch: Pick<ComputerAway, "away">): HostSummary[] =>
    summaries.map((summary) => ({ ...summary, ...opt("away", watch.away(summary.id)) }));
