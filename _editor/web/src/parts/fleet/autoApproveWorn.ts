import type { AutoApproveMark } from "@intentic/sandbox-contract/schemas/auto-approve";
import { computerAgents } from "../../client/sandbox/useDaemonRoutes";

/** The auto-approve mark as a card wears it: none on this computer, where every conversation starts out running without asking. */
export const autoApproveWorn = (mark: AutoApproveMark): AutoApproveMark => (computerAgents.value ? undefined : mark);
