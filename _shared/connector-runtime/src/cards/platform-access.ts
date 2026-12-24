// An hour of access token for a card signed in through the platform's own OAuth client (a field declaring `signIn`):
// the client secret a refresh needs stays on the platform, so the card's backend and listener ask the daemon, which
// trades the card's refresh token there and answers with the access token alone. The extension names
// `POST /capabilities/*/oauth-access` in its manifest's `permissions.daemon`.

export interface PlatformAccess {
    readonly accessToken: string;
    readonly expiresIn: number;
}

// The daemon or the platform refused. `reason` is the provider's own protocol code where it gave one (`invalid_grant`)
// or the daemon's sentence otherwise, for the extension to put into what the owner does about it.
export class PlatformAccessRefused extends Error {
    constructor(
        readonly reason: string,
        readonly status: number,
    ) {
        super(reason);
    }
}

// The one daemon call made for it; a backend's `api` and a listener process's are both one.
export interface PlatformAccessDaemon {
    readonly daemon: {
        readonly rpc: { readonly capabilities: { readonly oauthAccess: (input: { readonly id: string }) => Promise<PlatformAccess> } };
    };
}

export const mintPlatformAccess = async (api: PlatformAccessDaemon, id: string): Promise<PlatformAccess> => {
    try {
        return await api.daemon.rpc.capabilities.oauthAccess({ id });
    } catch (error) {
        // The typed client's refusals are oRPC errors carrying the status they were refused with; anything else
        // (the daemon unreachable) has none and is rethrown as it is.
        if (error instanceof Error && "status" in error && Number.isInteger(error.status)) {
            throw new PlatformAccessRefused(error.message, Number(error.status));
        }
        throw error;
    }
};
