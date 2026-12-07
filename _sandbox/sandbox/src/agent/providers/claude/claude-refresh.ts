import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type ClaudeStore, ensureFreshToken, onQuietMoment, refreshDueAt, type RefreshFn, refreshTokens, rotateWhileQuiet } from "./claude-credentials.js";

// The proactive half of a Claude account's token rotation: what refreshes each connected account before a turn needs it,
// beside the lazy path every turn's start runs (claude-credentials.ts ensureFreshToken).

// The longest a timer can be armed for; a later moment is looked at then and planned again.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Refreshes every connected account before a turn needs it, via each turn's release (catches short gaps) plus a look
// timed to the moment the earliest account next wants one (claude-credentials.ts refreshDueAt), which also runs the lazy path for a token nearing
// REFRESH_AHEAD_MS, and again whenever the store writes an account. Until 2026-12-07 it looked every five minutes
// whether anything was due; now an idle sandbox wakes for its tokens only when one is. `retryMs` paces the retry after a
// refresh that failed.
export const startClaudeRefresh = (store: ClaudeStore, retryMs = 5 * 60_000, refresh: RefreshFn = refreshTokens): (() => void) => {
    const quietly = (id: string): Promise<void> =>
        rotateWhileQuiet(store, id, refresh).catch((error: Error) =>
            store.logger.warn({ err: error, account: id }, "claude quiet-moment refresh could not read the account, the next gap retries"),
        );
    // Looks at every account and answers when the next look is due; undefined while nothing will be.
    const tick = async (): Promise<number | undefined> => {
        let accounts: readonly OauthAccount[];
        try {
            accounts = await store.list();
        } catch (error) {
            store.logger.warn({ err: error }, "claude proactive refresh: the accounts could not be listed, retrying");
            return Date.now() + retryMs;
        }
        let next: number | undefined;
        for (const account of accounts) {
            if (account.needsReauth === true) {
                continue;
            }
            await quietly(account.id);
            await ensureFreshToken(store, account.id, refresh).catch((error: Error) =>
                store.logger.warn({ err: error, account: account.id }, "claude proactive refresh failed, retrying"),
            );
            // allow(silent-catch): an account that cannot be read now is looked at with the next account change or turn.
            const after = await store.read(account.id).catch(() => undefined);
            const due = after === undefined ? undefined : refreshDueAt(after, Date.now(), retryMs);
            if (due !== undefined && (next === undefined || due < next)) {
                next = due;
            }
        }
        return next;
    };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One look at a time; an account written during one is looked at once more after it.
    let looking = false;
    let again = false;
    const look = async (): Promise<void> => {
        if (looking) {
            again = true;
            return;
        }
        looking = true;
        try {
            const next = await tick();
            clearTimeout(timer);
            timer = undefined;
            if (next !== undefined && !stopped) {
                // A background refresh must never hold the process open.
                timer = setTimeout(() => void look(), Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now())));
                timer.unref();
            }
        } finally {
            looking = false;
            if (again && !stopped) {
                again = false;
                void look();
            }
        }
    };
    // Fire-and-forget: a turn's finally must not wait on an HTTPS round-trip for a result it wouldn't use.
    onQuietMoment((id) => void quietly(id));
    const unhear = store.changed?.(() => void look());
    void look();
    return () => {
        stopped = true;
        onQuietMoment(undefined);
        clearTimeout(timer);
        unhear?.();
    };
};
