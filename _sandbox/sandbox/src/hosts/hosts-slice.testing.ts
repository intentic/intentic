import { unstubbed } from "@intentic/testing";
import type { SliceFakeContext } from "../harness/slice-fake.testing.js";
import { pairings } from "../peers/enrollment.js";
import { redeemCodes } from "../peers/redeem-codes.js";
import { enrolledFleet, syncPairBurns, type SyncMode } from "../peers/desktop-sync.js";
import type { HostsSlice } from "./hosts-slice.js";
import { createRunBuilds } from "./runs/run-builds.js";

// The hosts slice as route suites stand it up (harness/route-services.testing.ts). Not part of the build.

export const hostsSliceFake = ({ historyRoot }: SliceFakeContext) =>
    ({
        // Real pairing table so mint and redeem share one implementation, following the test's own history root.
        syncPairings: pairings<SyncMode>(syncPairBurns(historyRoot)),
        redeemCodes: redeemCodes(),
        runBuilds: createRunBuilds(),
        // No connected device, which is what the daemon answers with no host card granted; every planned turn asks,
        // so every route running a turn needs it.
        hostReach: async () => undefined,
        // Composed exactly as composition.ts composes it, over this harness's own history root, so a suite exercises
        // the real reader rather than a second description of it.
        syncFleet: () => enrolledFleet(historyRoot),
        // No device holds a socket, which a sign-in asks before offering the loopback catch (loopback-bridge.ts).
        hostHub: unstubbed<HostsSlice["hostHub"]>("hostHub", { connected: () => [] }),
        // No computer the owner was told is away, which the hosts roster asks of every card it lists.
        computersAway: unstubbed<HostsSlice["computersAway"]>("computersAway", { away: () => undefined }),
        // No tunnel is open, which the ports list asks on every read.
        deviceTunnels: unstubbed<HostsSlice["deviceTunnels"]>("deviceTunnels", { ports: () => new Set<number>(), list: () => [] }),
    }) satisfies Partial<HostsSlice>;
