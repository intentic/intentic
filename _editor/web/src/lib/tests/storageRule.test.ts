// Needs jsdom: reaching the app's real key builders pulls in composables that touch browser globals at import time. The
// rule is one predicate; what's pinned is that the three heavy reads actually carry the mark.
import "@intentic/testing/dom";
import { mirrors } from "../queryPersistence";
import { agentTranscriptKey } from "../../models/conversations/transcript/agentTranscript";
import { agentFileDiffKey } from "../../features/agents/review/useAgentChanges";
import { changesKey, fileDiffKey } from "../../models/changes/useChanges";
import { sharedWorkspaceTreeKey, workspaceTreeKey } from "../../models/workspace/tree/workspaceTreeKey";
import { capabilitiesKey } from "../../models/capabilities/useCapabilities";

// The cache mirrors to disk whole, one clone per write, so an unmarked heavy entry taxes every other write and reads as
// random stuttering. A background loader now fills it unpredictably, worth testing rather than only commenting.

it.each([
    [`a working-tree file diff, two whole file texts`, fileDiffKey({ repo: `root`, path: `src/app.ts`, side: `unstaged`, revision: `r1` }), false],
    [`an agent's file diff`, agentFileDiffKey(`agent-1`, { repo: `root`, path: `src/app.ts`, revision: `r1` }), false],
    [`a transcript, which has a store of its own`, agentTranscriptKey(`agent-1`), false],
    // Two readers hold the shared tree (the explorer, the folder picker); one unmarked entry is the whole tree on disk.
    [`the explorer's workspace tree`, workspaceTreeKey(), false],
    [`the folder picker's workspace tree`, sharedWorkspaceTreeKey(), false],
    [`the sandbox list, whose rows carry the tunnel's connect token`, [`sandbox`, `list`], false],
    // What a reload has to paint from.
    [`the changes`, changesKey(), true],
    [`the capabilities`, capabilitiesKey, true],
])(`mirrors %s to disk, or not`, (_what, key, mirrored) => {
    expect(mirrors(key)).toBe(mirrored);
});
