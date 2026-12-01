import { hybridPublicKeyOf, hybridPublicKeyText, hybridSigningKeyOf, newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { type Config, configSchema } from "../config.js";
import { grantKeysOf, hybridKeysRefusal, identityKeyPqOf, identitySigningKeyPqOf, ingressKeyPqOf, ingressSigningKeyPqOf } from "./hybrid-keys.js";
import { testIngressConfig } from "../testing.js";

// The platform's hybrid keys: configured or derived, the identity one from BETTER_AUTH_SECRET and the ingress one from
// INGRESS_SIGNING_KEY, never from each other, and a mistyped one refused rather than used.

const configWith = (over: { secret?: string; identityPq?: string; ingress?: Partial<Config[`ingress`]> } = {}): Config =>
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: over.secret ?? `s` },
        secrets: { key: `` },
        webOrigin: `https://app.test`,
        identity: { signingKeyPq: over.identityPq ?? `` },
        ingress: { ...testIngressConfig, ...over.ingress },
    });

describe(`the hybrid keys`, () => {
    it(`derive from their classical twins' secrets when unset, the same each time and apart from each other`, () => {
        const config = configWith();
        expect(identityKeyPqOf(config)).toBe(identityKeyPqOf(configWith()));
        expect(identityKeyPqOf(configWith({ secret: `other` }))).not.toBe(identityKeyPqOf(config));
        expect(ingressKeyPqOf(config)).not.toBe(identityKeyPqOf(config));
        expect(hybridPublicKeyOf(identityKeyPqOf(config))).toMatchObject({ ed25519: expect.any(Uint8Array) });
        expect(Buffer.from(identityKeyPqOf(config), `base64url`)).toHaveLength(2624);
    });

    it(`take the configured seed over the derived one`, () => {
        const seed = newHybridSigningKey();
        const config = configWith({ identityPq: seed, ingress: { signingKeyPq: seed } });
        expect(identityKeyPqOf(config)).toBe(hybridPublicKeyText(hybridSigningKeyOf(seed).public));
        expect(ingressKeyPqOf(config)).toBe(identityKeyPqOf(config));
        expect(identitySigningKeyPqOf(config)).toBe(identitySigningKeyPqOf(config));
    });

    it(`leave a platform with no ingress key without a hybrid one, and verify grants classically only`, () => {
        const config = configWith({ ingress: { signingKey: `` } });
        expect([ingressSigningKeyPqOf(config), ingressKeyPqOf(config)]).toEqual([undefined, undefined]);
        expect(grantKeysOf(configWith()).publicKeyPq).toEqual(ingressSigningKeyPqOf(configWith())?.public);
    });

    it(`refuse a seed that is not 64 bytes, and say nothing of keys that are fine`, () => {
        expect(hybridKeysRefusal(configWith())).toBeUndefined();
        expect(hybridKeysRefusal(configWith({ identityPq: `AAAA` }))).toBe(
            `IDENTITY_SIGNING_KEY_PQ or INGRESS_SIGNING_KEY_PQ is not usable: a hybrid signing key is a 64-byte hsig/1 seed in base64url, not 3 bytes`,
        );
        expect(hybridKeysRefusal(configWith({ ingress: { signingKeyPq: `x` } }))).toMatch(/not 0 bytes$/u);
    });
});
