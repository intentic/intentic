import { mkdir, rm } from "node:fs/promises";
import { writeFileAtomic } from "@intentic/base/fs";
import { join } from "node:path";
import { type ActiveHost, ActiveHostSchema, type Takeover, TakeoverSchema } from "@intentic/api-contract/ingress";
import type { Logger } from "pino";
import { z } from "zod";
import { readJsonMarker } from "../../store/plain-files/json-marker.js";

/* ONE ACTIVE HOST PER SANDBOX, THE DAEMON'S SIDE (2026-11-11). The platform names the copy that runs a sandbox (api
 * active-host.ts) and tells every announcing copy whether it is that one. Two files on /history/.ic, shared with `ic`
 * (its sandbox/takeover.blood), carry it across restarts:
 *
 * - `takeover.json`, which ic writes when a person says this machine runs the sandbox (a move here, `ic sandbox claim`):
 *   sent with every announce until one is accepted, then deleted. While it waits, this copy is never on standby.
 * - `standby.json`, `{v:1, since, activeHost, activeEpoch}`, written when the platform answers `active: false`: this
 *   copy is not the one. A daemon that boots with it (and no takeover waiting) stays on standby: no tunnel (netd stands
 *   down), no schedulers, restores, resumes, automations or workspace apps; loopback, /health and ic's access stay.
 *   `ic sandbox fix` reads it too, settles the sandbox as `elsewhere` and holds it stopped.
 *
 * Entering or leaving standby restarts the daemon (netd starts it again) rather than stopping and starting every
 * scheduler in place: the boot already decides what starts, in one order, and a dozen subsystems with their own
 * teardowns would each need an undo that nothing else exercises. A restart is the one path that is tested every day.
 * An announce that fails (the platform unreachable, a refusal) never puts a copy on standby: only an explicit
 * `active: false` does. */

const TAKEOVER_FILE = ".ic/takeover.json";
const STANDBY_FILE = ".ic/standby.json";

const StandbyRecordSchema = z.object({
    v: z.literal(1),
    since: z.number(),
    activeHost: ActiveHostSchema.optional(),
    activeEpoch: z.number().optional(),
});
export type StandbyRecord = z.infer<typeof StandbyRecordSchema> & {
    // (2026-12-31) Never on disk: this boot waits for the platform's word because the computer named here may have taken the
    // sandbox over (second.ts).
    readonly waitingFor?: string;
};

// The takeover ic left for this copy, read before every announce. One that is missing or malformed is none.
export const readTakeover = async (historyRoot: string): Promise<Takeover | undefined> =>
    historyRoot === "" ? undefined : await readJsonMarker(join(historyRoot, TAKEOVER_FILE), TakeoverSchema);

export const removeTakeover = async (historyRoot: string): Promise<void> => {
    await rm(join(historyRoot, TAKEOVER_FILE), { force: true });
};

export const readStandby = (historyRoot: string): Promise<StandbyRecord | undefined> => readJsonMarker(join(historyRoot, STANDBY_FILE), StandbyRecordSchema);

// Atomically, so ic never reads half of one.
export const writeStandby = async (historyRoot: string, record: StandbyRecord): Promise<void> => {
    await mkdir(join(historyRoot, ".ic"), { recursive: true });
    await writeFileAtomic(join(historyRoot, STANDBY_FILE), `${JSON.stringify(record)}\n`, 0o644);
};

export const clearStandby = async (historyRoot: string): Promise<void> => {
    await rm(join(historyRoot, STANDBY_FILE), { force: true });
};

// Whether this boot is a standby copy's: the record says so and no takeover waits to be announced.
export const standbyAtBoot = async (historyRoot: string): Promise<StandbyRecord | undefined> =>
    (await readTakeover(historyRoot)) === undefined ? await readStandby(historyRoot) : undefined;

// The record a booting daemon holds itself to, said in its log; none for a daemon that does not own the container
// (`historyRoot` empty).
export const standbyForBoot = async (historyRoot: string, logger: Pick<Logger, "warn">): Promise<StandbyRecord | undefined> => {
    const standby = historyRoot === "" ? undefined : await standbyAtBoot(historyRoot);
    holdStandby(standby);
    if (standby !== undefined) {
        logger.warn({ activeHost: standby.activeHost }, `boot: ${standbyNotice(standby.activeHost)}; nothing starts work on its own`);
    }
    return standby;
};

/* THE STANDING THIS PROCESS BOOTED INTO. Read once at boot (standbyForBoot) and never changed while it runs: leaving or
 * entering standby restarts the daemon. Held here rather than on the services, which are built before the record is read,
 * for the two readers that need it: the turn gate (admitUnlessStandby, agent/run/stream-agent.ts) and `/info` (standbyInfo). */
let booted: StandbyRecord | undefined;

// For a test, or the boot: what the rest of this process reads as its standing.
export const holdStandby = (record: StandbyRecord | undefined): void => {
    booted = record;
};

// The one gate every turn passes (agent/run/stream-agent.ts): refused with the active host's name while this copy is on
// standby, else admitted as the execution domain says.

export const admitUnlessStandby = async <T>(execution: { readonly admit: () => Promise<T> }): Promise<T> => {
    if (booted !== undefined) {
        throw new Error(standbyRefusal(booted));
    }
    return await execution.admit();
};

// The code a refused admission's frame carries, by its sentence: `standby` for this copy standing down (every turn, a
// send, a released queue or a resume, passes the gate: nothing ran, so the words are owed), the domain's otherwise.
export const refusalCodeOf = (message: string): "standby" | "agent-domain-refused" =>
    message.startsWith(STANDBY_PREFIX) ? "standby" : "agent-domain-refused";

// What `/info` says of it: the active host in words, and since when this copy stood down.
export const standbyInfo = (record: StandbyRecord | undefined = booted): { host: string; since: string; waiting?: boolean } | undefined =>
    record === undefined
        ? undefined
        : {
              host: record.waitingFor ?? hostWords(record.activeHost),
              since: new Date(record.since).toISOString(),
              ...(record.waitingFor === undefined ? {} : { waiting: true }),
          };

// The sentence a refused turn ends with.
export const standbyRefusal = (record: StandbyRecord): string =>
    record.waitingFor === undefined
        ? `${standbyNotice(record.activeHost)}, so no turn starts here. Open the sandbox there, or run \`ic sandbox claim\` on this machine to run it here.`
        : `${waitingNotice(record.waitingFor)}. If it has not, run \`ic sandbox claim\` on this machine to start it now.`;

// How the active host is named to a person: its machine and side.
export const hostWords = (host: ActiveHost | undefined): string =>
    host === undefined ? "another machine" : host.os === undefined ? host.host : `${host.host} (${host.os})`;

// What an accepted announce asks of this copy: to go on standby, to leave it, or nothing. Absent `active` (an older
// platform, a copy it cannot place) is nothing, whichever way this copy runs now. Pure.
export const standbyTurn = (active: boolean | undefined, onStandby: boolean): "enter" | "leave" | undefined => {
    if (active === false && !onStandby) {
        return "enter";
    }
    return active === true && onStandby ? "leave" : undefined;
};

// The one line every surface shows a standby copy by.
const STANDBY_PREFIX = "This copy is on standby: ";
export const standbyNotice = (host: ActiveHost | undefined): string => `${STANDBY_PREFIX}${hostWords(host)} runs this sandbox`;
// The same line for a copy that cannot know yet whether that is so.
export const waitingNotice = (host: string): string =>
    `${STANDBY_PREFIX}${host} may have taken this sandbox over, and Intentic cannot be reached to ask. It starts once that is known`;
