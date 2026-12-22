import type {
    DirectoryAnnounceBody,
    DirectoryAnnounced,
    DirectorySearchAnswer,
    DirectorySearchBody,
    ListedWithdrawBody,
} from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import type { Config } from "../../env.config.js";
import { callIngress, callListedIngress, type IngressAnswer } from "../../system/platform-client.js";

// THE PLATFORM'S DIRECTORY as this daemon calls it (api-contract ingress `directoryAnnounce`, `directoryWithdraw`,
// `directorySearch`, all under the connect token): announce this sandbox's card, withdraw it, search for others; and
// the directory of each other platform it is listed on (`listedAnnounce`, `listedWithdraw`, under no token). Each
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

/** Where the directory holds a card for a key: each card's address, to be confirmed at that address before it is believed. */
export const listedAtOf =
    (platform: Pick<DirectoryPlatform, "search"> | undefined) =>
    async (fingerprint: string): Promise<readonly string[]> => {
        const answer = await platform?.search({ fingerprint, limit: 1 });
        // A platform from before this filter answers whoever it likes: only this key's own card counts.
        return answer?.kind === "ok" ? answer.data.entries.filter((entry) => entry.card.fingerprint === fingerprint).map((entry) => entry.card.address) : [];
    };

// The directory of a platform this sandbox is listed on besides its home (api-contract ingress `listedAnnounce`,
// `listedWithdraw`): no connect token, the card with its identity document, or a signed withdraw, being the whole proof.
// A 404 from either means that platform holds no row pinned to this identity.
export interface ListedPlatform {
    readonly announce: (body: DirectoryAnnounceBody) => Promise<PlatformOutcome<DirectoryAnnounced>>;
    readonly withdraw: (body: ListedWithdrawBody) => Promise<PlatformOutcome<unknown>>;
}

/**
 * The directory at `platform` (an https origin), never asked while its host is one `hostProblem` refuses (a loopback,
 * private or link-local one, unless the private-hosts switch is on): that reads as a refusal in words, as the
 * identity fetch does.
 */
export const listedDirectory = (platform: string, hostProblem: (host: string) => string | undefined): ListedPlatform => {
    const signal = (): AbortSignal => AbortSignal.timeout(DIRECTORY_CALL_MS);
    const { host } = new URL(platform);
    const guarded = async <O>(run: () => Promise<IngressAnswer<O>>): Promise<PlatformOutcome<O>> => {
        const problem = hostProblem(host);
        return problem === undefined ? called(run) : { kind: "refused", status: 403, error: `${host} is no address this sandbox posts to: ${problem}` };
    };
    return {
        announce: async (body) => guarded(() => callListedIngress(platform, { route: "listedAnnounce", input: body, signal: signal() })),
        withdraw: async (body) => guarded(() => callListedIngress(platform, { route: "listedWithdraw", input: body, signal: signal() })),
    };
};
