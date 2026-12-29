import { localDaemonPort, localDaemonUrlInsecure } from "@intentic/sandbox-run";
import { sandboxIdOfToken } from "@intentic/sandbox-run/slug";

// Which address this browser dials for the active daemon: pure, so the policy is testable without a network.
// Never infers "same machine" (unanswerable from a browser); only asks "does this address reach my daemon" via a
// bounded, identity-checked probe, ICE-style. Per-browser only, never written back to the platform.

// Loopback answers sub-millisecond; near this means a hung socket, kept below the connection watchdog.
const PROBE_TIMEOUT_MS = 1500;

// Where a daemon call goes, by kind:
//   public: the platform's registered URL, reachable from anywhere.
//   local: HTTPS on a public name resolving to loopback (no CA can sign a loopback address itself).
//   local-insecure: plain HTTP on 127.0.0.1, refused by Safari as mixed content (WebKit 171934); the fallback
//     when DNS or the internet is down.
export type EndpointKind = "local" | "local-insecure" | "public";

export interface Endpoint {
    readonly kind: EndpointKind;
    readonly base: string;
    // Chosen because no candidate answered (the sandbox asleep, stopped or still booting), not because this one did: the
    // tunnel by default, re-probed once `UNANSWERED_RETRY_MS` has passed rather than kept for good.
    readonly unanswered?: true;
    // On the tunnel's answer alone: this computer's own plain port answered as the sandbox too, so it runs here.
    // `uncertified`: its certified name, which beats the tunnel, was asked first and did not answer, so it is asked again;
    // a sandbox just made has its certificate a minute or so after its tunnel (2026-12-27: a page opened in that minute
    // kept the tunnel for good, and took its reader for someone at another computer). `unnamed`: it has no such name.
    readonly here?: `uncertified` | `unnamed`;
}

/** An answer a better one may replace: asked again on the ladder below, where any other stands. */
export const isProvisional = (endpoint: Endpoint): boolean => endpoint.kind === `local-insecure` || endpoint.here === `uncertified`;

// What endpoint selection needs about a sandbox: its public address, the token the loopback port derives from,
// and where it runs. Shaped to match `SandboxSummary`'s fields so a caller forwards facts rather than computing them.
export interface Addressing {
    readonly daemonUrl: string;
    readonly token: string | undefined;
    readonly hosted: object | null;
    // Certified loopback hostname as the platform reports it; null or absent means no certified shortcut exists.
    readonly localHostname?: string | null;
    // The 12-hex id the loopback port derives from, where it is known without the token: a sandbox this device remembers
    // (deviceDirectory.ts `localId`), opened directly while the platform is down, or one connected by an address that
    // carries it (addressingOf.ts). The token's own id wins when both are.
    readonly localId?: string | undefined;
}

// A phone never runs a sandbox (a computer's Docker or the platform does). Android's "desktop site" mode and an iPad
// reading as a Mac pass for computers, and just keep probing.
export const phoneBrowser = (userAgent: string): boolean => /android|iphone|ipad|ipod/i.test(userAgent);

// Cheap NO, not a definite yes: true unless the platform hosts the machine itself (known non-local, e.g. Fly) or this
// browser is on a phone, since a probe here costs a Local Network Access prompt best not spent on an address that
// cannot answer, and a phone that allowed it once would probe a dead loopback on every launch.
export const couldBeOnThisMachine = (sandbox: Pick<Addressing, "hosted">, userAgent: string = globalThis.navigator?.userAgent ?? ``): boolean =>
    sandbox.hosted === null && !phoneBrowser(userAgent);

// 12-hex sandbox id from the connect token (the run contract's WebCrypto twin of `sandboxIdFromToken`). Derived from
// the token, not the daemon URL: on own-Cloudflare, the URL's subdomain need not match the token-derived port. An empty
// token has no id, and the empty string it reads as here matches no daemon's answer.
export const sandboxIdOf = async (connectToken: string): Promise<string> => (await sandboxIdOfToken(connectToken)) ?? ``;

// Certified loopback address: hostname from the platform, port from the container's publish
// (@intentic/sandbox-run). The platform is the only source for the name.
export const certifiedLoopbackUrl = (sandboxId: string, hostname: string | null | undefined): string | undefined =>
    hostname === null || hostname === undefined || hostname === `` ? undefined : `https://${hostname}:${localDaemonPort(sandboxId)}`;

// The id this computer's loopback port for the sandbox derives from: read off the connect token when there is one (as it
// always was, an empty answer included), else the one remembered for it; undefined when neither says.
export const loopbackIdOf = async (sandbox: Pick<Addressing, "token" | "localId">): Promise<string | undefined> =>
    sandbox.token === undefined || sandbox.token === `` ? sandbox.localId : await sandboxIdOf(sandbox.token);

// Ranked by what usually multiplexes, not by distance: certified loopback and tunnel (h2 in most browsers) outrank plain
// HTTP/1.1 (six connections per origin), which is only worth it when DNS or the internet is down entirely. What this
// browser actually negotiated is measured apart (streamBudget.ts), since WebKitGTK speaks HTTP/1.1 even to the
// certified name. No loopback id (no token and none remembered), or a non-local machine, collapses to the tunnel alone.
export const candidatesFor = async (sandbox: Addressing): Promise<Endpoint[]> => {
    const tunnel: Endpoint = { kind: `public`, base: sandbox.daemonUrl };
    const id = couldBeOnThisMachine(sandbox) ? await loopbackIdOf(sandbox) : undefined;
    if (id === undefined) {
        return [tunnel];
    }
    // Hostname comes from the platform (Addressing); the port is still derived from the container's publish.
    const secure = certifiedLoopbackUrl(id, sandbox.localHostname);
    return [
        ...(secure === undefined ? [] : [{ kind: `local`, base: secure } as const]),
        tunnel,
        { kind: `local-insecure`, base: localDaemonUrlInsecure(id) },
    ];
};

// `local-insecure` is provisional, not final: unlike the other two kinds, a better address may appear as the
// network heals, so it is re-probed rather than trusted indefinitely, at most this long apart.
export const PROMOTION_INTERVAL_MS = 60_000;

/* PLAIN HTTP IS LEFT AS SOON AS A BETTER ROUTE ANSWERS (2026-12-15). It used to stand a minute between probes, so a
   browser that fell to it while the tunnel flapped and the sandbox stalled under memory pressure stayed on HTTP/1.1's
   six connections for up to a minute after both had recovered, its agents' output waiting its turn. It is now asked
   again on a ladder that starts fast: 5 s after the probe that chose it, then 10, 20, 40 and every minute after, while
   each probe chooses it again; any other answer starts the ladder over. A stream starved on its pool asks at once
   (useEndpoint.ts), no sooner than the floor after the last probe, whose answer is still news. */
export const PLAIN_HTTP_REPROBE_FLOOR_MS = 5_000;

const laddered = (found: number, ceilingMs: number): number => Math.min(PLAIN_HTTP_REPROBE_FLOOR_MS * 2 ** Math.max(0, found - 1), ceilingMs);

/** How long plain HTTP stands before the route is asked again, after `found` probes in a row chose it (1: the first). */
export const plainHttpStandsMs = (found: number): number => laddered(found, PROMOTION_INTERVAL_MS);

/** The tunnel to a sandbox that runs here (`Endpoint.here`) starves nothing, so a certificate that never comes, or a
 *  network that will not name this computer, is asked about ever more rarely. */
export const TUNNEL_HERE_INTERVAL_MS = 30 * 60_000;

/** How long a provisional answer stands, after `found` probes in a row gave it. */
export const provisionalStandsMs = (endpoint: Endpoint | undefined, found: number): number =>
    endpoint?.kind === `public` ? laddered(found, TUNNEL_HERE_INTERVAL_MS) : plainHttpStandsMs(found);

// A default nothing vouched for is re-asked far sooner. 2026-10-21: a tab that opened a sleeping sandbox found every
// candidate silent, defaulted to the tunnel and kept it for good, so when the edge then sat on that sandbox's requests
// for minutes after the wake, the tab waited on the tunnel while its own loopback answered.
export const UNANSWERED_RETRY_MS = 10_000;

// `standsMs`: how long a provisional answer stands (provisionalStandsMs, or the floor for a starved stream); the
// ladder's ceiling when not said.
export const settledEndpoint = (
    endpoint: Endpoint | undefined,
    resolvedAt: number | undefined,
    now: number,
    standsMs: number = PROMOTION_INTERVAL_MS,
): boolean => {
    if (endpoint === undefined) {
        return false;
    }
    // A missing timestamp reads as "just now": an undated answer is not aged out on evidence that does not exist.
    const age = now - (resolvedAt ?? now);
    if (endpoint.unanswered === true) {
        return age < UNANSWERED_RETRY_MS;
    }
    return !isProvisional(endpoint) || age < standsMs;
};

// Generous versus the loopback budget, so a slow-but-alive tunnel is not mistaken for a dead one.
const TUNNEL_PROBE_TIMEOUT_MS = 5000;

// Only the call form this module makes; `typeof fetch` would also demand `preconnect`, which no caller here uses.
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// Unauthenticated (`/health` bypasses the gate), so a candidate is identity-checked before any credential reaches
// it. Every failure mode returns `false`: they all mean the same thing, try the next candidate, none worth surfacing to
// the user. With no id to expect, it asks only whether a sandbox answers there at all: the question a member can put,
// holding no connect token to derive the id from.
export const healthAnswers = async (
    base: string,
    expectedSandboxId: string | undefined,
    budgetMs = TUNNEL_PROBE_TIMEOUT_MS,
    fetchImpl: FetchLike = fetch,
): Promise<boolean> => {
    try {
        const response = await fetchImpl(`${base}/health`, { cache: `no-store`, signal: AbortSignal.timeout(budgetMs) });
        if (!response.ok) {
            return false;
        }
        const body = (await response.json()) as { sandboxId?: unknown };
        return expectedSandboxId === undefined || body.sandboxId === expectedSandboxId;
    } catch {
        return false;
    }
};

// Same check as `healthAnswers`, picking the timeout budget by candidate kind. Kept separate because
// `sandboxSession` also probes an already-chosen address, not a list of candidates.
export const probeEndpoint = (endpoint: Endpoint, expectedSandboxId: string, fetchImpl: FetchLike = fetch): Promise<boolean> =>
    healthAnswers(endpoint.base, expectedSandboxId, endpoint.kind === `public` ? TUNNEL_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS, fetchImpl);

// A dead shortcut and a busy daemon look alike from the shortcut alone: only the tunnel answering while the shortcut does
// not puts the fault on the path. Both probes run at once, so the verdict costs the slower budget, not the sum.
export const shortcutFailedAlone = async (
    shortcut: Endpoint,
    tunnelBase: string,
    expectedSandboxId: string,
    fetchImpl: FetchLike = fetch,
): Promise<boolean> => {
    const [local, tunnel] = await Promise.all([
        probeEndpoint(shortcut, expectedSandboxId, fetchImpl),
        healthAnswers(tunnelBase, expectedSandboxId, TUNNEL_PROBE_TIMEOUT_MS, fetchImpl),
    ]);
    return !local && tunnel;
};

// Returns the first candidate that answers; the tunnel is trusted without a probe only when nothing follows it
// (the registry's own address). Loopback forms are never trusted untested: a port answering there is not proof it is
// this sandbox. When none answers, the tunnel is the default, marked `unanswered` so it is asked again. The tunnel's own
// answer says nothing of where the sandbox runs, so this computer's plain port is asked that beside it (`here`).
export const selectEndpoint = async (sandbox: Addressing, fetchImpl: FetchLike = fetch): Promise<Endpoint> => {
    const candidates = await candidatesFor(sandbox);
    const expected = (await loopbackIdOf(sandbox)) ?? ``;
    for (const [index, candidate] of candidates.entries()) {
        if (candidate.kind === `public` && index === candidates.length - 1) {
            return candidate;
        }
        // Candidate order is the fallback order.
        if (!(await probeEndpoint(candidate, expected, fetchImpl))) {
            continue;
        }
        const plain = candidate.kind === `public` ? candidates.find(({ kind }) => kind === `local-insecure`) : undefined;
        if (plain !== undefined && (await probeEndpoint(plain, expected, fetchImpl))) {
            return { ...candidate, here: candidates[0]?.kind === `local` ? `uncertified` : `unnamed` };
        }
        return candidate;
    }
    return { kind: `public`, base: sandbox.daemonUrl, unanswered: true };
};
