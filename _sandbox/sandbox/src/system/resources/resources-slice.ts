import type { MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import { type LeaseSource, leaseSlot } from "../../workload/leases/agent-leases.js";
import { hostAwareReading, type HostSource } from "../../workload/readings/room-readings.js";
import { createResourceBudget, type ResourceBudget } from "../../workload/resource-budget.js";
import { createLiveMetrics, type LiveMetrics } from "./live-metrics.js";
import type { PerfTracker } from "./perf.js";

// What a person's "Free memory" reaches (hosts/reclaim/host-reclaim.ts HostReclaim): a reclaim now, and whether one could.
export interface HostReclaimDoor {
    readonly press: () => Promise<MemoryReclaimResult>;
    readonly available: () => boolean;
}

// Before boot hands the reclaim over there is nothing to give memory back to.
const NO_RECLAIM: HostReclaimDoor = { press: async () => ({ outcome: "refused", why: "no-host" }), available: () => false };

// This container's resources: operation timing, live metrics and the budget that judges room.
export interface ResourcesSlice {
    // Every expensive path measures itself here, so a slow report names the op instead of an unattributed stall.
    readonly perf: PerfTracker;
    // Cardinalities behind heap growth in the resource series; stays allocation-light, called every minute.
    readonly resourceOwners: () => Readonly<Record<string, unknown>>;
    // CPU and memory per conversation and for the sandbox, measured only when GET /system/metrics asks.
    readonly liveMetrics: LiveMetrics;
    // The one judge of room (workload/resource-budget.ts): the turn door, a child waiting for room, the
    // heavy-command queue's socket and the editor's gauge all read its snapshot. A service so a test can say what the box
    // has: the reading is of live cgroup files, and a suite on a genuinely full machine would refuse its own fixtures.
    readonly resources: ResourceBudget;
    // (2026-11-02) Where the memory of the machine running this sandbox comes from, handed over at boot once the device hub
    // exists (hosts/host-memory.ts): heavy work also waits for that machine.
    readonly answerToHost: (host: HostSource) => void;
    // (2026-11-25) Where the agent turns running here and their leases are handed over at boot, once the conversations
    // and the minute's process scan exist (agent-leases.ts, bootstrap/daemon-metrics.ts).
    readonly answerToLeases: (leases: LeaseSource) => void;
    // (2026-11-26) This sandbox's reclaim toward the computer it runs on (POST /system/memory/reclaim, the fleet advice's
    // `reclaim`), handed over at boot with the host source (`answerToReclaim`); until then a press has no host to give to.
    readonly hostReclaim: HostReclaimDoor;
    readonly answerToReclaim: (reclaim: HostReclaimDoor) => void;
}

export interface ResourcesDeps {
    readonly workspaceRoot: string;
    // Built first, since worktree ops and the Changes scan file into it before the rest of the daemon exists.
    readonly perf: PerfTracker;
    // The cardinalities the resource series reports from the rest of the daemon, read every minute; perf's own is added.
    readonly owners: ResourcesSlice["resourceOwners"];
}

// Builds the resources slice.
export const createResourcesSlice = ({ workspaceRoot, perf, owners }: ResourcesDeps): ResourcesSlice => {
    // Samples on a timer of its own while a run of readings is read (resource-budget.ts `follow`), so a death certificate
    // can look back at what the sandbox had.
    const reading = hostAwareReading();
    const leases = leaseSlot();
    const resources = createResourceBudget({ read: reading.read, leases: leases.read });
    let reclaim = NO_RECLAIM;
    return {
        perf,
        resourceOwners: () => {
            const operations = perf.ranked();
            return {
                ...owners(),
                perf: { operations: operations.length, spans: operations.reduce((total, operation) => total + operation.count, 0) },
            };
        },
        liveMetrics: createLiveMetrics({ workspaceRoot, budget: resources }),
        resources,
        answerToHost: reading.answerToHost,
        answerToLeases: leases.answerToLeases,
        hostReclaim: { press: () => reclaim.press(), available: () => reclaim.available() },
        answerToReclaim: (door) => {
            reclaim = door;
        },
    };
};
