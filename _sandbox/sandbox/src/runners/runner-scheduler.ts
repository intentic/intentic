import { cpuCapacity } from "../system/resources/cgroup.js";
import { WORKLOAD_COST_BYTES } from "../workload/resource-budget.js";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";

// How many agents a machine holds at once, which every placement starts from. Which machine a child or a heavy command
// goes to is decided by one rule over one reading (fleet-advice.ts), the same one a new session's suggestion reads.

// Two ceilings, whichever is lower: LLM-waiting agent turns (2 per usable core beyond the 2-core reserve, capped at 24 —
// heavy builds/tests are bounded separately by the heavy-command queue, and live CPU load/pressure still marks a
// saturated box busy/full) and memory over what one agent costs (workload/resource-budget.ts).
// Unlocks high-RAM / modest-CPU workers (e.g. 8 cores / 251 GiB = 12 slots instead of 6).
const MEMORY_PER_AGENT_MB = WORKLOAD_COST_BYTES.agentRuntime / 1024 ** 2;
const MAX_RUNNER_SLOTS = 24;
export const runnerSlots = (facts: RunnerFacts): number => {
    const effectiveCpus = Math.floor(cpuCapacity(facts.schedulableCpus ?? facts.cpus, facts.cpuQuotaCores));
    const cpuSlots = effectiveCpus <= 2 ? 1 : (effectiveCpus - 2) * 2;
    return Math.max(1, Math.min(MAX_RUNNER_SLOTS, cpuSlots, Math.floor(facts.memoryMb / MEMORY_PER_AGENT_MB)));
};
