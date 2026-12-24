// A delegated OAuth sign-in's refresh token, stored on its card through the daemon's oauth-token route (a card whose
// manifest declares `refreshToken`), rather than printed for someone to paste. A card's backend or listener process
// calls it under its extension's own token and names the route in its manifest's `permissions.daemon`. The daemon writes
// only the declared field, and only for a caller holding the card's current token while the card still holds what the
// sign-in was made against.

export interface RefreshTokenWrite {
    // The card, by its id or by the id its env suffix spells.
    readonly id: string;
    // The card's settings the sign-in was made against, by field key.
    readonly binding: Readonly<Record<string, string>>;
    // The token this process held: empty before the card's first sign-in.
    readonly previous: string;
    readonly refreshToken: string;
    // An interactive sign-in rather than a rotation: restarts the card's listener.
    readonly login?: boolean;
}

// `superseded`: the card already holds a newer token than `previous`, because another process rotated first. Microsoft
// keeps each refresh token it issued valid until it expires, so the caller carries on with its own.
export type RefreshTokenStored = "stored" | "superseded";

const CONFLICT = 409;

// The one daemon call made here; a backend's `api` and a listener process's are both one.
export interface RefreshTokenDaemon {
    readonly daemon: {
        readonly rpc: { readonly capabilities: { readonly oauthToken: (input: RefreshTokenWrite) => Promise<{ readonly ok: true }> } };
    };
}

export const storeRefreshToken = async (api: RefreshTokenDaemon, write: RefreshTokenWrite): Promise<RefreshTokenStored> => {
    try {
        await api.daemon.rpc.capabilities.oauthToken({ ...write, login: write.login === true });
        return "stored";
    } catch (error) {
        // SAFETY: the typed client's refusals are ORPC errors carrying the HTTP status they were refused with; anything
        // else has no `status` and is rethrown.
        if ((error as { status?: number }).status === CONFLICT && write.previous !== "" && write.login !== true) {
            return "superseded";
        }
        throw error;
    }
};
