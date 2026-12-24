import { sandboxSubdomain } from "@intentic/sandbox-contract/ids/hostnames";
import { verifyReachabilityGrant } from "@intentic/sandbox-contract/ingress-contract";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Config } from "../config.js";
import { INGRESS_TEST_PUBLIC_KEY, testIngressConfig } from "../testing.js";
import { ensureReachability } from "./reachability.js";

// With an empty secrets.key the encrypted `token` column is the plaintext connect token (crypto.ts passes it through).
const config = { ingress: testIngressConfig, secrets: { key: `` } } as Config;

describe(`ensureReachability`, () => {
    // The hostname is load-bearing in DNS, the daemon's announce and shared links: it must never change.
    it(`signs a grant the ingress's public key verifies, naming this sandbox's own id and hostname`, () => {
        const id = sandboxIdFromToken(`tok`)!;
        const { grant, hostname, ingressUrl } = ensureReachability(config, { id: `s1`, token: `tok` });
        expect(verifyReachabilityGrant(INGRESS_TEST_PUBLIC_KEY, grant)?.sandboxId).toBe(id);
        expect(hostname).toBe(`${sandboxSubdomain(id)}.sbx.test`);
        expect(ingressUrl).toBe(`https://ingress.sbx.test`);
    });

    // A grant naming the empty string would verify perfectly, yet route nowhere.
    it(`refuses to sign for a row with no connect token`, () => {
        expect(() => ensureReachability(config, { id: `s1`, token: `` })).toThrow(/12-hex sandbox id/);
    });
});
