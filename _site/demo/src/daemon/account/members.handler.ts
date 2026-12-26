import { refuse } from "@intentic/contract-serve";
import { accessRefusal, memberAccess, tierOf } from "@intentic/sandbox-contract/schemas/members";
import { accessRequests, askAccess, grantAccess, grantProfile, grants, revokeAccess, settleAccess } from "../../fixture/access";
import { demoSelf } from "../../floors";
import { DEMO_USER } from "../../platform";
import type { Doors } from "../doors";
import { orgAdminRows } from "./org.handler";

// The roster as the editor reads it: the people granted, and the admins of the organisation it belongs to.
const members = () => [...grants(), ...orgAdminRows()];

// The enforced roster, mutable: the Access tab pushes its grant here first, and a guest's chips come back from it.
export const membersDoors = {
    list: () => ({ owner: `ada@acme.dev`, members: members() }),
    // The refusals the real daemon makes on the spot (auth/members/members.routes.ts), through the contract's own rules: an
    // access no grant could make, a role that is not the tier the access makes, and a maintainer carrying a fence. A
    // maintainer may carry a list of credentials or AI accounts, as anyone may: managing and spending are separate answers.
    grant: (grant) => {
        // Granting the person anything answers what they asked, as the daemon's grant does.
        settleAccess(grant.email);
        if (grant.profile !== undefined) {
            grantProfile(grant.email, grant.profile, grant.emailSignIn, grant.manages);
            return { members: members() };
        }
        const access = memberAccess(grant);
        const refused = accessRefusal(access);
        if (refused !== undefined) {
            return refuse(refused, 400);
        }
        if (tierOf(access) !== grant.tier) {
            return refuse(`the tier does not match the access granted, which makes a ${tierOf(access)}`, 400);
        }
        if (grant.tier === `maintainer` && grant.areas !== undefined) {
            return refuse(`a maintainer holds the owner's operating authority and cannot be fenced to part of the workspace`, 400);
        }
        grantAccess(grant.email, grant.tier, grant.areas, grant.credentials, {
            agents: grant.agents,
            edit: grant.edit,
            emailSignIn: grant.emailSignIn,
            aiAccounts: grant.aiAccounts,
            manages: grant.manages,
            assistants: grant.assistants,
        });
        return { members: members() };
    },
    revoke: ({ email }) => {
        revokeAccess(email);
        settleAccess(email);
        return { members: members() };
    },
    // The page's own row is the platform's to drop, which the editor asks it next.
    leave: () => ({ ok: true }),
    // The demo's reader, as the tier it is read as (`?as=`, floors.ts): the owner manages everything.
    self: () => demoSelf(),
    // The demo's reader asking the owner for more, as the tier it is read as; the owner holds every access already.
    ask: (asked) => {
        if (demoSelf().tier === `owner`) {
            return refuse(`the owner already holds every access here`, 400);
        }
        askAccess(DEMO_USER.email, asked);
        return demoSelf();
    },
    requests: () => ({ requests: accessRequests() }),
    dismissRequest: ({ email }) => {
        settleAccess(email);
        return { requests: accessRequests() };
    },
} satisfies Doors<`members`>;
