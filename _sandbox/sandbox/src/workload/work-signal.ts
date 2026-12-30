import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";
import { opt } from "../opt.js";
import type { DomainEvents } from "../seams/domain-events.js";
import type { QuietReading } from "../system/quiet-watch.js";

// HOW MUCH WORK IS IN FLIGHT, FOR THE HOST. The machine agent's keeper restarts a sandbox unasked when its tunnel or its
// registration is broken (ic: sandbox/fix/chain.blood), and a restart cuts every turn in flight. ic reads this file
// through `docker exec` first, and while work runs it asks for a yes instead of restarting by itself. The count keeps
// the name ic reads, `liveTurns`, and since 2026-10-05 counts everything a restart would cut (bootstrap/working-now.ts,
// purpose "restart": turns, background commands an agent waits on, lands, running subagents, workflows' steps), as an
// update and a device rebuild wait for: the keeper's restart cuts a land as surely as theirs does. On /run, never on
// /health: /health answers the public address too, and whether anyone is working here right now is nobody else's
// business.
export const WORK_SIGNAL_PATH = "/run/intentic/work.json";

// Events say at once that the count may have moved: a turn began or ended, any conversation's actor took an event (a
// spawned child's turns, a land's lease), an extension took or let go a hold (`changes`, wired by main.ts). The beat
// only keeps `at` fresh, so ic can tell a live count from one a hung daemon left behind (ic chain.blood believes a signal
// for 3 minutes); it used to be a 10 s poll as well, for the child turns no event announced (2026-12-07).
const REFRESH_MS = 60_000;

// What the signal says about this boot (2026-10-05), so a keeper deciding on a restart can see the sandbox is already in
// a storm of them: when this daemon booted, the boot before it, how many boots fell in the storm window, whether that
// made a storm (system/boot/boot-history.ts), and when the restart this boot follows was asked for (restart-resume.ts),
// which `ic` writes before every restart it makes.
export interface WorkSignalBoot {
    readonly bootedAt: number;
    readonly previousBootAt?: number;
    readonly bootsInWindow: number;
    readonly storm: boolean;
    readonly restartAskedAt?: number;
}

export interface WorkSignalDeps {
    // How many things a restart would cut right now.
    readonly working: () => number;
    // This boot's facts once known; absent for a daemon that keeps no boot record.
    readonly boot?: () => Promise<WorkSignalBoot | undefined>;
    // Since when nobody has needed the sandbox, its soonest promised wake, when a person was last here, and whether its
    // owner switched sleep off (system/quiet-watch.ts): what the host's keeper puts a sandbox to sleep on and sets its
    // alarm by (ic: `sandbox sleep --idle`, `sandbox wakes`). Beside them, since when nobody has needed it counting an
    // editor left alone for half an hour as nobody, and when a person last did something here: what the keeper's sleep
    // for memory reads (`sandbox sleep --unattended`). And when work last ran this boot, which halves the keeper's limit
    // while it is 0 (`idle_limit`). Absent for a daemon that offers no sleep.
    readonly quiet?: () => QuietReading;
    readonly events: Pick<DomainEvents, "subscribe">;
    // Further signals that what `working` counts may have moved, each answering its unsubscribe.
    readonly changes?: readonly ((listener: () => void) => () => void)[];
    readonly logger: Pick<Logger, "warn">;
    readonly path?: string;
    readonly now?: () => number;
}

export interface WorkSignal {
    // Writes now when the count changed or the last write is old; resolves when it is on disk.
    readonly tick: () => Promise<void>;
    readonly stop: () => void;
}

// `liveTurns` and `at` first and always, as every keeper reads them; the boot's facts after, when known, then the quiet
// reading, whose fields are absent whenever they say nothing (busy, no wake promised, sleep not switched off).
export const workSignalBody = (liveTurns: number, at: number, boot?: WorkSignalBoot, quiet?: QuietReading): string =>
    `${JSON.stringify({
        liveTurns,
        at,
        ...opt("bootedAt", boot?.bootedAt),
        ...opt("previousBootAt", boot?.previousBootAt),
        ...opt("bootsInWindow", boot?.bootsInWindow),
        ...opt("restartStorm", boot?.storm),
        ...opt("lastRestartAt", boot?.restartAskedAt),
        ...opt("quietSince", quiet?.quietSince),
        ...opt("unattendedSince", quiet?.unattendedSince),
        ...opt("nextWakeAt", quiet?.nextWakeAt),
        ...opt("personAt", quiet?.personAt),
        ...opt("activeAt", quiet?.activeAt),
        ...opt("workedAt", quiet?.workedAt),
        ...opt("keepAwake", quiet?.keepAwake),
    })}\n`;

// Whether two quiet readings say the same, so an unchanged one is not rewritten before its stamp is old. Pure.
const sameQuiet = (a: QuietReading | undefined, b: QuietReading | undefined): boolean =>
    a?.quietSince === b?.quietSince &&
    a?.unattendedSince === b?.unattendedSince &&
    a?.nextWakeAt === b?.nextWakeAt &&
    a?.personAt === b?.personAt &&
    a?.activeAt === b?.activeAt &&
    a?.workedAt === b?.workedAt &&
    a?.keepAwake === b?.keepAwake;

export const startWorkSignal = ({ working, events, changes = [], logger, boot, quiet, path = WORK_SIGNAL_PATH, now = Date.now }: WorkSignalDeps): WorkSignal => {
    let written: { liveTurns: number; at: number; quiet: QuietReading | undefined } | undefined;
    let failing = false;
    let chain: Promise<void> = Promise.resolve();
    // Read once: a boot's facts never change after it.
    const booted =
        boot?.().catch((error: unknown) => {
            logger.warn({ err: error }, "the work signal could not read this boot's facts, so it carries none");
            return undefined;
        }) ?? Promise.resolve(undefined);
    // `beat`: written whatever it says, the heartbeat ic reads freshness off; otherwise only a change, or an old stamp.
    const write = async (beat = false): Promise<void> => {
        const liveTurns = working();
        const at = now();
        const reading = quiet?.();
        if (!beat && written !== undefined && written.liveTurns === liveTurns && sameQuiet(written.quiet, reading) && at - written.at < REFRESH_MS) {
            return;
        }
        try {
            await mkdir(dirname(path), { recursive: true });
            await writeFileAtomic(path, workSignalBody(liveTurns, at, await booted, reading));
            written = { liveTurns, at, quiet: reading };
            failing = false;
        } catch (error) {
            // Said once per stretch: a daemon without /run/intentic (a dev daemon on a laptop) has no host to tell.
            if (!failing) {
                logger.warn({ err: error, path }, "the work signal could not be written; the host's keeper cannot see running turns");
            }
            failing = true;
        }
    };
    // One write at a time, in order, so a stale count never lands after a fresher one; both arms, so a write that threw
    // does not leave the chain rejected and every later tick with it.
    const queue = (beat: boolean): Promise<void> => {
        const next = (): Promise<void> => write(beat);
        chain = chain.then(next, next);
        return chain;
    };
    const tick = (): Promise<void> => queue(false);
    // After the event has been handled, so the actor's own state already says whether the turn runs; a burst of events
    // (a turn settling tells several) is one look.
    let pending = false;
    const soon = (): void => {
        if (pending) {
            return;
        }
        pending = true;
        setTimeout(() => {
            pending = false;
            void tick();
        }, 0).unref();
    };
    const unsubscribes = [
        events.subscribe("run.started", soon),
        events.subscribe("run.began", soon),
        events.subscribe("run.settled", soon),
        ...changes.map((change) => change(soon)),
    ];
    // allow(product-polling): the heartbeat ic's keeper reads freshness off (stale after 3 minutes); every change is evented.
    const timer = setInterval(() => void queue(true), REFRESH_MS);
    timer.unref();
    void tick();
    return {
        tick,
        stop: () => {
            clearInterval(timer);
            for (const unsubscribe of unsubscribes) {
                unsubscribe();
            }
        },
    };
};
