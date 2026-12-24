import { createHash } from "node:crypto";
import { hsigPublicToBytes } from "@intentic/sandbox-contract/crypto";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../../config.js";
import { ingressSigningKeyPqOf } from "../../token-signing/hybrid-keys.js";

/* WHETHER THE EDGE TAKES `ig2` (2026-12-01, sandbox-contract policy/platform-tokens/hybrid-token.ts). A reachability grant is checked
 * by the edge on every tunnel connect, so the platform mints the hsig/1 version only once the edge says on its `/health`
 * that it verifies one (`grants` lists `ig2`) with exactly this platform's hybrid ingress key (`grantKeyPq`, the SHA-256
 * of its 2624 bytes in hex). An edge given a mistyped INGRESS_PUBLIC_KEY_PQ would otherwise refuse every new grant; this
 * way it is only never handed one. The edge keeps taking `ig1` for good, so a grant minted before, or while the edge
 * said nothing, works as it did. Asked at boot and every ten minutes after; a failed ask keeps the last answer. */

const ASK_EVERY_MS = 10 * 60_000;
const ASK_TIMEOUT_MS = 5_000;

// The two fields read; an edge from before them answers neither, which reads as no.
const EdgeHealthSchema = z.object({ grants: z.array(z.string()).optional(), grantKeyPq: z.string().optional() });
export type EdgeHealth = z.infer<typeof EdgeHealthSchema>;

// The fingerprint an edge holding this platform's hybrid ingress key reports; undefined without an ingress key.
export const hybridGrantKeyFingerprint = (config: Config): string | undefined => {
    const keys = ingressSigningKeyPqOf(config);
    return keys === undefined ? undefined : createHash(`sha256`).update(hsigPublicToBytes(keys.public)).digest(`hex`);
};

// Whether an edge's `/health` answer says it verifies `ig2` with this platform's key; no answer is no.
export const edgeTakesHybridGrants = (health: EdgeHealth | undefined, config: Config): boolean => {
    const own = hybridGrantKeyFingerprint(config);
    return own !== undefined && health !== undefined && (health.grants ?? []).includes(`ig2`) && health.grantKeyPq === own;
};

// The last answer, read by every grant minted (reachability.ts grantFor); no until the edge has said otherwise.
// allow(module-state): one edge per platform process, asked on a timer; a grant is minted synchronously from it.
let takesHybrid = false;

export const edgeVerifiesHybridGrants = (): boolean => takesHybrid;

// Records what an edge's `/health` answered, and whether that changed anything.
export const noteEdgeHealth = (health: EdgeHealth | undefined, config: Config): boolean => {
    const takes = edgeTakesHybridGrants(health, config);
    const changed = takes !== takesHybrid;
    takesHybrid = takes;
    return changed;
};

// An edge's `/health`, parsed; undefined for an answer that is not one.
export type HealthFetch = (url: string, signal: AbortSignal) => Promise<EdgeHealth | undefined>;

const fetchHealth: HealthFetch = async (url, signal) => {
    const response = await fetch(url, { signal, headers: { accept: `application/json` } });
    if (!response.ok) {
        return undefined;
    }
    const parsed = EdgeHealthSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : undefined;
};

// Asks the edge now and every ten minutes; returns the stop. Off on a platform with no edge (ingress.url or the key empty).
export const startEdgeGrantWatch = (config: Config, logger: Pick<Logger, "info" | "warn">, ask: HealthFetch = fetchHealth): (() => void) => {
    if (config.ingress.url === `` || config.ingress.signingKey === ``) {
        return () => undefined;
    }
    const url = new URL(`/health`, config.ingress.url).toString();
    const once = async (): Promise<void> => {
        try {
            const health = await ask(url, AbortSignal.timeout(ASK_TIMEOUT_MS));
            if (noteEdgeHealth(health, config)) {
                const said = takesHybrid ? `the edge verifies ig2 with this platform's key: new grants are hybrid` : `the edge does not verify ig2 with this platform's key: new grants are ig1`;
                logger.info({ edge: url, ig2: takesHybrid }, said);
            }
        } catch (error) {
            logger.warn({ edge: url, err: error }, `the edge's health could not be read; grants keep the version they had`);
        }
    };
    void once();
    const timer = setInterval(() => void once(), ASK_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
};
