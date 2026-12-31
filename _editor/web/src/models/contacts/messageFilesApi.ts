import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { elementAddress } from "../../client/endpoint/elementAddress";
import { useEndpoint } from "../../client/endpoint/useEndpoint";
import { sandboxBlob } from "../../client/sandbox/sandboxClient";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";

// THE FILES A MESSAGE CARRIES, as the messages seam (messagesApi.ts) reads them from the daemon: one whole, a picture of it
// at the size a conversation draws it, and where a player plays it from.

export interface MessageFilesApi {
    readonly file: (message: string, name: string) => Promise<Blob>;
    /**
     * A picture a message carries, or a frame of a recording, at the size a conversation draws it, in one of the encodings
     * `accept` names; undefined for one there is nothing smaller to draw of, whose file is drawn instead.
     */
    readonly picture: (message: string, name: string, accept: string) => Promise<Blob | undefined>;
    /** Where a player plays one of a message's recordings from as it goes; undefined where it is played from its bytes. */
    readonly playedFrom: (message: string, name: string) => Promise<string | undefined>;
    /** Where the browser saves one from by itself, whatever its size; undefined where it is saved from its bytes. */
    readonly savedFrom?: (message: string, name: string) => Promise<string | undefined>;
}

/** What the daemon is reached with. */
export interface MessageFileDoors {
    readonly blob: (path: string, init?: RequestInit) => Promise<Blob>;
    readonly supports: (route: string) => boolean;
    readonly mediaTicket: (file: { readonly id: string; readonly name: string }) => Promise<{ readonly ticket: string }>;
    readonly base: () => string | undefined;
}

const DAEMON: MessageFileDoors = {
    blob: (path, init) => sandboxBlob(path, init),
    supports: (route) => supportsRoute(route),
    mediaTicket: (file) => sandboxRpc.messages.mediaTicket(file),
    base: () => useEndpoint().daemonBase.value,
};

// The daemon's word for a file it draws nothing smaller of, or, from one older than the route, that it has none.
const NOT_DRAWN = new Set([404, 415]);
const PICTURES = `GET /s2s/messages/{id}/pictures/{name}`;

// The first daemon to hand a file over as one to save lists what arrived too.
const SAVES = `downloads.list`;

export const messageFilesApi = ({ blob, supports, mediaTicket, base }: MessageFileDoors = DAEMON): MessageFilesApi => {
    // A player asks for its own ranges and carries no session, so it goes by a pass for that one file (mediaUrl.ts likewise).
    const passFor = async (message: string, name: string, query = ``): Promise<string | undefined> => {
        const at = base();
        if (at === undefined || at === `` || !supports(`messages.mediaTicket`)) {
            return undefined;
        }
        const { ticket } = await mediaTicket({ id: message, name });
        return elementAddress(`${at}${rawRouteUrl(`GET /s2s/media/{ticket}`, { ticket })}${query}`);
    };
    return {
        file: (message, name) => blob(rawRouteUrl(`GET /s2s/messages/{id}/files/{name}`, { id: message, name })),
        picture: async (message, name, accept) => {
            if (!supports(PICTURES)) {
                return undefined;
            }
            try {
                return await blob(rawRouteUrl(PICTURES, { id: message, name }), { headers: { accept } });
            } catch (error) {
                if (error instanceof SandboxHttpError && NOT_DRAWN.has(error.status)) {
                    return undefined;
                }
                throw error;
            }
        },
        playedFrom: (message, name) => passFor(message, name),
        savedFrom: async (message, name) => (supports(SAVES) ? passFor(message, name, `?download=1`) : undefined),
    };
};
