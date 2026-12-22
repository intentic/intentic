import type { HsigPublicKey } from "@intentic/sandbox-contract/crypto";
import { isSandboxPassPq, SANDBOX_PASS_HEADER, type SandboxPass, verifySandboxPass, verifySandboxPassPq } from "@intentic/sandbox-contract/sandbox-pass";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import { refusesClassical } from "../auth/platform/platform-hybrid-key.js";
import type { Services } from "../composition.js";

/* ADMISSION AT THE ONE PASS-ADMITTED DOOR, the introduction a first report makes (messages/contact-bootstrap.routes.ts,
 * docs/architecture/account-routing.md). In order, so a refusal costs as little as the earliest gate that can say no:
 * 1. the pass: signed by the platform's key (waited for briefly on a sandbox that has not announced yet), addressed to this
 *    sandbox, for a report; `sp2` by its hybrid key, and `sp1` only until an announce pins that key (2026-12-01,
 *    auth/platform/platform-hybrid-key.ts);
 * 2. the sender's minute, so a runaway sandbox buys a minute of introductions here.
 * The person a pass names is attribution only and opens nothing: what a person may do here is their contact's grants.
 * Each refusal says what to do in words an agent can act on, beside a `code` naming which it is. */

// How long to wait for the platform's key on a sandbox that has not announced yet, before refusing as "try again".
const KEY_WAIT_MS = 3_000;

// Introductions one sending sandbox may ask for in a minute.
export const INTRODUCTIONS_PER_MINUTE = 30;

export type RouteRefusalCode = "unready" | "pass" | "rate";

export interface RouteAdmissionDeps {
    readonly identityKey: (waitMs: number) => Promise<string | undefined>;
    // Its hsig/1 twin, for `sp2`, and whether `sp1` is refused by now; absent, only `sp1` is taken.
    readonly identityKeyPq?: (waitMs: number) => Promise<HsigPublicKey | undefined>;
    readonly refusesClassical?: () => boolean;
    // This sandbox's tunnel id.
    readonly self: string | undefined;
    readonly now?: () => number;
}

// A sliding minute per key, in memory: a restart forgets it, which costs at most one more minute.
const minuteLimiter = (now: () => number) => {
    const minute = new Map<string, number[]>();
    return (key: string, max: number): boolean => {
        const at = now();
        const recent = (minute.get(key) ?? []).filter((stamp) => at - stamp < 60_000);
        const limited = recent.length >= max;
        if (!limited) {
            recent.push(at);
        }
        minute.set(key, recent);
        return limited;
    };
};

const refuse = (c: Context<AppEnv>, status: 401 | 429 | 503, code: RouteRefusalCode, error: string): Response => c.json({ error, code }, status);

export const createRouteAdmission = (deps: RouteAdmissionDeps) => {
    const now = deps.now ?? Date.now;
    const limited = minuteLimiter(now);

    // The pass the header carries if the platform signed it, by its version; "unready" when the key it needs is not known yet.
    const passOf = async (token: string): Promise<SandboxPass | undefined | "unready"> => {
        if (isSandboxPassPq(token)) {
            const keyPq = await deps.identityKeyPq?.(KEY_WAIT_MS);
            return keyPq === undefined ? "unready" : verifySandboxPassPq(keyPq, token, now());
        }
        if (deps.refusesClassical?.() === true) {
            return undefined;
        }
        const key = await deps.identityKey(KEY_WAIT_MS);
        return key === undefined ? "unready" : verifySandboxPass(key, token, now());
    };

    /** The report pass a request carries, or the refusal to answer it with. */
    return async (c: Context<AppEnv>): Promise<SandboxPass | Response> => {
        const pass = deps.self === undefined ? "unready" : await passOf(c.req.header(SANDBOX_PASS_HEADER) ?? "");
        if (pass === "unready") {
            return refuse(c, 503, "unready", "this sandbox has not heard from the platform yet, so it cannot check a pass: try again shortly");
        }
        if (pass === undefined || pass.to !== deps.self || pass.scope !== "report") {
            return refuse(c, 401, "pass", "this pass is not one the platform signed for this sandbox and this door, or it has expired: resolve it again");
        }
        return limited(pass.from, INTRODUCTIONS_PER_MINUTE) ? refuse(c, 429, "rate", "rate limited: too many introductions from your sandbox this minute") : pass;
    };
};

export type AdmitRoute = ReturnType<typeof createRouteAdmission>;

// One admission per daemon, so a sender's minute is one count however the route table is built.
// allow(module-state): one admission per daemon's services.
const admissions = new WeakMap<Services, AdmitRoute>();

/** This daemon's admission, for the introduction's door. */
export const routeAdmissionOf = (services: Services): AdmitRoute => {
    const known = admissions.get(services);
    if (known !== undefined) {
        return known;
    }
    const admit = createRouteAdmission({
        identityKey: (waitMs) => services.platformIdentityKey.settled(waitMs),
        identityKeyPq: (waitMs) => services.platformHybridKey.settled(waitMs),
        refusesClassical: () => refusesClassical(services.platformHybridKey, true),
        self: sandboxIdFromToken(services.config.connectToken),
    });
    admissions.set(services, admit);
    return admit;
};
