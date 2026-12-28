import type { ComputerEntry, FoundFile, FoundFiles } from "@intentic/sandbox-contract/schemas/computer-files";
import { useQueries } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { readFailure } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { keepWithinSandbox } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";

// WHAT IS ASKED OF A CONNECTED COMPUTER ABOUT ITS FILES: one folder, and a name looked for under every folder it allows.
// Kept in memory alone: names on somebody's own disk are no more this browser's to store than they are the sandbox's.

/** Shorter than this a name matches half the disk. */
export const FIND_FLOOR = 2;
/** A search walks the computer's disk for up to ten seconds, so it waits for a pause in the typing. */
export const FIND_PAUSE_MS = 350;

// A folder looked at a moment ago is shown as it was while it is asked again.
const FOLDER_FRESH_MS = 5000;
const FOUND_FRESH_MS = 60_000;

/** One folder as the computer lists it; no path is the first folder it allows. */
export const useComputerFolder = (computer: () => string | undefined, path: () => string | undefined) => {
    const read = rpcQuery(`computerFiles.list`, () => ({ computer: computer() ?? ``, path: path() }), { unpersisted: true });
    return useSandboxQuery({
        ...read,
        enabled: computed(() => computer() !== undefined),
        staleTime: FOLDER_FRESH_MS,
        // A refusal is the computer's own words, which asking again does not change.
        retry: false,
        // The folder before stays while the next is read, never another computer's.
        placeholderData: keepWithinSandbox(read.queryKey, (key) =>
            key.find((part) => typeof part === `object` && part !== null && `computer` in part && part.computer),
        ),
    });
};

const findQuery = (computer: string, query: string) => ({
    ...rpcQuery(`computerFiles.search`, { computer, query }, { unpersisted: true }),
    // Let go with the words it was for, which stops the computer's walk too.
    queryFn: ({ signal }: { readonly signal: AbortSignal }): Promise<FoundFiles> => sandboxRpc.computerFiles.search({ computer, query }, { signal }),
    staleTime: FOUND_FRESH_MS,
    retry: false as const,
});

export interface FoundOn {
    readonly computer: string;
    readonly hit: FoundFile;
}

/** One of each list in turn: every computer answers best first, and no two grade alike. */
export const interleaved = <T>(lists: readonly (readonly T[])[]): T[] => {
    const longest = Math.max(0, ...lists.map((list) => list.length));
    return Array.from({ length: longest }, (_, index) => lists.flatMap((list) => list.slice(index, index + 1))).flat();
};

/** A name looked for on several connections at once, each answering in its own time; idle under FIND_FLOOR letters. */
export const useComputerFind = (computers: () => readonly string[], query: () => string) => {
    const { reachable } = useSandbox();
    const asked = computed(() => (query().length < FIND_FLOOR ? [] : computers()));
    const reads = useQueries(
        { shallow: true, queries: computed(() => asked.value.map((computer) => ({ ...findQuery(computer, query()), enabled: reachable.value }))) },
        queryClient,
    );
    const answers = computed(() => asked.value.map((computer, index) => ({ computer, read: reads.value[index] })));
    return {
        hits: computed<FoundOn[]>(() =>
            interleaved(answers.value.map(({ computer, read }) => (read?.data?.hits ?? []).map((hit) => ({ computer, hit })))),
        ),
        /** One of them stopped before it had looked everywhere. */
        stopped: computed(() => answers.value.map(({ read }) => read?.data?.stopped).find((why) => why !== undefined)),
        searching: computed(() => reads.value.some((read) => read.isFetching)),
        /** Why there is nothing to show, when every one of them failed. */
        error: computed(() => {
            const failures = reads.value.map((read) => read.error);
            const [first] = failures;
            return first !== undefined && first !== null && failures.every((failure) => failure !== null) ? readFailure(first) : undefined;
        }),
        retry: () => reads.value.forEach((read) => void read.refetch()),
    };
};

/** What an entry is taken as when it is picked: which computer, where, and what it is called. */
export interface PickedComputerFile {
    readonly computer: string;
    readonly path: string;
    readonly name: string;
    readonly size: number;
}

/** A file that can be opened, saved or sent; a folder is only sent, packed as it goes. */
export const isOpenable = (entry: ComputerEntry): boolean => entry.kind === `file` && entry.closed !== true;
