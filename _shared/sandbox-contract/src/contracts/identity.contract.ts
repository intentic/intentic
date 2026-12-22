import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import {
    S2sAttestationAcceptSchema,
    S2sAttestationAskSchema,
    S2sAttestationIssueSchema,
    S2sAttestationsSchema,
    S2sDomainInputSchema,
    S2sMeSchema,
    S2sMessageSendOutcomeSchema,
    S2sRecoverInputSchema,
    S2sRecoveryMintedSchema,
} from "../schemas/s2s.js";

// This sandbox's identity to other sandboxes: its own domains and their checks, rotation, the recovery key, which is the
// owner's alone, and what others vouched for. Every write answers the identity after it, but the recovery key, said once.
// The document another daemon fetches with no credential is a raw door (`GET /s2s/identity`).
const identityRead = procedure.meta({ floor: "maintainer", control: "never" });
const identityPress = procedure.meta({ panel: false, control: "never" });
const ownersPress = identityPress.meta({ floor: "owner" });
const DomainSchema = z.object({ domain: z.string() });

export const identityContract = {
    view: identityRead
        .route({
            method: "GET",
            path: "/s2s/me",
            summary: "Who this sandbox is to other sandboxes",
            description: "Its public document, every domain claimed for it with whether the claim holds, and whether a recovery key is set.",
        })
        .output(S2sMeSchema),
    addDomain: identityPress
        .route({
            method: "POST",
            path: "/s2s/me/domains",
            summary: "Claim a domain of your own for this sandbox",
            description: "Answers with the DNS record to publish. The domain joins the document once a check finds that record.",
        })
        .input(S2sDomainInputSchema)
        .output(S2sMeSchema),
    removeDomain: identityPress
        .route({
            method: "DELETE",
            path: "/s2s/me/domains/{domain}",
            summary: "Give a claimed domain up",
            description: "It leaves the document at once; the DNS record is yours to remove.",
        })
        .input(DomainSchema)
        .output(S2sMeSchema),
    checkDomain: procedure
        .route({
            method: "POST",
            path: "/s2s/me/domains/{domain}/check",
            summary: "Look for a domain's record now",
            description: "Reads the domain's DNS and says what it found, matching or not.",
        })
        .meta({ control: "never" })
        .input(DomainSchema)
        .output(S2sMeSchema),
    rotate: identityPress
        .route({
            method: "POST",
            path: "/s2s/me/rotate",
            summary: "Replace this sandbox's keys",
            description: "Contacts are told, signed by the old key. The earlier keys are kept to open what was already on its way.",
        })
        .output(S2sMeSchema),
    mintRecovery: ownersPress
        .route({
            method: "POST",
            path: "/s2s/me/recovery",
            summary: "Get a recovery key",
            description: "Shown once. It recovers this identity if the sandbox's volume is lost, and a new one replaces the last.",
        })
        .output(S2sRecoveryMintedSchema),
    recover: ownersPress
        .route({
            method: "POST",
            path: "/s2s/me/recover",
            summary: "Take an identity back with its recovery key",
            description: "Makes new keys the recovery key vouches for, so contacts of the lost sandbox accept this one as the same.",
        })
        .input(S2sRecoverInputSchema)
        .output(S2sMeSchema),
    // Attestations (2026-11-28): what other sandboxes vouched for and this one carries in its document, listed, added from
    // the contact's message and removed by the owner or a maintainer; asking a contact to vouch for this sandbox, and
    // vouching for one, both the sandbox speaking as itself. No agent token: an agent never signs or adds one.
    attestations: identityRead
        .route({
            method: "GET",
            path: "/s2s/me/attestations",
            summary: "What other sandboxes vouch for about this one",
            description: "Newest first, each with whether it still verifies and so is in the document.",
        })
        .output(S2sAttestationsSchema),
    acceptAttestation: identityPress
        .route({
            method: "POST",
            path: "/s2s/me/attestations",
            summary: "Add a vouch a contact sent",
            description: "Names the message that carried it. One per issuer: a newer one from the same sandbox replaces the older.",
        })
        .input(S2sAttestationAcceptSchema)
        .output(S2sAttestationsSchema),
    removeAttestation: identityPress
        .route({
            method: "DELETE",
            path: "/s2s/me/attestations/{id}",
            summary: "Stop carrying a vouch",
            description: "It leaves this sandbox's document. The sandbox that signed it is not told.",
        })
        .input(z.object({ id: z.string() }))
        .output(S2sAttestationsSchema),
    askAttestation: identityPress
        .route({
            method: "POST",
            path: "/s2s/me/attestations/ask",
            summary: "Ask a contact to vouch for this sandbox",
            description: "Sent as a message; the contact decides what it signs. Answers as sending a message does.",
        })
        .input(S2sAttestationAskSchema)
        .output(S2sMessageSendOutcomeSchema),
    issueAttestation: identityPress
        .route({
            method: "POST",
            path: "/s2s/attestations/issue",
            summary: "Vouch for a contact",
            description: "Signs the claims named with this sandbox's key, until the date given, and sends them to the contact as a message.",
        })
        .input(S2sAttestationIssueSchema)
        .output(S2sMessageSendOutcomeSchema),
};
