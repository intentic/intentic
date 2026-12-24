import { type Connection, credentialOf } from "./accounts.js";
import { mintToken, type PlatformMint } from "./token.js";

// One account's bearer token, reused for its hour and held in memory alone. Until 2026-12-24 `gw` was a process of its
// own per command and shared the token through a file in the workspace, which every process there could read.

// A token about to expire will 401 mid-request, so it is minted again a minute early.
const SKEW_SECONDS = 60;

export interface Session {
    readonly connection: Connection;
    // The bearer token for this hour, minted on first use.
    readonly token: () => Promise<string>;
    // Drops the held token and mints a fresh one; what a 401 mid-command means.
    readonly refresh: () => Promise<string>;
}

// `platform` is how a card signed in with Connect Google is minted for, through the daemon.
export const openSession = (connection: Connection, platform: PlatformMint, clock: () => number = Date.now): Session => {
    const credential = credentialOf(connection);
    const seconds = (): number => Math.floor(clock() / 1000);
    let held: Promise<string> | undefined;
    let expiresAt = 0;

    const mint = (): Promise<string> => {
        const minting = mintToken(connection, credential, seconds(), platform).then(
            (minted) => {
                expiresAt = minted.expiresAt;
                return minted.token;
            },
            (error: Error) => {
                if (held === minting) {
                    held = undefined;
                }
                throw error;
            },
        );
        expiresAt = Number.POSITIVE_INFINITY;
        held = minting;
        return minting;
    };

    return {
        connection,
        token: () => (held === undefined || expiresAt - SKEW_SECONDS <= seconds() ? mint() : held),
        refresh: mint,
    };
};

/** One session per account and person acted as, opened anew once the card's sign-in or access changes. */
export const sessionPool = (platform: PlatformMint): ((connection: Connection) => Session) => {
    const sessions = new Map<string, { readonly signIn: string; readonly session: Session }>();
    return (connection) => {
        const who = JSON.stringify([connection.name, connection.email]);
        const signIn = JSON.stringify([connection.credential, connection.access]);
        const known = sessions.get(who);
        if (known?.signIn === signIn) {
            return known.session;
        }
        const session = openSession(connection, platform);
        sessions.set(who, { signIn, session });
        return session;
    };
};
