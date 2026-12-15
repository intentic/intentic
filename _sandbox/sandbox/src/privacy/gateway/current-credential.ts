import { createHash } from "node:crypto";
import type { RelayBinding } from "./session-token.js";

/* A STORED CLAUDE ACCOUNT'S TURN SPENDS THE ACCOUNT'S CURRENT TOKEN, NOT THE ONE IT STARTED WITH.
   The CLI is handed one access token when it starts (CLAUDE_CODE_OAUTH_TOKEN) and never asks for another: its mid-turn
   refresh hook is installed only for its desktop and IDE entrypoints. Renewing an account's token revokes the old one,
   so until 2026-12-08 a rotation waited for a moment no turn held the token, and two minutes before expiry went ahead
   anyway and broke every turn still holding it: each was refused "OAuth token revoked" and resumed in a new CLI, losing
   what was in flight (176 conversations in five weeks on one sandbox whose turns ran two to seven hours). Every such
   turn now sends its model requests through the gateway (privacy/harness-route.ts), which sends the account's current
   token in place of the one the CLI holds, so a rotation never reaches a running turn.

   Stood in only for the token the session was minted for (its digest is in the signed session), and only while a
   runtime given that token still runs (`held`): the gateway answers on the sandbox's public address, and an address
   seen beside its token must not become a standing credential that outlives its turn. Anything else goes as it came.

   An answer refusing the token sent (401, or 403 "OAuth token has been revoked", as the CLI itself reads them) asks for
   a replacement once (`replace`): a rotation that landed between reading the token and the provider reading it is
   adopted, and a token the provider revoked on its own side is re-minted from the account. The request goes again with
   it. One that yields nothing new reaches the runtime as it came, which ends the turn refused for the auth re-run
   (agent/run/turn/turn-resume.ts) as before. The answer itself streams through untouched: only a refusal, a few hundred
   bytes, is read whole. */

export interface RelayCredentials {
    // Whether a runtime given the token with this digest still runs.
    readonly held: (digest: string) => boolean;
    // Told the token each request for that runtime went with: what a refusal it ends on was a refusal of.
    readonly sent: (digest: string, token: string) => void;
    // The account's token to send now; undefined when it has none (signed out), and the request goes as it came.
    readonly current: (account: string) => Promise<string | undefined>;
    // A replacement for `rejected` once the provider refused it; undefined, or `rejected` itself, when there is none.
    readonly replace: (account: string, rejected: string) => Promise<string | undefined>;
}

// What a session binds instead of the token itself: a URL carrying it must not carry the credential.
export const tokenDigest = (token: string): string => createHash("sha256").update(token).digest("base64url").slice(0, 32);

const bearerOf = (headers: Headers): string | undefined => /^Bearer\s+(\S+)$/iu.exec(headers.get("authorization")?.trim() ?? "")?.[1];

/** The binding a request is stood in under, or undefined to send it as it came. */
export const standInFor = (relay: RelayBinding | undefined, headers: Headers, credentials: RelayCredentials | undefined): RelayBinding | undefined => {
    if (relay === undefined || credentials === undefined) {
        return undefined;
    }
    const presented = bearerOf(headers);
    return presented !== undefined && tokenDigest(presented) === relay.held && credentials.held(relay.held) ? relay : undefined;
};

// The CLI's own reading of a revoked token answered with a 403 (and of any 401) as a refusal of the credential.
const REVOKED_403 = "OAuth token has been revoked";

// A 401 or 403 read whole, and whether it refuses the credential it carried (so a successor may be asked for); undefined
// for any other answer, which is left unread. A 403 that is not a revocation (an organization that does not allow OAuth,
// a model the account is not entitled to) is read too, so it must go on as `asCame` rebuilds it: handing on the answer
// whose body was read here gave the runtime a locked stream, which the gateway reported as an unreachable provider.
const refusalOf = async (response: Response): Promise<{ readonly body: string; readonly replaceable: boolean } | undefined> => {
    if (response.status !== 401 && response.status !== 403) {
        return undefined;
    }
    const body = await response.text();
    return { body, replaceable: response.status === 401 || body.includes(REVOKED_403) };
};

// A refusal read whole, as the runtime would have had it.
const asCame = (response: Response, body: string): Response =>
    new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });

const withBearer = (init: RequestInit | undefined, token: string): RequestInit => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return { ...init, headers };
};

/**
 * `send`, carrying the bound account's current token instead of the runtime's, and asking once for a replacement when
 * the provider refuses it. The body must be bytes in hand (the gateway reads it whole), so it can go twice.
 */
export const standingIn = (send: typeof fetch, credentials: RelayCredentials, relay: RelayBinding, warn: (message: string, error?: Error) => void): typeof fetch =>
    // SAFETY: only ever called as a function, the way the gateway sends; fetch's static extras are never read off it.
    (async (input: string | URL | Request, init?: RequestInit) => {
        const sendWith = (token: string): Promise<Response> => {
            credentials.sent(relay.held, token);
            return send(input, withBearer(init, token));
        };
        const token = await credentials.current(relay.account).catch((error: Error) => {
            warn("privacy gateway: the account's current token could not be read, sending the runtime's own", error);
            return undefined;
        });
        if (token === undefined) {
            const own = bearerOf(new Headers(init?.headers));
            if (own !== undefined) {
                credentials.sent(relay.held, own);
            }
            return send(input, init);
        }
        const answer = await sendWith(token);
        const refusal = await refusalOf(answer);
        if (refusal === undefined) {
            return answer;
        }
        if (!refusal.replaceable) {
            return asCame(answer, refusal.body);
        }
        const replacement = await credentials.replace(relay.account, token).catch((error: Error) => {
            warn("privacy gateway: a refused token could not be replaced", error);
            return undefined;
        });
        if (replacement === undefined || replacement === token) {
            return asCame(answer, refusal.body);
        }
        return sendWith(replacement);
    }) as typeof fetch;
