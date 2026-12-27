import { orgSectionMode, orgAdministers, type OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { ensureMaintainer } from "../auth/owner-gates.js";

// WHO MAY TAKE EVERYTHING OUT OF THIS SANDBOX: the one gate for a bundle of it (bundle.routes.ts) and for a copy to another
// sandbox (copies/), so neither is the softer way round the other.

/** Full access: what leaves is every file, conversation and, when asked for, credential here. */
export const ensureTakingOut = ensureMaintainer;

/**
 * Why an organisation's sandbox does not hand itself to another sandbox, or undefined when it may. Outside the
 * organisation only its admins do; inside it whoever may take things out, except what a hidden Secrets section keeps from
 * them. `toOrg` is the receiving sandbox's own word: no service answers which organisation another sandbox belongs to,
 * so a person with full access here who wrote that word by hand is not stopped by this, as they are not by a bundle.
 */
export const orgTakingOutRefusal = (
    policy: OrgPolicy | undefined,
    to: { readonly toOrg: string | undefined; readonly credentials: boolean },
    email: string | undefined,
): string | undefined => {
    if (policy === undefined || orgAdministers(policy, email)) {
        return undefined;
    }
    if (to.toOrg !== policy.orgId) {
        return `This sandbox belongs to ${policy.orgName}. Only its admins can copy from it to a sandbox outside it.`;
    }
    return to.credentials && orgSectionMode(policy, "secrets") === "hidden"
        ? `${policy.orgName} keeps the secrets of this sandbox. Copy without sign-ins and keys, or ask an admin.`
        : undefined;
};
