import type { Loaded } from "@intentic/extension-api";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { computed, type ComputedRef, inject, type InjectionKey } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../lib/queryKeys";
import { UNPERSISTED } from "../../lib/queryPersistence";

// What a folder opened beside the section holds.

export interface FolderListing {
    readonly entries: readonly WorkspaceTreeEntry[];
    // Entries the daemon left out for size.
    readonly hidden: number;
    // False for a folder deleted since it was named.
    readonly there: boolean;
}

export interface FolderSource {
    readonly children: (input: { path: string; agent: string | undefined }) => Promise<Pick<FolderListing, "entries" | "hidden">>;
    readonly resolve: (input: { path: string; agent: string | undefined }) => Promise<{ path?: string | undefined }>;
}

// A folder that is not there lists as empty, so an empty answer is asked about before it is believed.
export const readFolder = async (source: FolderSource, path: string, agent: string | undefined): Promise<FolderListing> => {
    const { entries, hidden } = await source.children({ path, agent });
    const there = entries.length > 0 || hidden > 0 || (await source.resolve({ path, agent })).path === path;
    return { entries, hidden, there };
};

type ListFolder = (path: string, agent: string | undefined) => ComputedRef<Loaded<FolderListing>>;

const listFolder: ListFolder = (path, agent) =>
    useSandboxQuery({
        queryKey: computed(() => rpcKey(`workspace.children`, { path, agent }, `side`, UNPERSISTED)),
        queryFn: () => readFolder(sandboxRpc.workspace, path, agent),
    }).loaded;

export const FOLDER_LISTING: InjectionKey<ListFolder> = Symbol(`folder-listing`);

export const useFolderListing: ListFolder = (path, agent) => inject(FOLDER_LISTING, listFolder, false)(path, agent);
