import { HOUR_MS } from "../durations.js";
import type { CodeAllowances } from "../sign-in.js";

/* HOW OFTEN ONE SANDBOX MAY CALL A DIRECTORY ROUTE: a fixed hour per sandbox and route, counted in the table the
 * sign-in codes' per-address limit keeps (sign-in.ts `CodeAllowances`, keyed `directory-<route>:<sandbox id>`), so every
 * replica counts the same calls and the retention sweep clears a window an hour after it opened. */

// What a spent allowance says: when the hour that refused it ends.
export type Allowance = { readonly allowed: true } | { readonly allowed: false; readonly retryAt: Date };

export const takeHourlyAllowance = async (allowances: CodeAllowances, key: string, max: number, now: Date): Promise<Allowance> => {
    const row = await allowances.read(key);
    if (row === null || now.getTime() - row.windowStart.getTime() >= HOUR_MS) {
        await allowances.restart(key, now);
        return { allowed: true };
    }
    if (row.count >= max) {
        return { allowed: false, retryAt: new Date(row.windowStart.getTime() + HOUR_MS) };
    }
    await allowances.increment(key);
    return { allowed: true };
};
