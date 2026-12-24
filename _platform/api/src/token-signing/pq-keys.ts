import { newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { loadConfig } from "../config.js";
import { identityKeyPqOf, ingressKeyPqOf } from "./hybrid-keys.js";
import { hybridGrantKeyFingerprint } from "../sandbox/edge/edge-grants.js";

/* `pnpm --filter @intentic/api pq-keys`, the operator's read of the platform's hybrid public keys as this config makes
 * them (hybrid-keys.ts): INGRESS_PUBLIC_KEY_PQ is the line the edge needs, and the fingerprint is what the edge's
 * `/health` reports as `grantKeyPq` once it holds that key. `--new` prints a fresh seed for IDENTITY_SIGNING_KEY_PQ or
 * INGRESS_SIGNING_KEY_PQ instead, reading no config. */

if (process.argv.includes(`--new`)) {
    process.stdout.write(`${newHybridSigningKey()}\n`);
} else {
    const config = loadConfig();
    const ingress = ingressKeyPqOf(config);
    process.stdout.write(`PLATFORM_IDENTITY_KEY_PQ=${identityKeyPqOf(config)}\n`);
    process.stdout.write(
        ingress === undefined
            ? `# no INGRESS_SIGNING_KEY: this platform signs no grants, so the edge needs no hybrid key\n`
            : `INGRESS_PUBLIC_KEY_PQ=${ingress}\n# its fingerprint, the edge's /health grantKeyPq: ${hybridGrantKeyFingerprint(config) ?? ``}\n`,
    );
}
