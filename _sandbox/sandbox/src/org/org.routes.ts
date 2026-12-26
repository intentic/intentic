import { orgContract } from "@intentic/sandbox-contract/contracts/org.contract";
import { orgAdministers, type OrgPolicyState, orgSectionMode } from "@intentic/sandbox-contract/schemas/organisation";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { ensureOwner } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";

/* What a person does with the organisation that manages this sandbox, from the editor: read what it holds here, ask its
 * admins to open a section (the ask is kept on the platform, and the answer comes back with the policy), and, as the
 * owner, let those admins run it (org-ownership.ts). */

type OrgRoutesDeps = Pick<Services, "orgPolicy" | "orgJoined" | "orgAsk" | "auth">;
type Asker = OrpcContext["identity"];

// The state as one person may read it: whether they are an admin, whether the admins run this sandbox, and the asks they
// made themselves, or every one where they run it too. Who the admins are is the roster's to say (Access), never this.
const stateFor = async ({ orgPolicy, orgJoined }: Pick<OrgRoutesDeps, "orgPolicy" | "orgJoined">, caller: Asker): Promise<OrgPolicyState> => {
    const state = await orgPolicy.state();
    if (!state.bound) {
        return state;
    }
    const { admins, owner: _owner, asks, ...policy } = state.policy;
    const operates = caller !== undefined && tierAtLeast(caller.tier, "maintainer");
    const mine = asks?.filter((ask) => operates || ask.by.toLowerCase() === caller?.email.toLowerCase());
    return {
        ...state,
        policy: { ...policy, ...opt("asks", mine === undefined || mine.length === 0 ? undefined : mine) },
        // Only where the platform says who the admins are: an older one leaves both out.
        ...(admins === undefined ? {} : { admin: orgAdministers({ admins }, caller?.email), joined: await orgJoined.to(policy.orgId) }),
    };
};

export const createOrgRoutes = (services: OrgRoutesDeps) => {
    const i = implement(orgContract).$context<OrpcContext>();
    return {
        policy: i.policy.handler(({ context }) => stateFor(services, context.identity)),
        ask: i.ask.handler(async ({ input: { section, why }, context }) => {
            const { identity } = context;
            if (identity === undefined) {
                throw new ORPCError("UNAUTHORIZED", { message: "An organisation is asked by a signed-in person." });
            }
            const policy = await services.orgPolicy.current();
            if (policy === undefined || orgSectionMode(policy, section) === "open") {
                // Opened, or given up, since the page was drawn: the answer it is given is what it asked for.
                return stateFor(services, identity);
            }
            const failed = await services.orgAsk({ ask: { section, title: `Change ${section}`, by: identity.email.toLowerCase(), ...opt("why", why === "" ? undefined : why) } });
            if (failed !== undefined) {
                throw new ORPCError("SERVICE_UNAVAILABLE", { message: `${policy.orgName} could not be asked: ${failed.refused}` });
            }
            noteAudit({ target: section });
            await services.orgPolicy.refresh();
            return stateFor(services, identity);
        }),
        join: i.join.handler(async ({ input: { orgId }, context }) => {
            await ensureOwner(services, context.headers);
            // A sandbox added to the organisation a moment ago has not heard of it yet.
            if ((await services.orgPolicy.current())?.orgId !== orgId) {
                await services.orgPolicy.refresh();
            }
            const policy = await services.orgPolicy.current();
            if (policy?.orgId !== orgId) {
                throw new ORPCError("CONFLICT", { message: "This sandbox does not belong to that organisation." });
            }
            const { identity } = context;
            // From here on the owner is whoever the organisation names, which would close the sandbox to an owner it does
            // not know by this address.
            if (identity !== undefined && !orgAdministers(policy, identity.email)) {
                throw new ORPCError("CONFLICT", { message: `${identity.email} is not an admin of ${policy.orgName}: ask to be made one first, then let its admins in.` });
            }
            await services.orgJoined.join(orgId, identity?.email.toLowerCase());
            noteAudit({ target: policy.orgName });
            // Said to the platform at once, whose console waits for it.
            await services.orgPolicy.refresh();
            return stateFor(services, identity);
        }),
    };
};
