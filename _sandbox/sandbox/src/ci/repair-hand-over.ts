import type { CiRepairHandOver } from "@intentic/sandbox-contract/schemas/ci";
import type { Services } from "../composition.js";
import { recordExtensionConversation } from "../extensions/runtime/extension-conversations.js";

/* MAIN'S REPAIR, HANDED OVER (2026-11-26). Main's one fix agent left the daemon for the pipelines extension; what it kept
   here, in the CI store (ci-store.ts: every failing main line's streak, with its fix agent and the turns it was given,
   the passes, the fleet re-runs, the owner steps), is handed once to the extension that takes it over, which keeps it in
   its own documents from then on, and is dropped from the file in the same write. The fix agents named there become that
   extension's conversations, so it hears their runs end as it hears the ones it starts; an owner who had switched
   repairs off in the sandbox's own setting is no longer carried over: that setting is gone, and the extension's own
   `autoRepair` setting (on by default) is the one switch (until 2026-12-21, when its Main CI repair job being on a rung
   became it). A second call answers nothing, whoever asks. */

// Every conversation the handed-over state names: each streak's fix agents, and each agent that ended on an owner step.
const conversationsOf = (handed: CiRepairHandOver): readonly string[] => [
    ...new Set([
        ...Object.values(handed.failures).flatMap((failure) => failure.decisions.flatMap((decision) => (decision.conversationId === undefined ? [] : [decision.conversationId]))),
        ...Object.keys(handed.ownerSteps),
    ]),
];

/** Hands main's repair state to the extension `identity` (publisher.name): the first call answers it, every later one
 *  answers it empty. */
export const handOverRepair = async (services: Pick<Services, "ciStore" | "config">, identity: string, now: number = Date.now()): Promise<CiRepairHandOver> => {
    const handed = await services.ciStore.handOverRepair(identity, now);
    if (handed === undefined) {
        return { failures: {}, passes: {}, fleetReruns: {}, ownerSteps: {} };
    }
    for (const conversationId of conversationsOf(handed)) {
        await recordExtensionConversation(services.config.historyRoot, conversationId, identity, now);
    }
    return handed;
};
