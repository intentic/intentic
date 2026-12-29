import { unstubbed } from "@intentic/testing";
import type { SliceFakeContext } from "../harness/slice-fake.testing.js";
import { burnsAt, syncPairConsumedDocument } from "../peers/enrollment.js";
import { filePeerStore } from "../peers/peer-store.js";
import { redeemCodes } from "../peers/redeem-codes.js";
import { syncPairings } from "./enrollment/file-access.js";
import { fileStandingKeys } from "./enrollment/standing-keys.js";
import { HOST_PEER } from "./host-peer.js";
import { fileGpuPause } from "./gpu/gpu-pause.js";
import { createPhoneLeases } from "./android/phone-leases.js";
import type { HostsSlice } from "./hosts-slice.js";
import { fileUsageStore } from "./os-usage/usage-store.js";
import { createRunBuilds } from "./runs/run-builds.js";
import { realTimer } from "./sensor-sessions.js";

// The hosts slice as route suites stand it up (harness/route-services.testing.ts). Not part of the build.

export const hostsSliceFake = ({ historyRoot }: SliceFakeContext) =>
    ({
        // Real pairing table so mint and redeem share one implementation, following the test's own history root.
        syncPairings: syncPairings(burnsAt(syncPairConsumedDocument, historyRoot)),
        redeemCodes: redeemCodes(),
        standingKeys: fileStandingKeys(historyRoot),
        runBuilds: createRunBuilds(),
        // No connected device, which is what the daemon answers with no host card granted; every planned turn asks,
        // so every route running a turn needs it.
        hostReach: async () => undefined,
        // The real store, over this harness's own history root, so a suite exercises the records rather than a second
        // description of them.
        hosts: filePeerStore(historyRoot, HOST_PEER.store),
        // The real store too: the settings routes answer a pause, and a save resumes one.
        gpuPause: fileGpuPause(historyRoot),
        // The real store: the devices server asks it which computers it has figures of.
        osUsage: fileUsageStore(historyRoot),
        // No device holds a socket, which a sign-in asks before offering the loopback catch (loopback-bridge.ts).
        hostHub: unstubbed<HostsSlice["hostHub"]>("hostHub", { connected: () => [] }),
        // No computer the owner was told is away, which the hosts roster asks of every card it lists.
        computersAway: unstubbed<HostsSlice["computersAway"]>("computersAway", { away: () => undefined }),
        // No copy of the sandbox's own state is waiting for its disk, which the sync status says.
        stateCopy: unstubbed<HostsSlice["stateCopy"]>("stateCopy", { status: () => ({}) }),
        // No tunnel is open, which the ports list asks on every read.
        deviceTunnels: unstubbed<HostsSlice["deviceTunnels"]>("deviceTunnels", { ports: () => new Set<number>(), list: () => [] }),
        // The real leases: the devices door and a computer's own socket both ask them of a call that uses a phone.
        phoneLeases: createPhoneLeases({ now: Date.now, timer: realTimer }),
    }) satisfies Partial<HostsSlice>;
