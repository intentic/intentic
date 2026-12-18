import { Client } from "pg";
import type { Config } from "../../config.js";

// Postgres's answer when lock_timeout ends a wait for a lock.
const LOCK_NOT_AVAILABLE = `55P03`;

/* Provision and cleanup cannot write the same app concurrently, including across API replicas. `wait`: true waits as long
 * as the holder keeps it, false answers undefined at once when it is held, and `{ withinMs }` waits that long for it
 * (Postgres's own lock_timeout on this connection, so the wait ends the moment the holder lets go) before answering undefined. */
export const withHostedAppLock = async <T>(
    config: Config,
    appName: string,
    wait: boolean | { withinMs: number },
    work: () => Promise<T>,
): Promise<T | undefined> => {
    const client = new Client({ connectionString: config.database.url });
    await client.connect();
    try {
        if (typeof wait === `object`) {
            await client.query(`SELECT set_config('lock_timeout', $1, false)`, [`${wait.withinMs}ms`]);
            const locked = await client.query(`SELECT pg_advisory_lock(hashtext('hosted-app'), hashtext($1))`, [appName]).then(
                () => true,
                (error: unknown) => {
                    if ((error as { code?: string }).code === LOCK_NOT_AVAILABLE) {
                        return false;
                    }
                    throw error;
                },
            );
            if (!locked) {
                return undefined;
            }
        } else if (wait) {
            await client.query(`SELECT pg_advisory_lock(hashtext('hosted-app'), hashtext($1))`, [appName]);
        } else {
            const { rows } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(hashtext('hosted-app'), hashtext($1)) AS locked`, [
                appName,
            ]);
            if (!rows[0]?.locked) {
                return undefined;
            }
        }
        return await work();
    } finally {
        await client.end();
    }
};
