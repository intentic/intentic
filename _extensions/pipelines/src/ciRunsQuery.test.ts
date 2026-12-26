import type { CapabilityFacts, HostQuery, IntenticApi, ViewRegistration } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { ciRunsQuery } from "./ciRunsQuery";
import { activate } from "./extension";
import { messages } from "./i18n";
import { manifest } from "./manifest";

// The host registers this before it calls `activate`.
await registerExtensionMessages(extensionIdOf(manifest), messages);

const answer = { repos: [], runs: [] };
const GITHUB: CapabilityFacts = { id: `github`, kind: `cli`, config: { provider: `github` } };

afterEach(() => {
    jest.useRealTimers();
});

it(`stands a tile where a forge is connected, whose badge poll fills the very entry the view opens on`, async () => {
    jest.useFakeTimers();
    const views: ViewRegistration[] = [];
    const fetched: HostQuery[] = [];
    const api = unstubbed<IntenticApi>(`host`, {
        backend: unstubbed<IntenticApi[`backend`]>(`backend`, { available: true, json: async <T>(): Promise<T> => answer as T }),
        sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, {
            readKey: (procedure: string) => [procedure, `box`],
            reachable: () => true,
            fetch: async <T>(query: HostQuery<T>): Promise<T> => {
                fetched.push(query);
                return query.queryFn();
            },
        }),
        views: unstubbed<IntenticApi[`views`]>(`views`, {
            register: (view: ViewRegistration) => {
                views.push(view);
                return { dispose: () => undefined };
            },
        }),
        sideViews: unstubbed<IntenticApi[`sideViews`]>(`sideViews`, { register: () => ({ dispose: () => undefined }) }),
        inbox: undefined,
    });
    const subscriptions: { dispose(): void }[] = [];
    activate(api, { extensionId: `ext-pipelines`, subscriptions });

    const [view] = views;
    expect(view?.detect([], [GITHUB]).map((activation) => activation.key)).toEqual([`pipelines`]);
    expect(view?.detect([], [])).toEqual([]);
    const opening = ciRunsQuery();
    expect(opening).toMatchObject({ queryKey: [`ci.runs`, `box`], staleTime: 20_000 });
    await expect(opening.queryFn()).resolves.toEqual(answer);
    expect(fetched[0]).toMatchObject({ queryKey: opening.queryKey, staleTime: opening.staleTime });
    expect(view?.warm?.()[0]).toMatchObject({ queryKey: opening.queryKey, staleTime: opening.staleTime });

    for (const subscription of subscriptions) {
        subscription.dispose();
    }
});
