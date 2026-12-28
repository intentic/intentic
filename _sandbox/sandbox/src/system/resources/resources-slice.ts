import type { MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import { type LeaseSource, leaseSlot } from "../../workload/leases/agent-leases.js";
import type { LedgerDoor } from "../../workload/readings/room-ledger.js";
import { hostAwareReading, type HostSource } from "../../workload/readings/room-readings.js";
import { type AdmitRequest, createResourceBudget, type ResourceBudget } from "../../workload/resource-budget.js";
import { createLiveMetrics, type LiveMetrics } from "./live-metrics.js";
import type { PerfTracker } from "./perf.js";

// What a person's "Free memory" reaches (hosts/reclaim/host-reclaim.ts HostReclaim): a reclaim now, and whether to offer it.
interface HostReclaimDoor {
    readonly press: () => Promise<MemoryReclaimResult>;
    readonly offered: () => Promise<boolean>;
}

// Before boot hands the reclaim over there is nothing to give memory back to.
const NO_RECLAIM: HostReclaimDoor = { press: async () => ({ outcome: "refused", why: "no-host" }), offered: async () => false };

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
    // The same judge for the room socket alone, which files each of its admissions itself, with the command's label and
    // price and the turn it held (workload/room-socket.ts): asked through `resources` they would be filed twice.
    readonly socketResources: ResourceBudget;
    // (2026-11-02) Where the memory of the machine running this sandbox comes from, handed over at boot once the device hub
    // exists (hosts/host-memory.ts): heavy work also waits for that machine.
    readonly answerToHost: (host: HostSource) => void;
    // (2026-12-26) Where the ledger of what the sandboxes on this memory pool hold is kept (workload/readings/room-ledger.ts):
    // the computer's daemon this sandbox runs on, handed over at boot with the host source (hosts/host-memory.ts).
    readonly answerToPool: (door: LedgerDoor) => void;
    // (2026-11-25) Where the agent turns running here and their leases are handed over at boot, once the conversations
    // and the minute's process scan exist (agent-leases.ts, bootstrap/daemon-metrics.ts).
    readonly answerToLeases: (leases: LeaseSource) => void;
    // (2026-11-26) This sandbox's reclaim toward the computer it runs on (POST /system/memory/reclaim, the fleet advice's
    // `reclaim`), handed over at boot with the host source (`answerToReclaim`); until then a press has no host to give to.
    readonly hostReclaim: HostReclaimDoor;
    readonly answerToReclaim: (reclaim: HostReclaimDoor) => void;
}

interface ResourcesDeps {
    readonly workspaceRoot: string;
    // Built first, since worktree ops and the Changes scan file into it before the rest of the daemon exists.
    readonly perf: PerfTracker;
    // The cardinalities the resource series reports from the rest of the daemon, read every minute; perf's own is added.
    readonly owners: ResourcesSlice["resourceOwners"];
}

/* EVERY ADMISSION IS IN THE PROFILE, NOT ONLY A HEAVY COMMAND'S (2026-12-21). `room.admit` was filed by the room socket
   alone, so the same gate holding an agent turn nobody is waiting on (turn-facts.ts), a child waiting for room
   (child-room.ts) or an extension's command (extension-exec.ts) left no span: on 2026-12-21 two automation turns were
   held 71 s and 81 s before they started, and the only trace was "turn preflight slow" naming the `plan` stage, with no
   reason. Filed here, around the judge every one of them asks, with the class, the conversation and what it waited for. */
export const filedAdmissions = (budget: ResourceBudget, perf: Pick<PerfTracker, "record">): ResourceBudget => ({
    ...budget,
    admit: async (request: AdmitRequest) => {
        let waitedFor: string | undefined = undefined;
        const wait = request.wait;
        const admission = await budget.admit(
            wait === undefined
                ? request
                : {
                      ...request,
                      wait: {
                          ...wait,
                          onShort: (diagnosis, judged) => {
                              waitedFor = diagnosis;
                              wait.onShort?.(diagnosis, judged);
                          },
                      },
                  },
        );
        perf.record("room.admit", admission.waitedMs, {
            class: request.workload,
            size: request.size,
            verdict: admission.verdict,
            waitedFor: waitedFor ?? (admission.verdict === "run" ? undefined : admission.message),
            conversation: request.owner,
        });
        return admission;
    },
});

// Builds the resources slice.
export const createResourcesSlice = ({ workspaceRoot, perf, owners }: ResourcesDeps): ResourcesSlice => {
    // Samples on a timer of its own while a run of readings is read (resource-budget.ts `follow`), so a death certificate
    // can look back at what the sandbox had.
    const reading = hostAwareReading();
    const leases = leaseSlot();
    // Until boot hands the door over there is no ledger to tell, and the gate judges as before it.
    let poolDoor: LedgerDoor = async () => undefined;
    const resources = createResourceBudget({ read: reading.read, leases: leases.read, pool: { door: () => poolDoor() } });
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
        resources: filedAdmissions(resources, perf),
        socketResources: resources,
        answerToHost: reading.answerToHost,
        answerToPool: (door) => {
            poolDoor = door;
        },
        answerToLeases: leases.answerToLeases,
        hostReclaim: { press: () => reclaim.press(), offered: () => reclaim.offered() },
        answerToReclaim: (door) => {
            reclaim = door;
        },
    };
};
