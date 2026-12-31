import { existsSync, rmSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { WakeDoor } from "@intentic/api-contract/ingress";
import type { Logger } from "pino";
import type { Config } from "../../env.config.js";
import { callIngress } from "../platform-client.js";

// THE HOSTED MACHINE'S ALARM, kept by the platform while it sleeps (api hosted-wake-alarm.ts). A deadline is saved and
// acknowledged before idle-stop stops; an older or unreachable platform cannot keep one, so a machine with something
// due stays awake. Writes are serialized, so a retraction can never overtake the preparation it answers.
// - inherited: until the schedulers and resumers that keep its promises are running, this boot leaves the alarm the
//   last sleep saved as it stands. A boot that stalls and idle-stops before then is woken by that alarm again, rather
//   than having it replaced by a reading taken before the fleet was loaded.
// - owned: `retractAtBoot` takes charge of it; from then on every sleep saves its own.
// The marker file is the daemon's own note that it stopped with an alarm armed: the next boot reads it as the alarm's,
// which is what lets idle-stop sleep again after its short grace when nobody came (sleep/idle-stop.ts).
// (2026-11-27) Every sleep also saves its wake doors (wake-doors.ts), the public URLs a request may wake it at, on the
// same write whether or not anything is due; the retraction at boot clears them, since an awake machine is reached down
// its tunnel. The platform's answer to that retraction says whether a request at a door started this boot
// (`requestWake`), which idle-stop graces as it graces the alarm's. A second marker notes that the last stop was a sleep
// (`sleeping`), what an extension's `api.sleep.boot()` reads to undo what its before-sleep hook did.
// (2026-12-24) A machine that slept by suspend resumes in the same process rather than booting (suspend.ts). `resumed` is
// its boot's half: both markers are read again and the alarm retracted, so every reading here answers for the sleep just
// ended as it would after a boot. A snapshot the provider dropped boots cold instead, on the same markers.
const SLEEP_ALARM_MARKER = "sleep-alarm";
const SLEPT_MARKER = "slept";

// What this boot follows, as an extension's `api.sleep.boot()` hears it.
interface SleepBootFacts {
    readonly afterSleep: boolean;
    readonly requestWake: boolean;
}

export interface HostedSleep {
    readonly prepare: (at: number, personAt: number) => Promise<boolean>;
    readonly cancel: (personAt: number) => Promise<boolean>;
    readonly retractAtBoot: () => Promise<boolean>;
    // This boot followed a sleep that armed an alarm, and has taken charge of it.
    readonly alarmBoot: () => boolean;
    // This boot is one the platform started for a request at a wake door, as it said once this boot took charge.
    readonly requestBoot: () => boolean;
    // The machine is about to stop for a sleep: noted for the next boot. Never rejects.
    readonly sleeping: () => Promise<void>;
    // What this boot follows, once the retraction at boot has been answered (or failed).
    readonly bootFacts: () => Promise<SleepBootFacts>;
    // Whether the last stop was a sleep, known from the start.
    readonly afterSleep: () => boolean;
    // The machine woke from a sleep in this same process: takes its markers up and retracts its alarm, asked again while
    // the platform does not answer, since the sockets a resume finds are dead.
    readonly resumed: () => Promise<boolean>;
}

// One alarm write: the deadline (null for none), the last moment a person was here, and the doors to sleep with
// (absent sends none, which leaves the stored list as it stands).
export interface AlarmWrite {
    readonly at: number | null;
    readonly personAt: number;
    readonly doors?: readonly WakeDoor[] | undefined;
}

interface AlarmSaved {
    readonly saved: boolean;
    readonly requestWake?: boolean | undefined;
}

type Save = (alarm: AlarmWrite) => Promise<AlarmSaved>;
type Doors = () => Promise<readonly WakeDoor[]>;
type Wait = (ms: number) => Promise<unknown>;

// The pauses before a resume's retraction is asked again.
const RESUME_RETRIES_MS = [1_000, 3_000, 10_000];

// Read and removed once, at construction: a boot that fails after this is not an alarm's to grace again. Once more as
// the machine wakes from a suspend, where what it finds is asked in the same step (hosted-suspend.ts carryOn): waiting
// here would let an extension hear of the sleep before this one.
const consumeMarker = (path: string, logger: Pick<Logger, "warn">): boolean => {
    try {
        // allow(daemon-sync-io): once per boot and once per wake, read in the same step as it is asked, as above
        const found = existsSync(path);
        // allow(daemon-sync-io): as above
        rmSync(path, { force: true });
        return found;
    } catch (error) {
        logger.warn({ err: error, path }, "hosted sleep: a sleep marker could not be read; this boot reads as one that followed none");
        return false;
    }
};

const platformSave =
    (config: Config): Save =>
    async ({ at, personAt, doors }) => {
        const input = doors === undefined ? { at, personAt } : { at, personAt, doors: [...doors] };
        const answer = await callIngress(config, { route: "wakeAlarm", input, signal: AbortSignal.timeout(10_000) });
        return { saved: answer.status === 200 && answer.data?.ok === true, requestWake: answer.status === 200 && answer.data?.requestWake === true };
    };

export const createHostedSleep = (
    config: Config,
    logger: Pick<Logger, "warn">,
    save: Save = platformSave(config),
    doors?: Doors,
    wait: Wait = (ms) => delay(ms),
): HostedSleep => {
    const marker = join(config.historyRoot, SLEEP_ALARM_MARKER);
    const slept = join(config.historyRoot, SLEPT_MARKER);
    let followedAlarm = consumeMarker(marker, logger);
    let afterSleep = consumeMarker(slept, logger);
    let owned = false;
    let requestWake = false;
    let charged = Promise.withResolvers<void>();
    const register = async (alarm: AlarmWrite): Promise<AlarmSaved> => {
        try {
            const saved = await save(alarm);
            if (!saved.saved) {
                logger.warn("hosted sleep: platform did not acknowledge the wake alarm");
            }
            return saved;
        } catch (error) {
            logger.warn({ err: error }, "hosted sleep: could not save the wake alarm");
            return { saved: false };
        }
    };
    // A door list that cannot be read costs this sleep its doors (the stored list stands), never the alarm beside it.
    const sleepDoors = async (): Promise<readonly WakeDoor[] | undefined> => {
        try {
            return await doors?.();
        } catch (error) {
            logger.warn({ err: error }, "hosted sleep: the wake doors could not be read; this sleep saves none");
            return undefined;
        }
    };
    // A marker that cannot be written only costs the next boot its grace, never the alarm itself.
    const note = async (armed: boolean): Promise<void> => {
        await (armed ? writeFile(marker, "") : rm(marker, { force: true })).catch((error: Error) =>
            logger.warn({ err: error, path: marker }, "hosted sleep: the alarm marker could not be written"),
        );
    };
    let previous: Promise<boolean> = Promise.resolve(true);
    const queue = (at: number | null, personAt: number, write: () => Promise<readonly WakeDoor[] | undefined>): Promise<boolean> => {
        const next = previous.then(async () => {
            const saved = await register({ at, personAt, doors: await write() });
            await note(saved.saved && at !== null);
            return saved.saved;
        });
        previous = next;
        return next;
    };
    // Takes charge of the last sleep's alarm: null in its place, the doors it slept with cleared, and the platform's word on
    // whether a request at one of them started this.
    const retract = (retries: readonly number[]): Promise<boolean> => {
        const next = previous.then(async () => {
            let saved = await register({ at: null, personAt: 0, doors: [] });
            for (const pause of retries) {
                if (saved.saved) {
                    break;
                }
                await wait(pause);
                saved = await register({ at: null, personAt: 0, doors: [] });
            }
            requestWake = saved.requestWake === true;
            charged.resolve();
            await note(false);
            return saved.saved;
        });
        previous = next;
        return next;
    };
    return {
        prepare: (at, personAt) => (owned ? queue(at > 0 ? at : null, personAt, sleepDoors) : Promise.resolve(true)),
        cancel: (personAt) => (owned ? queue(null, personAt, sleepDoors) : Promise.resolve(true)),
        retractAtBoot: () => {
            owned = true;
            return retract([]);
        },
        resumed: () => {
            followedAlarm = consumeMarker(marker, logger);
            afterSleep = consumeMarker(slept, logger);
            requestWake = false;
            charged = Promise.withResolvers<void>();
            return retract(RESUME_RETRIES_MS);
        },
        alarmBoot: () => owned && followedAlarm,
        requestBoot: () => owned && requestWake,
        sleeping: () =>
            writeFile(slept, "").catch((error: Error) => logger.warn({ err: error, path: slept }, "hosted sleep: the sleep marker could not be written")),
        bootFacts: async () => {
            await charged.promise;
            return { afterSleep, requestWake };
        },
        afterSleep: () => afterSleep,
    };
};
