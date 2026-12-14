import type {
    IngressOutput,
    ShareCommitBody,
    ShareCreateBody,
    ShareCreated,
    ShareListAnswer,
    ShareSettingsBody,
    ShareStatus,
} from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import type { Config } from "../env.config.js";
import { callIngress, type DaemonIngressRoute, type IngressCall, type RawBody } from "../system/platform-client.js";

// THE PLATFORM'S SIDE OF A LINK, under this sandbox's connect token (api-contract's PLATFORM_INGRESS share* routes): it
// keeps the sealed blobs and the counts, and never a key. Every refusal is told apart here once, so the service words it.
//
// - no-platform: this sandbox is registered with no platform (no URL or no connect token).
// - not-offered: the platform keeps no shares: 503 anywhere, or 404 where a platform from before shares has no route.
// - unreachable: the platform could not be reached at all.
// - unknown: a per-share route's 404, a share that is not (or no longer) this sandbox's.
// - gone: 410, a share removed or past its expiry.
// - held: 409 "held", a share taken down after a report.
// - refused: anything else, with the platform's sentence.
export type ShareLinksFailure = "no-platform" | "not-offered" | "unreachable" | "unknown" | "gone" | "held" | "refused";

export class ShareLinksPlatformError extends Error {
    constructor(
        readonly failure: ShareLinksFailure,
        message: string,
        readonly status?: number,
    ) {
        super(message);
        this.name = "ShareLinksPlatformError";
    }
}

export interface ShareLinksPlatform {
    // Whether this sandbox has a platform to ask at all.
    readonly registered: () => boolean;
    // Its shares' counts and the account's limits: every share with no ids, none with `[]` (limits only), else those named.
    readonly list: (ids?: readonly string[]) => Promise<ShareListAnswer>;
    readonly create: (body: ShareCreateBody) => Promise<ShareCreated>;
    readonly blob: (id: string, blobId: string, body: RawBody) => Promise<void>;
    readonly commit: (id: string, body: ShareCommitBody) => Promise<ShareStatus>;
    readonly settings: (id: string, body: ShareSettingsBody) => Promise<ShareStatus>;
    readonly remove: (id: string) => Promise<void>;
}

const NOT_OFFERED = "the platform this sandbox is registered with does not keep shared links";

// A route's refusal as one of the failures above. A 404 means no shares only on the two routes that name no share.
const failureOf = (route: DaemonIngressRoute, status: number, refusal: string): ShareLinksPlatformError => {
    const perShare = route !== "shareCreate" && route !== "shareList";
    if (status === 503 || (status === 404 && !perShare)) {
        return new ShareLinksPlatformError("not-offered", NOT_OFFERED, status);
    }
    if (status === 404) {
        return new ShareLinksPlatformError("unknown", "the platform no longer knows this link", status);
    }
    if (status === 410) {
        return new ShareLinksPlatformError("gone", "the platform has already taken this link down or let it expire", status);
    }
    if (status === 409 && /\bheld\b/iu.test(refusal)) {
        return new ShareLinksPlatformError("held", "the platform took this link down after a report, until its people have looked at it", status);
    }
    return new ShareLinksPlatformError("refused", `the platform refused: ${refusal}`, status);
};

export const platformShareLinks = (config: Config): ShareLinksPlatform => {
    const registered = (): boolean => config.platform.url !== "" && config.connectToken !== "";
    const ask = async <K extends DaemonIngressRoute>(call: IngressCall<K>): Promise<IngressOutput<K>> => {
        if (!registered()) {
            throw new ShareLinksPlatformError("no-platform", "this sandbox is not registered with a platform, which is what keeps a shared link's copy");
        }
        let answer;
        try {
            answer = await callIngress(config, call);
        } catch (error) {
            throw new ShareLinksPlatformError("unreachable", `the platform could not be reached (${errorMessage(error)})`);
        }
        if (answer.refusal !== undefined) {
            throw failureOf(call.route, answer.status, answer.refusal);
        }
        if (answer.data === undefined) {
            throw new ShareLinksPlatformError("refused", "the platform answered in a shape this sandbox does not read", answer.status);
        }
        return answer.data;
    };
    return {
        registered,
        list: (ids) => ask({ route: "shareList", input: ids === undefined ? {} : { ids: [...ids] } }),
        create: (body) => ask({ route: "shareCreate", input: body }),
        blob: async (id, blobId, body) => {
            await ask({ route: "shareBlob", params: { id, blobId }, raw: body });
        },
        commit: (id, body) => ask({ route: "shareCommit", params: { id }, input: body }),
        settings: (id, body) => ask({ route: "shareSettings", params: { id }, input: body }),
        remove: async (id) => {
            await ask({ route: "shareRemove", params: { id } });
        },
    };
};
