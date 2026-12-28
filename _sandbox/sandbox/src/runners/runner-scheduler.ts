import { cpuCapacity } from "../system/resources/cgroup.js";
import { WORKLOAD_COST_BYTES } from "../workload/resource-budget.js";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";

// How many agents a machine holds at once, which every placement starts from. Which machine a child or a heavy command
// goes to is decided by one rule over one reading (fleet-advice.ts), the same one a new session's suggestion reads.

// Two ceilings, whichever is lower: cores minus 2 (capped at 16, the local fan-out rule) and memory over what one agent
// costs, the same figure an admission here holds (workload/resource-budget.ts).
const MEMORY_PER_AGENT_MB = WORKLOAD_COST_BYTES.agentRuntime / 1024 ** 2;
export const runnerSlots = (facts: RunnerFacts): number =>
    Math.max(
        1,
        Math.min(
            16,
            Math.floor(cpuCapacity(facts.schedulableCpus ?? facts.cpus, facts.cpuQuotaCores)) - 2,
            Math.floor(facts.memoryMb / MEMORY_PER_AGENT_MB),
        ),
    );
