import { secondHostContract } from "@intentic/sandbox-contract/contracts/second-host.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { readSecond, removeSecond, writeSecond } from "../system/standby/second.js";
import { moveGateDeps } from "./sandbox-moves.routes.js";
import { nameSecond } from "./second-host.js";

/* `secondHost.name`, floored as a move is (sandbox-moves.routes.ts): it hands another computer what restores this sandbox. */

const REFUSAL = "only a sandbox maintainer can name the computer that takes this sandbox over";

export const createSecondHostRoutes = (services: Services) => {
    const i = implement(secondHostContract).$context<OrpcContext>();
    const { historyRoot } = services.config;
    const deps = {
        ...moveGateDeps(services),
        record: {
            read: () => readSecond(historyRoot),
            write: (record: Parameters<typeof writeSecond>[1]) => writeSecond(historyRoot, record),
            remove: () => removeSecond(historyRoot),
        },
        announce: () => services.announcer.nudge(),
    };
    return {
        name: i.name.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.to });
            return await nameSecond(deps, input);
        }),
    };
};
