import type { WorkspaceSearchResult } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { ARTIFACTS_DIR, isFiledArtifact, pathInArtifacts } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { workspaceEntries } from "../../fixture/workspace";

// The recording's answer to a file-name search of the artifacts folder, which the editor's quick-open always asks the
// daemon for, since no tree holds it: the paths from that folder that hold every word, what an agent left there before
// what the sandbox filed. The editor ranks them, as it ranks the tree's own files.

const LIMIT = 100;

export const searchArtifactNames = (query: string): WorkspaceSearchResult => {
    const words = pathInArtifacts(query).toLowerCase().split(/\s+/);
    const found = [...workspaceEntries().keys()]
        .filter((path) => path.startsWith(ARTIFACTS_DIR) && words.every((word) => path.slice(ARTIFACTS_DIR.length).toLowerCase().includes(word)))
        .toSorted((a, b) => Number(isFiledArtifact(a)) - Number(isFiledArtifact(b)));
    const groups = found.slice(0, LIMIT).map((path) => ({ path, score: 1, hits: [] }));
    return {
        mode: `files`,
        total: found.length,
        files: found.length,
        shown: groups.length,
        groups,
        freshness: { state: `fresh`, ageMs: 0 },
        truncated: found.length > groups.length,
    };
};
