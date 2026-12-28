import { sandboxMovesContract } from "@intentic/sandbox-contract/contracts/sandbox-moves.contract";
import { sandboxSlugOf } from "@intentic/sandbox-run";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { heldHostDevices, manageDeviceSandbox } from "../hosts/device-reports.js";
import { planEditorMove, startEditorMove } from "./editor-move.js";
import { evacuate, planEvacuation } from "./evacuate.js";
import { type MoveGateDeps, moveLedger } from "./move-gate.js";
import { relayThroughTunnels } from "./move-relay.js";

/* `sandboxMoves.plan` and `sandboxMoves.start`, and emptying a computer with `evacuatePlan` / `evacuate` (evacuate.ts): the editor's move between two of the owner's computers (editor-move.ts).
Floored as `system.manageDeviceSandbox` is, the door they would otherwise drive the two computers through: a sandbox
maintainer, or an agent once one said yes to that very press on its card (manage/manage-gate.ts), as for `sandboxes move`. */

const REFUSAL = "only a sandbox maintainer can move sandboxes between connected devices";

/** What the move gate stands on, from this daemon: the readings already held, the card switches, its own slug, the
 * tunnels a relayed move is pumped through, and the one ledger both paths share. */
export const moveGateDeps = (services: Services): MoveGateDeps => ({
    devices: () => heldHostDevices(services),
    manages: async (card: string) =>
        (await services.capabilities.list()).some((capability) => capability.kind === "device" && capability.id === card && capability.config.sandboxes === "on"),
    runFlow: (id, flow) => manageDeviceSandbox(services, id, flow),
    selfSlug: () => sandboxSlugOf(services.config.sandbox.name),
    relay: relayThroughTunnels(services.deviceTunnels),
    ledger: moveLedger,
});

export const createSandboxMovesRoutes = (services: Services) => {
    const i = implement(sandboxMovesContract).$context<OrpcContext>();
    const gate = moveGateDeps(services);
    return {
        plan: i.plan.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return await planEditorMove(gate, input);
        }),
        start: i.start.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.slug, details: { to: input.to } });
            yield* startEditorMove(gate, input);
        }),
        evacuatePlan: i.evacuatePlan.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, REFUSAL);
            return await planEvacuation(gate, input);
        }),
        evacuate: i.evacuate.handler(async function* ({ input, context }) {
            await requireMaintainer(services, context.headers, REFUSAL);
            noteAudit({ target: input.from, details: { to: input.to, slugs: input.slugs ?? "all" } });
            yield* evacuate(gate, input);
        }),
    };
};
