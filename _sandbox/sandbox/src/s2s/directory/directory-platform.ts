import type { DirectoryAnnounceBody, DirectoryAnnounced, DirectorySearchAnswer, DirectorySearchBody } from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import type { Config } from "../../env.config.js";
import { callIngress, type IngressAnswer } from "../../system/platform-client.js";

// THE PLATFORM'S DIRECTORY as this daemon calls it (api-contract ingress `directoryAnnounce`, `directoryWithdraw`,
// `directorySearch`, all under the connect token): announce this sandbox's card, withdraw it, search for others. Each
// answers what came of it rather than throwing, since every caller retries or reports it in words.

// What one call came to: the answer, the platform's refusal in its own words, or that it could not be reached.
export type PlatformOutcome<T> =
    | { readonly kind: "ok"; readonly data: T }
    | { readonly kind: "refused"; readonly status: number; readonly error: string }
    | { readonly kind: "unreachable"; readonly error: string };

export interface DirectoryPlatform {
    readonly announce: (body: DirectoryAnnounceBody) => Promise<PlatformOutcome<DirectoryAnnounced>>;
    readonly withdraw: () => Promise<PlatformOutcome<unknown>>;
    readonly search: (body: DirectorySearchBody) => Promise<PlatformOutcome<DirectorySearchAnswer>>;
}

// How long one directory call may take before it counts as unreachable.
const DIRECTORY_CALL_MS = 15_000;

const outcomeOf = <O>(answer: IngressAnswer<O>): PlatformOutcome<O> => {
    if (answer.refusal !== undefined) {
        return { kind: "refused", status: answer.status, error: answer.refusal.slice(0, 500) };
    }
    return answer.data === undefined
        ? { kind: "refused", status: answer.status, error: "the platform answered something this sandbox does not read" }
        : { kind: "ok", data: answer.data };
};

const called = async <O>(run: () => Promise<IngressAnswer<O>>): Promise<PlatformOutcome<O>> => {
    try {
        return outcomeOf(await run());
    } catch (error) {
        return { kind: "unreachable", error: errorMessage(error).slice(0, 500) };
    }
};

/** The platform's directory under this daemon's connect token, or undefined when it has no platform or no token. */
export const ingressDirectory = (config: Config): DirectoryPlatform | undefined => {
    if (config.platform.url === "" || config.connectToken === "") {
        return undefined;
    }
    const signal = (): AbortSignal => AbortSignal.timeout(DIRECTORY_CALL_MS);
    return {
        announce: async (body) => called(() => callIngress(config, { route: "directoryAnnounce", input: body, signal: signal() })),
        withdraw: async () => called(() => callIngress(config, { route: "directoryWithdraw", input: {}, signal: signal() })),
        search: async (body) => called(() => callIngress(config, { route: "directorySearch", input: body, signal: signal() })),
    };
};
