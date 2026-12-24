import { verifyAnyReachabilityGrant, verifyReachabilityGrant } from "@intentic/sandbox-contract/ingress-contract";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../../config.js";
import { grantKeysOf } from "../../token-signing/hybrid-keys.js";
import { INGRESS_TEST_PUBLIC_KEY, testIngressConfig } from "../../testing.js";
import { edgeTakesHybridGrants, edgeVerifiesHybridGrants, hybridGrantKeyFingerprint, noteEdgeHealth, startEdgeGrantWatch } from "./edge-grants.js";
import { grantFor } from "../reachability.js";

// The platform hands out ig2 only to an edge that says it verifies one with exactly this platform's key, and ig1 to
// every other, so a grant minted is always one the live edge accepts.

const config = (over: Partial<Config[`ingress`]> = {}): Config =>
    // SAFETY: edge-grants.ts and reachability.ts read only `ingress` and `secrets`.
    ({ ingress: { ...testIngressConfig, signingKeyPq: ``, ...over }, secrets: { key: `` } }) as Config;

const hybridEdge = (cfg: Config) => ({ grants: [`ig1`, `ig2`], grantKeyPq: hybridGrantKeyFingerprint(cfg) });

afterEach(() => {
    noteEdgeHealth(undefined, config());
});

describe(`whether the edge takes ig2`, () => {
    it(`is yes only for an edge listing ig2 under this platform's own key's fingerprint`, () => {
        const cfg = config();
        expect(hybridGrantKeyFingerprint(cfg)).toMatch(/^[0-9a-f]{64}$/u);
        expect(edgeTakesHybridGrants(hybridEdge(cfg), cfg)).toBe(true);
        // An older edge, an edge without the hybrid key, and one holding another key: all no.
        expect(edgeTakesHybridGrants({}, cfg)).toBe(false);
        expect(edgeTakesHybridGrants({ grants: [`ig1`] }, cfg)).toBe(false);
        expect(edgeTakesHybridGrants({ grants: [`ig1`, `ig2`], grantKeyPq: `0`.repeat(64) }, cfg)).toBe(false);
        expect(edgeTakesHybridGrants(undefined, cfg)).toBe(false);
        // A platform with no ingress key has no hybrid one either.
        expect(edgeTakesHybridGrants(hybridEdge(cfg), config({ signingKey: `` }))).toBe(false);
    });

    it(`decides the grant every later mint makes, and an edge that stops saying so turns it back`, () => {
        const cfg = config();
        const id = sandboxIdFromToken(`tok`);
        expect(grantFor(cfg, `tok`).startsWith(`ig1.`)).toBe(true);
        expect(noteEdgeHealth(hybridEdge(cfg), cfg)).toBe(true);
        expect(edgeVerifiesHybridGrants()).toBe(true);
        const hybrid = grantFor(cfg, `tok`);
        expect(hybrid.startsWith(`ig2.`)).toBe(true);
        expect(verifyAnyReachabilityGrant(grantKeysOf(cfg), hybrid)?.sandboxId).toBe(id);
        expect(verifyReachabilityGrant(INGRESS_TEST_PUBLIC_KEY, hybrid)).toBeUndefined();
        expect(noteEdgeHealth(hybridEdge(cfg), cfg)).toBe(false);
        expect(noteEdgeHealth({ grants: [`ig1`] }, cfg)).toBe(true);
        expect(verifyReachabilityGrant(INGRESS_TEST_PUBLIC_KEY, grantFor(cfg, `tok`))?.sandboxId).toBe(id);
    });

    it(`asks the edge's own /health, and keeps the last answer when the ask fails`, async () => {
        const cfg = config();
        const asked: string[] = [];
        const logger = { info: jest.fn(), warn: jest.fn() };
        const stop = startEdgeGrantWatch(cfg, logger, async (url) => {
            asked.push(url);
            return hybridEdge(cfg);
        });
        await Promise.resolve();
        await Promise.resolve();
        stop();
        expect(asked).toEqual([`https://ingress.sbx.test/health`]);
        expect(edgeVerifiesHybridGrants()).toBe(true);
        const failing = startEdgeGrantWatch(cfg, logger, () => Promise.reject(new Error(`down`)));
        await Promise.resolve();
        await Promise.resolve();
        failing();
        expect(edgeVerifiesHybridGrants()).toBe(true);
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it(`asks nothing on a platform with no edge`, () => {
        const ask = jest.fn();
        startEdgeGrantWatch(config({ url: `` }), { info: jest.fn(), warn: jest.fn() }, ask)();
        startEdgeGrantWatch(config({ signingKey: `` }), { info: jest.fn(), warn: jest.fn() }, ask)();
        expect(ask).not.toHaveBeenCalled();
    });
});
