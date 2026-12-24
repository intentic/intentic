import type { ShareCommitBody, ShareCreateBody, ShareCreated, ShareListAnswer, ShareSettingsBody, ShareStatus } from "@intentic/api-contract/ingress";
import type { RawBody } from "../system/platform-client.js";

// WHO KEEPS A LINK'S COPY: the platform (share-links-platform.ts), so the link opens while this sandbox is off, or this
// sandbox itself (sandbox-keeper.ts), served from its own public address. Either holds the sealed blobs, who may open them
// and the counts, and never a key. Every refusal is told apart here once, so the service words it.
//
// - no-platform: this sandbox is registered with no platform (no URL or no connect token).
// - not-offered: the platform keeps no shares: 503 anywhere, or 404 where a platform from before shares has no route.
// - unreachable: the platform could not be reached at all, or this sandbox has no public address to serve a copy from.
// - unknown: a per-share route's 404, a share that is not (or no longer) this sandbox's.
// - gone: 410, a share removed or past its expiry.
// - held: 409 "held", a share taken down after a report.
// - refused: anything else, with the keeper's sentence.
export type LinkKeeperFailure = "no-platform" | "not-offered" | "unreachable" | "unknown" | "gone" | "held" | "refused";

export class LinkKeeperError extends Error {
    constructor(
        readonly failure: LinkKeeperFailure,
        message: string,
        readonly status?: number,
    ) {
        super(message);
        this.name = "LinkKeeperError";
    }
}

export interface LinkKeeper {
    // Whether a new link can be kept there at all: a platform to ask, or an address of this sandbox's own.
    readonly registered: () => boolean;
    // Its shares' counts and the limits: every share with no ids, none with `[]` (limits only), else those named.
    readonly list: (ids?: readonly string[]) => Promise<ShareListAnswer>;
    readonly create: (body: ShareCreateBody) => Promise<ShareCreated>;
    readonly blob: (id: string, blobId: string, body: RawBody) => Promise<void>;
    readonly commit: (id: string, body: ShareCommitBody) => Promise<ShareStatus>;
    readonly settings: (id: string, body: ShareSettingsBody) => Promise<ShareStatus>;
    readonly remove: (id: string) => Promise<void>;
}
