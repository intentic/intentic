import { knownRebuildWaiter } from "../environment/rebuild-waiter.js";
import type { Services } from "../composition.js";
import { hostRunningSelf } from "../hosts/self-host.js";

/* THE REBUILD A YES THE GUARDRAILS GAVE STARTS (docs/architecture/guardrails.md).

   Approving a tool only writes the overlay: it reaches the running container with a rebuild, which restarts this
   sandbox. After a person's Approve that rebuild is their Rebuild press. After the owner's guardrails approved an
   environment proposal without a card (`capabilities.proposals`), the restart is theirs to answer too
   (`sandbox.restart`): allowed, the rebuild is asked of the device running this sandbox through the same
   rebuild-when-idle wait the Environment card's button uses (environment/rebuild-waiter.ts), so it starts only once no
   agent is mid-turn (the asking turn included), the turns it cuts resume after it, and the card shows the wait and can
   call it off. Asked, or with no connected device known to run this sandbox, the rebuild waits for the owner's press,
   as before. */

const IDLE_REBUILD =
    "The rebuild that puts it in this container starts by itself once no agent is mid-turn, this turn included: it restarts the sandbox, and the turns it cuts resume after it. Finish what does not need it and end your turn; this conversation is continued once the rebuilt container has it.";

/**
 * Starts the rebuild of `hash` after the guardrails' yes, where their `sandbox.restart` answer allows it: what the agent
 * is told then, or undefined when the rebuild waits for the owner's press.
 */
export const rebuildUnasked = async (services: Services, hash: string | undefined): Promise<string | undefined> => {
    if (hash === undefined || services.guardrails.rule("sandbox.restart").rule !== "allow") {
        return undefined;
    }
    const waiter = knownRebuildWaiter(services);
    const host = waiter === undefined ? undefined : await hostRunningSelf(services);
    if (waiter === undefined || host === undefined || (await waiter.ask({ host, hash })) === "unnamed") {
        return undefined;
    }
    services.logger.info({ host, hash }, "environment: the guardrails approved a tool; the rebuild waits for the agents to be idle");
    return IDLE_REBUILD;
};
