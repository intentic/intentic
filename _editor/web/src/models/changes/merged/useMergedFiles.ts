import type { MergedCommit } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { type DiffPayload, useLoaded } from "@intentic/extension-api";
import { formatClock } from "@intentic/ui/format";
import { useQueries } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { readFailure } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { diffRawUrls } from "../../workspace/changes/diffRaw";
import { diffTabId } from "../../workspace/tabs/workspaceTabs";
import { inWorkspace, joinedDiff, type MergedFile, mergedFiles } from "./mergedFiles";

/** The files of a row's merges, read merge by merge: a commit never changes, so each is read once. */
export const useMergedFiles = (merges: () => readonly Pick<MergedCommit, "repo" | "sha" | "at">[]) => {
    const { reachable } = useSandbox();
    const reads = useQueries(
        {
            shallow: true,
            queries: computed(() =>
                merges().map(({ repo, sha }) => ({ ...rpcQuery(`git.commitDiff`, { repo, sha }), enabled: reachable.value, staleTime: Number.POSITIVE_INFINITY })),
            ),
        },
        queryClient,
    );
    const files = computed(() => {
        const read = merges().flatMap((merge, index) => {
            const answer = reads.value[index]?.data;
            return answer === undefined ? [] : [{ repo: merge.repo, sha: merge.sha, at: merge.at, files: answer.files }];
        });
        return read.length === merges().length ? mergedFiles(read) : undefined;
    });
    return useLoaded<MergedFile[]>(() => {
        const failure = reads.value.find((read) => read.error !== null)?.error;
        return {
            data: files.value,
            error: failure === null || failure === undefined ? undefined : readFailure(failure),
            fetching: reads.value.some((read) => read.isFetching),
            wanted: true,
            held: !reachable.value,
            retry: () => reads.value.forEach((read) => void read.refetch()),
        };
    });
};

// The merges a file's tab spans: one, or from its first to its last.
const spanOf = ({ touches }: MergedFile): string => (touches.length === 1 ? touches[0]!.sha : `${touches[0]!.sha}..${touches.at(-1)!.sha}`);

/** Which tab a file of a row opens as. */
export const mergedTabId = (file: MergedFile): string => diffTabId(spanOf(file), file.repo, file.path);

/** That tab, before its two sides are read. */
export const mergedTab = (file: MergedFile): DiffPayload => {
    const first = file.touches[0]!;
    const last = file.touches.at(-1)!;
    const sideOf = (sha: string) => diffRawUrls({ source: `commit`, repo: file.repo, sha }, file.path, file.status);
    const { beforeRaw } = sideOf(first.sha);
    const { afterRaw } = sideOf(last.sha);
    return {
        key: spanOf(file),
        scope: file.repo,
        label: inWorkspace(file.repo, file.path),
        status: file.status,
        path: file.path,
        ...(file.additions === undefined ? {} : { additions: file.additions }),
        ...(file.deletions === undefined ? {} : { deletions: file.deletions }),
        ...(beforeRaw === undefined ? {} : { beforeRaw }),
        ...(afterRaw === undefined ? {} : { afterRaw }),
    };
};

/**
 * The same tab with its sides: every merge of the row that touched the file as one diff, or, where another session changed
 * the file in between (`joinedDiff`), its newest alone, which the tab says by its time and counts by itself.
 */
export const readMergedTab = async (file: MergedFile): Promise<DiffPayload> => {
    const tab = mergedTab(file);
    const diffs = await Promise.all(file.touches.map(({ sha }) => sandboxRpc.git.commitFileDiff({ repo: file.repo, sha, path: file.path })));
    const joined = diffs.length === 1 ? diffs[0] : joinedDiff(diffs);
    if (joined !== undefined) {
        return { ...tab, ...joined };
    }
    const newest = file.touches.at(-1)!;
    const { additions, deletions, status } = newest.change;
    return {
        key: tab.key,
        scope: tab.scope,
        label: `${tab.label} @ ${formatClock(newest.at)}`,
        status,
        path: file.path,
        ...(additions === undefined ? {} : { additions }),
        ...(deletions === undefined ? {} : { deletions }),
        ...diffRawUrls({ source: `commit`, repo: file.repo, sha: newest.sha }, file.path, status),
        ...diffs.at(-1),
    };
};
