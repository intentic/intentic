import { useSandboxSession } from "../../session/sandboxSession";
import { fetchAs } from "../../session/sessionCall";
import { currentSandboxTarget, type SandboxTarget } from "../sandboxTarget";

// Mints the query string for a WebSocket upgrade to this daemon. Browsers can't set an Authorization header on
// a WebSocket, so credentials are spent over HTTP first (POST /system/ws-ticket) for a short-lived ticket; a
// daemon that 404s falls back to the old token/connect pair.

// One target snapshot for the whole mint: bearer, base URL and connect token must all name the same sandbox,
// so nothing here is re-read from the active sandbox after an await.
const params = async (target: SandboxTarget): Promise<URLSearchParams | undefined> => {
    // Absent on a member's target (sandboxTarget.ts): the daemon reads it on first-bind only, and a member never binds.
    const connect = target.connectToken;
    const bearer = await useSandboxSession().getSessionToken(target);
    if (bearer === undefined) {
        return undefined;
    }
    try {
        const response = await fetchAs(target, bearer, `/system/ws-ticket`, { method: `POST` });
        if (response.ok) {
            const { ticket } = (await response.json()) as { ticket?: unknown };
            if (typeof ticket === `string`) {
                return new URLSearchParams({ ticket });
            }
        }
    } catch {
        // A failed mint is not a failed connection; fall through and let the upgrade report the problem.
    }
    return new URLSearchParams({ token: bearer.token, ...(connect === undefined ? {} : { connect }) });
};

/** What an address asks beside its auth: a list is the same key once for each. */
export type SocketQuery = Readonly<Record<string, string | readonly string[]>>;

// The daemon's base and the query an upgrade presents there, auth params and `extra` merged in; undefined when the
// sandbox isn't reachable or the sign-in gate was dismissed.
export const socketAddress = async (extra: SocketQuery = {}): Promise<{ base: string; query: string } | undefined> => {
    // Captured here and carried down so the address is the same sandbox's the ticket was minted against.
    const target = currentSandboxTarget();
    if (target === undefined) {
        return undefined;
    }
    const auth = await params(target);
    if (auth === undefined) {
        return undefined;
    }
    for (const [key, value] of Object.entries(extra)) {
        auth.delete(key);
        for (const each of typeof value === `string` ? [value] : value) {
            auth.append(key, each);
        }
    }
    return { base: target.base, query: auth.toString() };
};

// Full ws(s):// URL for `path` at `socketAddress`.
export const socketUrl = async (path: string, extra: SocketQuery = {}): Promise<string | undefined> => {
    const address = await socketAddress(extra);
    return address === undefined ? undefined : `${address.base.replace(/^http/, `ws`)}${path}?${address.query}`;
};
