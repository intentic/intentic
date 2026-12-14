import { HOUR_MS } from "../durations.js";
import type { CodeAllowances } from "../sign-in.js";

/* HOW OFTEN ONE CALLER MAY CALL A ROUTE: a fixed window per caller and route, counted in the table the sign-in codes'
 * per-address limit keeps (sign-in.ts `CodeAllowances`, keyed `<route>:<caller>`), so every replica counts the same calls
 * and the retention sweep clears a window an hour after it opened. The directory counts an hour per sandbox; shared
 * links count password tries, code mails and reports per share and per client (share/share-limits.ts). A window is at
 * most an hour, the longest the sweep keeps. */

// What a spent allowance says: when the window that refused it ends.
export type Allowance = { readonly allowed: true } | { readonly allowed: false; readonly retryAt: Date };

export const takeWindowAllowance = async (allowances: CodeAllowances, key: string, max: number, windowMs: number, now: Date): Promise<Allowance> => {
    const row = await allowances.read(key);
    if (row === null || now.getTime() - row.windowStart.getTime() >= windowMs) {
        await allowances.restart(key, now);
        return { allowed: true };
    }
    if (row.count >= max) {
        return { allowed: false, retryAt: new Date(row.windowStart.getTime() + windowMs) };
    }
    await allowances.increment(key);
    return { allowed: true };
};

export const takeHourlyAllowance = (allowances: CodeAllowances, key: string, max: number, now: Date): Promise<Allowance> =>
    takeWindowAllowance(allowances, key, max, HOUR_MS, now);
