import type { IngressOutput } from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import type { Config } from "../env.config.js";
import { callIngress, type DaemonIngressRoute, type IngressCall } from "../system/platform-client.js";
import { type LinkKeeper, LinkKeeperError } from "./link-keeper.js";

// The platform as a link's keeper, under this sandbox's connect token (api-contract's PLATFORM_INGRESS share* routes).

const NOT_OFFERED = "the platform this sandbox is registered with does not keep shared links";

// A route's refusal as one of the failures above. A 404 means no shares only on the two routes that name no share.
const failureOf = (route: DaemonIngressRoute, status: number, refusal: string): LinkKeeperError => {
    const perShare = route !== "shareCreate" && route !== "shareList";
    if (status === 503 || (status === 404 && !perShare)) {
        return new LinkKeeperError("not-offered", NOT_OFFERED, status);
    }
    if (status === 404) {
        return new LinkKeeperError("unknown", "the platform no longer knows this link", status);
    }
    if (status === 410) {
        return new LinkKeeperError("gone", "the platform has already taken this link down or let it expire", status);
    }
    if (status === 409 && /\bheld\b/iu.test(refusal)) {
        return new LinkKeeperError("held", "the platform took this link down after a report, until its people have looked at it", status);
    }
    return new LinkKeeperError("refused", `the platform refused: ${refusal}`, status);
};

export const platformKeeper = (config: Config): LinkKeeper => {
    const registered = (): boolean => config.platform.url !== "" && config.connectToken !== "";
    const ask = async <K extends DaemonIngressRoute>(call: IngressCall<K>): Promise<IngressOutput<K>> => {
        if (!registered()) {
            throw new LinkKeeperError("no-platform", "this sandbox is not registered with a platform, which is what keeps a shared link's copy");
        }
        let answer;
        try {
            answer = await callIngress(config, call);
        } catch (error) {
            throw new LinkKeeperError("unreachable", `the platform could not be reached (${errorMessage(error)})`);
        }
        if (answer.refusal !== undefined) {
            throw failureOf(call.route, answer.status, answer.refusal);
        }
        if (answer.data === undefined) {
            throw new LinkKeeperError("refused", "the platform answered in a shape this sandbox does not read", answer.status);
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
