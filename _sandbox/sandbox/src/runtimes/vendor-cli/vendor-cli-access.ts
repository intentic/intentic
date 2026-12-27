import { mkdir } from "node:fs/promises";
import { opt } from "../../opt.js";
import { type LentAccess, tokenMark } from "../../runners/sign-ins/access-token.js";
import type { AcpConnections } from "../acp/acp-connection.js";
import type { CliStore } from "./vendor-cli-store.js";
import { cliAgentId, ensureCli, type VendorCli } from "./vendor-cli.js";

/* AN ACCESS TOKEN OUT OF AN ACCOUNT'S HOME, FOR A RUNNER (2026-12-27). The CLI keeps and renews its sign-in in the home here,
   and a copied refresh token would sign this one out. A program that also takes access tokens from a command
   (VendorCli.lending) needs no copy: it is handed the current token, and asks again for the next. So this is the one place
   the daemon reads a token out of a home, and it still never spends the refresh token: the CLI is started in its own home,
   told to renew, and does so under its own lock, beside whatever turns are running there. */

/** The account's current access token; undefined once its sign-in is gone and only a new one helps. `replacing` is the mark
 *  (`tokenMark`) of a token the vendor turned down or that is about to end, which is never handed out again. */
export type ReadCliAccess = (accountId: string, replacing?: string | null) => Promise<LentAccess | undefined>;

// Renewed with less than this left. Grok Build asks for its next token five minutes before the end of the one it has, so
// a token handed over with less would be asked for again at once.
const FRESH_MS = 10 * 60_000;
// What a token still has to be good for where a renewal did not happen, xAI being out of reach for a minute, say.
const USABLE_MS = 60_000;

export const cliAccess = (deps: {
    readonly cli: VendorCli;
    // This daemon's own accounts, whose homes are here.
    readonly store: Pick<CliStore, "accounts" | "homeOf" | "logger" | "write">;
    readonly connections: () => AcpConnections;
    // An empty directory the renewing process stands in, so the CLI reads nothing of the workspace.
    readonly probeDir: string;
}): ReadCliAccess => {
    const { cli, store, connections, probeDir } = deps;
    const renewing = new Map<string, Promise<void>>();
    // One renewal per account at a time: a second runner asking meanwhile is answered by the first one's.
    const renew = (accountId: string, home: string, leftMs: number, lending: NonNullable<VendorCli["lending"]>): Promise<void> => {
        const running =
            renewing.get(accountId) ??
            (async () => {
                await mkdir(probeDir, { recursive: true });
                // A process of its own: the pool restarts one whose launch changed, and the account's turns run on that one.
                const id = `${cliAgentId(cli, accountId)}:renewal`;
                await connections().acquire(id, lending.renewal(await ensureCli(cli), home, leftMs), probeDir);
                // Renewed by the time it answered initialize; left running, it would sit out its grace holding memory.
                connections().drop(id);
            })()
                .catch((error: unknown) => store.logger.warn({ err: error, account: accountId }, `${cli.runtime}: the sign-in could not be renewed for a runner`))
                .finally(() => renewing.delete(accountId));
        renewing.set(accountId, running);
        return running;
    };
    return async (accountId, replacing) => {
        const { lending } = cli;
        // Off the list, never a path built from the id: a runner names it.
        const account = (await store.accounts()).find((entry) => entry.id === accountId);
        if (lending === undefined || account === undefined || account.refusedAt !== undefined) {
            return undefined;
        }
        const home = store.homeOf(account.id);
        const goodFor = async (ms: number) => {
            const held = await lending.held(home);
            const good = held !== undefined && held.expiresAt - Date.now() > ms && tokenMark(held.token) !== replacing;
            return { held, good };
        };
        let { held, good } = await goodFor(FRESH_MS);
        if (held !== undefined && !good) {
            await renew(account.id, home, held.expiresAt - Date.now(), lending);
            ({ held, good } = await goodFor(USABLE_MS));
        }
        if (held === undefined) {
            // The CLI drops a sign-in its vendor turned down for good, so the row asks for a new one here, where that is made.
            await store.write({ ...account, refusedAt: Date.now() });
            return undefined;
        }
        if (!good) {
            throw new Error(`${cli.name} could not renew this account's sign-in just now. Send again in a moment.`);
        }
        return { token: held.token, expiresInSeconds: Math.floor((held.expiresAt - Date.now()) / 1000), ...opt("issuer", held.issuer) };
    };
};
