import { identityContract } from "@intentic/sandbox-contract/contracts/identity.contract";
import { normalizeDomain } from "@intentic/sandbox-contract/s2s";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { acceptVouch, type AttestationDeps, askForVouch, vouchForContact } from "../attestations/attestations.js";
import { unlessRefused } from "../../http/refusal.js";
import type { S2s } from "../s2s-service.js";
import type { S2sIdentity } from "./s2s-identity.js";

// This sandbox's identity (contracts/identity.contract.ts, schemas/s2s.ts): its view, own domains and their checks,
// rotation, the recovery key, and the attestations it carries, with the three that reach a contact: adding the vouch a
// contact sent, asking one for a vouch, and vouching for one. Who may call each is the route's declaration; nothing here
// checks a tier again.

// The domain a path names, in the spelling it was claimed under.
const claimed = (domain: string): string => normalizeDomain(domain) ?? domain;

// Each seam read as a call is answered, never as the router is built: a composition may serve it with no s2s at all.
export const createIdentityRoutes = (services: { readonly s2s: S2s; readonly s2sIdentity: S2sIdentity }) => {
    const i = implement(identityContract).$context<OrpcContext>();
    const vouching = (): AttestationDeps => ({
        contacts: services.s2s.contacts,
        threads: services.s2s.threads,
        outbox: services.s2s.outbox,
        identity: () => services.s2sIdentity,
        now: Date.now,
    });
    return {
        view: i.view.handler(async () => services.s2sIdentity.me()),
        addDomain: i.addDomain.handler(async ({ input }) => unlessRefused(await services.s2sIdentity.claimDomain(input.domain))),
        removeDomain: i.removeDomain.handler(async ({ input }) => unlessRefused(await services.s2sIdentity.removeDomain(claimed(input.domain)))),
        checkDomain: i.checkDomain.handler(async ({ input }) => unlessRefused(await services.s2sIdentity.checkDomain(claimed(input.domain)))),
        rotate: i.rotate.handler(async () => services.s2sIdentity.rotate()),
        mintRecovery: i.mintRecovery.handler(async () => services.s2sIdentity.mintRecovery()),
        recover: i.recover.handler(async ({ input }) => unlessRefused(await services.s2sIdentity.recover(input.secret))),
        attestations: i.attestations.handler(async () => services.s2sIdentity.attestations()),
        acceptAttestation: i.acceptAttestation.handler(async ({ input }) => unlessRefused(await acceptVouch(vouching(), input))),
        removeAttestation: i.removeAttestation.handler(async ({ input }) => unlessRefused(await services.s2sIdentity.removeAttestation(input.id))),
        askAttestation: i.askAttestation.handler(async ({ input }) => unlessRefused(await askForVouch(vouching(), input))),
        issueAttestation: i.issueAttestation.handler(async ({ input }) => unlessRefused(await vouchForContact(vouching(), input))),
    };
};

// The public document every other daemon fetches, with no credential.
export const s2sIdentityRawRoutes = defineRawRoutes((services: Pick<Services, "s2sIdentity">) => ({
    "GET /s2s/identity": async (c) => c.json(await services.s2sIdentity.document()),
}));
