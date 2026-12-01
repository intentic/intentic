import { verifyIdentityAssertion, verifyIdentityAssertionPq } from "@intentic/sandbox-contract/identity-assertion";
import { publicKeyPemOf, verifyOwnerTicket, verifyOwnerTicketPq } from "@intentic/sandbox-contract/owner-ticket";
import { verifySandboxPass, verifySandboxPassPq } from "@intentic/sandbox-contract/sandbox-pass";
import { configSchema } from "../config.js";
import { identitySigningKeyPqOf, ingressSigningKeyPqOf } from "./hybrid-keys.js";
import { mintAssertionFor, mintPassFor, mintTicketFor } from "./platform-tokens.js";
import { identityKeyOf } from "../sign-in.js";
import { testIngressConfig } from "../testing.js";

// Each daemon is handed the version of a token it said it verifies, and version 1 when it said nothing: what keeps an
// older daemon working beside a newer one, and a newer one off the classical forms.

const config = configSchema.parse({ database: { url: `postgres://x` }, betterAuth: { secret: `s` }, secrets: { key: `` }, webOrigin: `https://app.test`, ingress: testIngressConfig });
const NOW = 1_800_000_000_000;
const SANDBOX = `0123456789ab`;

describe(`which version each daemon is handed`, () => {
    it(`mints pa2 to a daemon that verifies it, with the identity key's hybrid twin, and pa1 otherwise`, () => {
        const claim = { sandboxId: SANDBOX, email: `ada@x.test`, method: `email` as const, issuedAtMs: NOW };
        const hybrid = mintAssertionFor(config, [`pa2`], claim);
        expect(verifyIdentityAssertionPq(identitySigningKeyPqOf(config).public, hybrid, NOW)).toMatchObject({ sandboxId: SANDBOX });
        const classical = mintAssertionFor(config, [`sp2`, `ot2`], claim);
        expect(verifyIdentityAssertion(identityKeyOf(config), classical, NOW)).toMatchObject({ sandboxId: SANDBOX });
        expect(verifyIdentityAssertion(identityKeyOf(config), mintAssertionFor(config, [], claim), NOW)).toMatchObject({ email: `ada@x.test` });
    });

    it(`mints sp2 to a receiver that verifies it, and sp1 otherwise`, () => {
        const claim = { from: SANDBOX, fromName: `ops`, to: `ba9876543210`, project: `github.com/acme/app`, issuedAtMs: NOW };
        expect(verifySandboxPassPq(identitySigningKeyPqOf(config).public, mintPassFor(config, [`sp2`], claim), NOW)).toMatchObject({ to: `ba9876543210` });
        expect(verifySandboxPass(identityKeyOf(config), mintPassFor(config, [`pa2`], claim), NOW)).toMatchObject({ to: `ba9876543210` });
    });

    it(`mints ot2 with the ingress key's hybrid twin to a hosted daemon that verifies it, and ot1 otherwise`, () => {
        const claim = { sandboxId: SANDBOX, email: `ada@x.test`, issuedAtMs: NOW };
        const hybrid = mintTicketFor(config, [`ot2`], claim);
        expect(verifyOwnerTicketPq(ingressSigningKeyPqOf(config)?.public ?? identitySigningKeyPqOf(config).public, hybrid, NOW)).toMatchObject({ sandboxId: SANDBOX });
        expect(verifyOwnerTicket(publicKeyPemOf(config.ingress.signingKey), mintTicketFor(config, [`pa2`, `sp2`], claim), NOW)).toMatchObject({ sandboxId: SANDBOX });
    });
});
