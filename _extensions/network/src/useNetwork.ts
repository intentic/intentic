import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { host } from "./host";
import { type AddSourceSchema, type CuratePress, type DiscoverHitView, type PublishRequestSchema, routes, type Settings, type SheltersRequestSchema, type Snapshot } from "./wire";
import type { z } from "zod";

/* THE VIEWS' DATA: the backend's snapshot (sources, the curated feed, settings, whether the reader may change things),
   shared by the feed on the rail and the configuration on Settings, and the presses, each answering the snapshot as it
   stands after it, so one press refreshes both. */

// The backend reads on its own schedule; a minute here is only how soon a poll the reader did not press shows. While it
// reads (the feed opened with sources due, the first open above all), items land source by source, so they show sooner.
const POLL_MS = 60_000;
const READING_MS = 3_000;

const snapshotKey = () => host().sandbox.key(`network`, `snapshot`);

// What a press sends: a source to add, one to read now, or a switch.
type PressBody = CuratePress | z.input<typeof AddSourceSchema> | z.input<typeof PublishRequestSchema> | z.input<typeof SheltersRequestSchema> | { readonly source?: string } | { readonly enabled: boolean };
export const send = <T>(path: string, method: `POST` | `DELETE`, body?: PressBody): Promise<T> =>
    host().backend.json<T>(path, { method, headers: { "content-type": `application/json` }, body: JSON.stringify(body ?? {}) });

// Each of a tab's settings is a write of its own, in the order the tab names them.
const writeSettings = async (values: Partial<Settings>): Promise<void> => {
    for (const [key, value] of Object.entries(values)) {
        await host().settings.set(key, value);
    }
};

export const useNetwork = () => {
    const client = useQueryClient();
    const snapshot = useQuery({
        queryKey: snapshotKey(),
        queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
        // allow(product-polling): an extension backend has no push to its views (its state dir is outside the file watcher), and this read
        // is also what starts sources due while a view is open (service.readDue); 3 s only while a read is in flight, paused hidden.
        refetchInterval: (query) => (query.state.data?.reading === true ? READING_MS : POLL_MS),
    });
    const settle = (next: Snapshot): void => {
        client.setQueryData(snapshotKey(), next);
    };
    const refresh = useMutation({ mutationFn: (source: string | undefined) => send<Snapshot>(routes.refresh, `POST`, source === undefined ? {} : { source }), onSuccess: settle });
    const add = useMutation({ mutationFn: (input: z.input<typeof AddSourceSchema>) => send<Snapshot>(routes.sources, `POST`, input), onSuccess: settle });
    const remove = useMutation({ mutationFn: (id: string) => send<Snapshot>(`${routes.sources}/${encodeURIComponent(id)}`, `DELETE`), onSuccess: settle });
    const toggle = useMutation({
        mutationFn: ({ id, enabled }: { readonly id: string; readonly enabled: boolean }) => send<Snapshot>(`${routes.sources}/${encodeURIComponent(id)}/enable`, `POST`, { enabled }),
        onSuccess: settle,
    });
    // Curate now is not here: a curator start outlives the view that pressed it (curation.ts).
    // The starter sources back, when none is left (server/starter.ts).
    const starter = useMutation({ mutationFn: () => send<Snapshot>(routes.starter, `POST`), onSuccess: settle });
    // A publication or a withdrawal goes to Approvals; the snapshot shows it waiting there.
    const afterFiling = (): Promise<void> => client.invalidateQueries({ queryKey: snapshotKey() });
    const publish = useMutation({ mutationFn: (input: z.input<typeof PublishRequestSchema>) => send<{ approval: string }>(routes.publish, `POST`, input), onSuccess: afterFiling });
    // Taking back an entry of the v1 log by its position (`withdraw`), or an envelope of this author's by its envelope id
    // (`retract`).
    const withdraw = useMutation({ mutationFn: (seq: number) => send<{ approval: string }>(`${routes.withdraw}/${seq}`, `POST`), onSuccess: afterFiling });
    const retract = useMutation({ mutationFn: (id: string) => send<{ approval: string }>(`${routes.retract}/${encodeURIComponent(id)}`, `POST`), onSuccess: afterFiling });
    // This author's shelters, filed as its profile for a yes; the roles' work run now, as the Roles tab asks.
    const shelters = useMutation({ mutationFn: (urls: readonly string[]) => send<{ approval: string }>(routes.shelters, `POST`, { shelters: [...urls] }), onSuccess: afterFiling });
    const syncRoles = useMutation({ mutationFn: () => send<Snapshot>(routes.roles, `POST`), onSuccess: settle });
    const release = useMutation({ mutationFn: (sourceId: string) => send<Snapshot>(`${routes.peers}/${encodeURIComponent(sourceId)}/release`, `POST`), onSuccess: settle });
    // A tab's Save, written here and not in the tab: one left before the answer drops its `emit`, and the page went on
    // showing what stood before. Read again however it ended, since the writes before a refused one stand.
    const save = useMutation({ mutationFn: writeSettings, onSettled: afterFiling });
    // A search over the guides this sandbox trusts, made on a press: each answer's catalog is verified by the backend.
    const discover = useMutation({
        mutationFn: async ({ type, keyword }: { readonly type: string; readonly keyword: string }) => {
            const params = new URLSearchParams();
            if (type !== ``) {
                params.set(`type`, type);
            }
            if (keyword.trim() !== ``) {
                params.set(`keyword`, keyword.trim());
            }
            return (await host().backend.json<{ hits: DiscoverHitView[] }>(`${routes.discover}?${params}`)).hits;
        },
    });
    return { snapshot, refresh, add, remove, toggle, starter, publish, withdraw, retract, shelters, syncRoles, release, save, discover };
};
