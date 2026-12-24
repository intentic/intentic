import { oc } from "@orpc/contract";
import { z } from "zod";

/* A SANDBOX'S OWN DOMAIN (2026-12-24), as its owner sets it: one domain (`dev.acme.com`), whose names stand beside the
 * minted ones (sandbox-contract ids/own-domain.ts). The owner makes three DNS records; the platform looks for them,
 * orders one certificate for the domain and every name under it, and hands both to the edge (ingress `edgeDomains`) and
 * the domain to the sandbox (its announce's answer). The minted address keeps working throughout. */

// What the platform last found of one record. `proxied`: it answers with Cloudflare's proxy instead of the edge.
export const DOMAIN_RECORD_STATES = ["unchecked", "ok", "missing", "elsewhere", "proxied"] as const;
export const DomainRecordSchema = z.object({
    // `sandbox`: the domain itself. `apps`: every name under it. `proof`: where the certificate's challenge is answered,
    // which is also what proves the domain is the owner's.
    kind: z.enum(["sandbox", "apps", "proof"]),
    type: z.enum(["CNAME", "A"]),
    name: z.string(),
    value: z.string(),
    state: z.enum(DOMAIN_RECORD_STATES),
    // Where it points now, when that is not `value`.
    found: z.string().optional(),
});
export type DomainRecord = z.infer<typeof DomainRecordSchema>;

// `records`: at least one is not there yet. `certificate`: they are, and the certificate is being ordered. `sandbox`: it
// is issued, and the sandbox has not checked in since (a Reconnect asks it to). `live`: it answers at the domain.
export const DOMAIN_STATES = ["records", "certificate", "sandbox", "live"] as const;
export const SandboxDomainSchema = z.object({
    domain: z.string(),
    state: z.enum(DOMAIN_STATES),
    records: z.array(DomainRecordSchema),
    checkedAt: z.string().nullable(),
    // Why the last certificate order failed, in the CA's words; absent once one succeeds.
    orderError: z.string().optional(),
});
export type SandboxDomain = z.infer<typeof SandboxDomainSchema>;

export const SandboxDomainAnswerSchema = z.object({
    // Whether this platform and its edge serve own domains at all.
    offered: z.boolean(),
    // Whether the sandbox's daemon is new enough to answer at one, as its last check-in said.
    supported: z.boolean(),
    domain: SandboxDomainSchema.nullable(),
});
export type SandboxDomainAnswer = z.infer<typeof SandboxDomainAnswerSchema>;

const sandboxIdInput = z.object({ sandboxId: z.string() });

// Owner only: NOT_FOUND for anyone else's sandbox, as every owner route.
export const sandboxDomainContract = {
    get: oc.route({ method: "GET", path: "/sandbox/domain" }).input(sandboxIdInput).output(SandboxDomainAnswerSchema),
    // Replaces the one it has. BAD_REQUEST for what is no domain or is one of the platform's own, CONFLICT for a sandbox
    // whose address this platform did not hand out, NOT_FOUND where own domains are not offered.
    set: oc
        .route({ method: "POST", path: "/sandbox/domain" })
        .input(sandboxIdInput.extend({ domain: z.string().min(1).max(2048) }))
        .output(SandboxDomainAnswerSchema),
    // Looks at the records now, and orders the certificate when they are there.
    check: oc.route({ method: "POST", path: "/sandbox/domain/check" }).input(sandboxIdInput).output(SandboxDomainAnswerSchema),
    remove: oc.route({ method: "POST", path: "/sandbox/domain/remove" }).input(sandboxIdInput).output(SandboxDomainAnswerSchema),
};
