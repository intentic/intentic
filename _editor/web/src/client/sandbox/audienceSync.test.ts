// Pins how a window reads its words off the sandbox: the mode decides them for everyone, and nothing is ever sent, not a
// choice and not the words a browser held on its own.
import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { nextTick, type Ref, ref } from "vue";
import type { MemberAudience } from "@intentic/sandbox-contract/schemas/settings";

// A fresh settings read per test: a sync started by an earlier test watches its own ref and never hears this one's.
let settings: Ref<MemberAudience | undefined> = ref(undefined);
const sent: unknown[] = [];

jest.doMock(`./useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: settings } }) }));
jest.doMock(`./rpcQuery`, () => ({ rpcQuery: () => ({}) }));
jest.doMock(`./sandboxRpc`, () => ({
    sandboxRpc: {
        settings: {
            setAudience: async (input: unknown) => {
                sent.push(input);
                return { audience: `developer`, adopted: false };
            },
        },
    },
}));
jest.doMock(`../../lib/queryPersistence`, () => ({ queryClient: { invalidateQueries: async () => undefined } }));
jest.doMock(`./useDaemonRoutes`, () => ({ supportsRoute: () => true }));

const { adoptSandboxMode, useAudience } = await import("../../app/useAudience");

const start = async (said: MemberAudience | undefined): Promise<void> => {
    settings = ref(said);
    sent.length = 0;
    const { startAudienceSync } = await freshImport<typeof import("./audienceSync")>("./audienceSync", import.meta.url);
    startAudienceSync();
    await nextTick();
};

// The requests a started sync might send are fire-and-forget; one macrotask lets them settle.
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test(`a hands-off sandbox speaks plain words, and nothing is sent`, async () => {
    adoptSandboxMode(`hands-on`);
    await start({ audience: `maker`, mode: `hands-off` });
    await settled();

    expect(useAudience().audience.value).toBe(`maker`);
    expect(useAudience().mode.value).toBe(`hands-off`);
    expect(sent).toEqual([]);
});

/* THE ONE THAT MATTERS: a choice an older daemon still reports is not worn; the mode decides. */
test(`a person's choice a daemon still reports changes nothing`, async () => {
    await start({ audience: `developer`, override: `developer`, mode: `hands-off` });

    expect(useAudience().audience.value).toBe(`maker`);
});

test(`this browser's words are never offered`, async () => {
    adoptSandboxMode(`hands-off`);
    await start({ audience: `developer`, mode: `hands-on` });
    await settled();

    expect(sent).toEqual([]);
    expect(useAudience().audience.value).toBe(`developer`);
});

test(`a daemon from before the mode reads as hands-on, whatever it kept`, async () => {
    adoptSandboxMode(`hands-off`);
    await start({ audience: `maker` });

    expect(useAudience().audience.value).toBe(`developer`);
    expect(useAudience().mode.value).toBeUndefined();
});

test(`the words follow the mode when the sandbox switches it`, async () => {
    await start({ audience: `developer`, mode: `hands-on` });

    settings.value = { audience: `maker`, mode: `hands-off` };
    await nextTick();

    expect(useAudience().audience.value).toBe(`maker`);
});
