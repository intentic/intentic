import { manageContract } from "@intentic/sandbox-contract/contracts/manage.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { turnClaimOf } from "../seams/workload-stamp.js";
import { pressRule, presses } from "./manage-gate.js";

// The `manage` command's list: every action of the editor's an agent may ask for, and what each answers the turn asking.
export const createManageRoutes = (services: Pick<Services, "guardrails">) => {
    const i = implement(manageContract).$context<OrpcContext>();
    return {
        actions: i.actions.handler(async ({ context }) => {
            const claim = turnClaimOf((name) => context.headers.get(name) ?? undefined);
            const conversationId = claim.kind === "proven" ? claim.conversationId : undefined;
            return {
                actions: await Promise.all(
                    [...presses().values()].map(async (route) => ({
                        name: route.name,
                        summary: route.summary,
                        description: route.description,
                        press: route.press,
                        rule: await pressRule(services, route, conversationId),
                        method: route.method,
                        path: route.path,
                        inputs: [...route.inputs],
                    })),
                ),
            };
        }),
    };
};
