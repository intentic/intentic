import type { IntenticApi } from "@intentic/extension-api";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { host } from "./host";

// The sandbox's shared links, through the daemon's `shareLinks` procedures: files, folders and conversations behind a link,
// their copy kept by the platform (it opens while the sandbox is off) or by the sandbox itself. The cache entry is the editor's own
// (`readKey`), so a link the Share dialog makes is in this list at once. Stale as soon as it lands: read again each time
// the tab opens and when the window is looked at again, never on a timer (views, last opened and whether the platform
// answers change elsewhere, and nothing pushes them).

type Rpc = IntenticApi["sandbox"]["rpc"]["shareLinks"];
export type ShareLinksList = Awaited<ReturnType<Rpc["list"]>>;
export type ShareLink = ShareLinksList["links"][number];

export function useShareLinks() {
    const api = host();
    const queryClient = useQueryClient();
    const queryKey = api.sandbox.readKey(`shareLinks.list`);

    const { loaded } = api.sandbox.query({
        queryKey,
        queryFn: () => api.sandbox.rpc.shareLinks.list(),
        staleTime: 0,
    });

    const invalidate = (): Promise<void> => queryClient.invalidateQueries({ queryKey });
    // Takes the copy again from where it came from: same link, newer contents. Also how a failed upload is tried again.
    const update = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.shareLinks.update({ id }),
        onSettled: () => void invalidate(),
    });
    // Takes the link down and deletes its copy.
    const remove = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.shareLinks.remove({ id }),
        onSettled: () => void invalidate(),
    });
    // Who may open it and until when, in the host's own Share dialog, the one every Share in the editor opens.
    const changeAccess = async (id: string): Promise<void> => {
        await api.shareLinks.open({ id });
        await invalidate();
    };

    return { loaded, update, remove, changeAccess };
}
