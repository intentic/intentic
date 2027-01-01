import { Client } from "pg";
import type { Config } from "./config.js";

// A per-run Postgres advisory lock on a fresh connection; session locks release on disconnect, so `end()` is the whole
// cleanup and a crashed holder frees it immediately. One connection per run since same-session locks stack rather than
// conflict.

export const JOB_RETENTION = 1;
// Two replicas reconciling the warm pool together would overshoot its target.
export const JOB_HOSTED_POOL = 2;
// Read-only; the lock avoids duplicate Fly round-trips and duplicate alerts across replicas.
export const JOB_HOSTED_HEALTH = 4;
// Every run builds a machine: two replicas ticking together would double-spend and orphan a sandbox.
export const JOB_HOSTED_CANARY = 5;
// Charges a build once, force-destroys timed-out builders; concurrent runs would double-bill or race a delete.
export const JOB_HOSTED_BUILD = 6;
// Settles stopped stretches and stops overspent machines; concurrent runs would double-bill a stretch.
export const JOB_HOSTED_METER = 7;
// Stops and strikes machines at full load; concurrent runs would strike one window twice.
export const JOB_HOSTED_ABUSE = 8;
// Destroys the half-built machines and volumes a dead migration left; two replicas would race each other's deletes.
export const JOB_HOSTED_MIGRATE = 9;
// Orders the edge's certificate; two replicas would place two orders against the CA's weekly duplicate limit.
export const JOB_EDGE_CERTIFICATE = 10;
// Counts a failed look at a machine's new image once and puts the earlier image back once; two replicas would strike it twice.
export const JOB_HOSTED_PROBATION = 11;
// Mails the owner of a setup run that failed unwatched; two replicas reading the same failure would mail it twice.
export const JOB_SETUP_FAILURE_MAIL = 12;
// Durable hosted wake alarms: one sweep across replicas, with a compare-and-set per attempt as well.
export const JOB_HOSTED_WAKE = 13;
// One refresh of the public integration catalogs across platform replicas.
export const JOB_MODEL_CATALOG = 14;
// Applies the sandbox plan changes that are due (a downgrade at renewal, an upgrade to retry); two replicas would
// resize one machine twice.
export const JOB_HOSTED_PLAN = 15;
// (2026-11-27) Holds the Discord connections sleeping hosted sandboxes' owners let the platform hold, for as long as the
// replica runs; two replicas would each hold every bot, so one mention would be heard twice.
export const JOB_SLEEP_WATCH = 16;
// (2026-12-21) Expires the wallet's cards past their life and cancels them at their rail; two replicas would cancel one
// card twice (harmless) and race each other's row updates.
export const JOB_WALLET_CARDS = 17;
// (2026-12-24) Looks at the DNS of sandboxes' own domains and orders their certificates; two replicas would look twice, and
// each order is claimed on its row besides.
export const JOB_SANDBOX_DOMAINS = 18;
// (2026-12-28) Mails the operators what no sandbox of theirs has read; two replicas would mail it twice.
export const JOB_OPERATOR_PROBLEMS = 19;
// (2026-12-31) Tells owners of sandboxes that went silent and of their return; two replicas would tell them twice.
export const JOB_SILENCE = 20;
// (2027-01-01) Moves sleeping hosted sandboxes onto today's image; two replicas would probe one machine twice.
export const JOB_HOSTED_ASLEEP = 21;

// A connection lost while `fn` runs frees the lock for another replica. `fn` still finishes, and the run then rejects, so
// its caller's log says the job may have run twice; unheard, that `error` event would end the whole process.
export const runExclusive = async (config: Config, key: number, fn: () => Promise<void>): Promise<void> => {
    const client = new Client({ connectionString: config.database.url });
    let lost: Error | undefined;
    client.on(`error`, (error) => {
        lost ??= error;
    });
    await client.connect();
    try {
        const { rows } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock($1) AS locked`, [key]);
        if (!rows[0]?.locked) {
            return;
        }
        await fn();
    } finally {
        await client.end();
    }
    if (lost !== undefined) {
        throw new Error(`job lock ${key} was lost while its job ran: another replica may have run it too`, { cause: lost });
    }
};

// The same lock held for as long as `fn` runs rather than for one pass (2026-11-27): for a worker that holds connections
// of its own. `fn` is told through its signal when the lock's connection is lost, which frees the lock for another
// replica, and must stop then. Answers whether this replica held it.
export const holdExclusive = async (config: Config, key: number, fn: (lost: AbortSignal) => Promise<void>): Promise<boolean> => {
    const client = new Client({ connectionString: config.database.url, keepAlive: true });
    const lost = new AbortController();
    client.on(`error`, () => lost.abort());
    client.on(`end`, () => lost.abort());
    await client.connect();
    try {
        const { rows } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock($1) AS locked`, [key]);
        if (!rows[0]?.locked) {
            return false;
        }
        await fn(lost.signal);
        return true;
    } finally {
        // a connection already lost has nothing left to end
        await client.end().catch(() => undefined);
    }
};
