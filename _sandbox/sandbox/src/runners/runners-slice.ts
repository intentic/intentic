import { join } from "node:path";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { CompositionCore } from "../composition.js";
import { createPeerHub, type PeerDoorDeps } from "../peers/peer-hub.js";
import { defineSlice } from "../seams/slice.js";
import { filePeerStore } from "../peers/peer-store.js";
import { fileCommandPeaks, type PeakRecords } from "../system/resources/queue/command-peaks.js";
import { createRemoteTurns, type RemoteTurns } from "./held-turns/remote-turns.js";
import { createTreePool, offloadTreeRoom, treesFor, type TreePool } from "./offload/offload-trees.js";
import { growthBookAt } from "../system/resources/storage/disk-room/job-growth.js";
import type { ModelEndpoint } from "../endpoints/model-endpoints.js";
import type { ParentCredentials } from "./runner-credentials.js";
import { parentEndpoints } from "./sign-ins/parent-endpoints.js";
import { createModelRelay, type ModelRelay } from "./sign-ins/model-relay.js";
import { createProgramAccess, type ProgramAccess } from "./sign-ins/program-access.js";
import { createParentEditorPresence, type ParentEditorPresence, shareParentEditorPresence } from "./parent-editor-presence.js";
import { RUNNER_PEER, type RunnerAnnounced, type RunnerClient, type RunnerHub, type RunnerStore } from "./runner-peer.js";

// This sandbox's runners: their door and hub, and the parent a runner-mode daemon reports to.
export interface RunnersSlice {
    // This sandbox's own runner containers on other machines: same enrollment and hub, no grant, no MCP bridge.
    readonly runners: RunnerStore;
    readonly runnerHub: RunnerHub;
    // Set only when this daemon is a runner: the parent sandbox as a credential source, read off /history at boot.
    // Genuinely late, so a holder: runner mode enrolls after the boot gate opens (main.ts), long after composing.
    readonly runnerParent: { current?: ParentCredentials };
    // The parent's last editor-presence report on a runner; never populated from this daemon's own editors.
    readonly parentPresence: ParentEditorPresence;
    // When this daemon is a runner, where its loops send the model requests its parent's sign-ins are for, and the parent's
    // model endpoints as those loops reach them; nothing on any other daemon (sign-ins/).
    readonly parentModels: ModelRelay;
    // The same for a vendor's program that is handed its access tokens (sign-ins/program-access.ts).
    readonly parentAccess: ProgramAccess;
    readonly parentEndpoints: () => Promise<readonly ModelEndpoint[]>;
    // When this daemon is a runner, the turns it runs for its parent, held past the socket that dispatched them
    // (remote-turns.ts); empty on any other daemon.
    readonly remoteTurns: RemoteTurns;
    // What each heavy command took on its last runs, here and on runners, which places the next one.
    readonly commandPeaks: PeakRecords;
    // When this daemon is a runner, the trees its parent's offloaded lines run in (offload/offload-trees.ts): leased by
    // each line (runner-command.ts) and given back by its idle reclaim (reclaim/runner-reclaim.ts). Untouched elsewhere.
    readonly offloadTrees: TreePool;
}

// Where a runner keeps its offload trees, one folder per repo and slot.
const offloadRootOf = (historyRoot: string): string => join(historyRoot, "offload");

// Builds the runners slice: the same peer door as a device or a browser, with the parent left for runner mode to fill.
const createRunnersSlice = ({ historyRoot, logger, peerTools }: PeerDoorDeps, { config, authRoot }: Pick<CompositionCore, "config" | "authRoot">): RunnersSlice => {
    const runnerParent: RunnersSlice["runnerParent"] = {};
    const parentPresence = createParentEditorPresence();
    const signIns = () => runnerParent.current?.signIns;
    const parentModels = createModelRelay({ config, authRoot, parent: signIns });
    const runnerHub = createPeerHub<RunnerClient, RunnerAnnounced, RunnerFacts, never>(RUNNER_PEER.hub, logger, peerTools);
    shareParentEditorPresence({ runnerHub });
    return {
        runners: filePeerStore(historyRoot, RUNNER_PEER.store),
        runnerHub,
        runnerParent,
        parentPresence,
        parentModels,
        parentAccess: createProgramAccess({ config, authRoot, parent: signIns }),
        parentEndpoints: parentEndpoints({ parent: signIns, relay: parentModels, token: config.translator.token }),
        remoteTurns: createRemoteTurns(),
        commandPeaks: fileCommandPeaks(historyRoot),
        offloadTrees: createTreePool(offloadRootOf(historyRoot), treesFor(), offloadTreeRoom(offloadRootOf(historyRoot), growthBookAt(historyRoot))),
    };
};

export const runnersSlice = defineSlice<RunnersSlice>({
    build: ({ config, logger, peerTools, authRoot }: Pick<CompositionCore, "config" | "logger" | "peerTools" | "authRoot">) =>
        createRunnersSlice({ historyRoot: config.historyRoot, logger, peerTools }, { config, authRoot }),
});
