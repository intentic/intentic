import { sleep } from "@intentic/base/async";
import type { Services } from "../composition.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";

// The hub's facts are the machine's answer to `describe` at hello, and a hello comes only with a new socket. What a row
// shows from them that can change under a live connection (the link count behind "Forget them") would otherwise hold
// until the next reconnect, so a device reading (device-reports.ts) asks again beside itself, at most every
// FACTS_EVERY_MS. A change is announced on its own: the reading's announcement only fires on news about the reading.

// The same deadline a reading has.
const DESCRIBE_TIMEOUT_MS = 8_000;

// How often a reading re-asks a machine to describe itself, beside the reading rather than inside it: the reading does
// not read the facts, and waiting on a third call to a loaded machine only delayed it (2026-11-06; every pull asked).
const FACTS_EVERY_MS = 2 * 60_000;

// How long after a drop of dead links the machine's own stamp has caught up: it rewrites it every 5s
// (LINK_STAMP_MS in the machine's device/config.ts), and the agent closes the dropped links on its next pass first.
const LINKS_SETTLE_MS = 12_000;

// How often a drop's count is asked again until it moves: under the stamp's period, so an agent that counts its stamp
// alone is read within a pass of catching up. A current one leaves out the links it no longer holds, and the first ask,
// as the drop ends, already answers.
const LINKS_ASK_EVERY_MS = 4_000;

// When each machine was last asked to describe itself beside a reading.
const askedAt = new Map<string, number>();

type FactServices = Pick<Services, "hostHub" | "logger">;

// Compare the values the Devices view and host-power cards show, without the timestamps that change on every read.
const changeable = (services: FactServices, id: string): string => {
    const facts = services.hostHub.state(id).facts;
    return JSON.stringify([facts?.links, facts?.power?.findings, facts?.power?.battery, facts?.reach?.checks]);
};

const refreshFacts = async (services: FactServices, id: string): Promise<void> => {
    const before = changeable(services, id);
    // Never costs the reading it rides beside: the last answer stands, as at hello.
    try {
        await services.hostHub.refresh(id, DESCRIBE_TIMEOUT_MS);
    } catch {
        // allow(silent-catch): a machine that did not re-describe itself keeps its facts from hello, which the row shows
        return;
    }
    if (changeable(services, id) !== before) {
        publishRuntimeChange("hosts");
    }
};

/** Asks the machine to describe itself again now, never waited on: after a flow that changed what it says of itself. */
export const refreshFactsNow = (services: FactServices, id: string): void => {
    askedAt.set(id, Date.now());
    void refreshFacts(services, id).catch((error: Error) =>
        services.logger.warn({ err: error, device: id }, "device reads: could not take what the machine said of itself"),
    );
};

/** Asks the machine to describe itself again unless a reading asked within FACTS_EVERY_MS; never waited on. */
export const refreshFactsBeside = (services: Services, id: string): void => {
    const asked = askedAt.get(id);
    if (asked !== undefined && Date.now() - asked < FACTS_EVERY_MS) {
        return;
    }
    askedAt.set(id, Date.now());
    void refreshFacts(services, id).catch((error: Error) =>
        services.logger.warn({ err: error, device: id }, "device reads: could not take what the machine said of itself"),
    );
};

/** A machine that just said hello described itself in it: its first reading need not ask again for FACTS_EVERY_MS. */
export const factsTakenAtHello = (id: string): void => void askedAt.set(id, Date.now());

/** The next reading of a machine that just changed asks for its facts too, however recently one did. */
export const factsDue = (id: string): void => void askedAt.delete(id);

const linksOf = (services: FactServices, id: string): string => JSON.stringify(services.hostHub.state(id).facts?.links);

// A drop leaves the agent running on the same socket, so no hello re-describes it. Asked as the drop ends, and again until
// the count moves or the stamp has surely caught up: one ask 12 s later left "Unlink them" offered for the links it had
// just dropped for 12-20 s (2026-12-16). A change is announced as it lands (refreshFacts).
export const refreshFactsUntilSettled = (services: FactServices, id: string): void => {
    const before = linksOf(services, id);
    const deadline = Date.now() + LINKS_SETTLE_MS;
    const ask = async (): Promise<void> => {
        await refreshFacts(services, id);
        if (linksOf(services, id) === before && Date.now() < deadline) {
            await sleep(LINKS_ASK_EVERY_MS, { unref: true });
            await ask();
        }
    };
    // allow(silent-catch): detached once the flow has ended; refreshFacts already keeps the last facts on a failed ask
    void ask().catch(() => undefined);
};
