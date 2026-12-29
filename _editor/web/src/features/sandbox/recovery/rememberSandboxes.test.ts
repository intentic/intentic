import "@intentic/testing/dom";
import type { SandboxLookup, SandboxSummary, User } from "@intentic/api-contract";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { ref } from "vue";
import { sandboxSummary } from "../../../testing/sandboxSummary";

// Pins the glue between the platform's list and the device's memory: what it answers is remembered with the database it
// came from, a remembered sandbox it lacks is asked about once (deleted or someone else's let go of, unknown marked),
// and a list this window seeded itself while open directly is never remembered back.

const owner: User = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null };
const user = ref<User | null>(owner);
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user }) }));
const lookup = jest.fn<(input: { sandboxIds: string[] }) => Promise<SandboxLookup>>();
jest.doMock(`../../../lib/useApi`, () => ({ apiClient: { sandbox: { lookup } } }));
stubGlobal(`fetch`, async () => new Response(JSON.stringify({ identity: `id-1`, since: `2026-10-01T22:42:40.466Z` }), { status: 200 }));

const { localIdsOf, startRememberingSandboxes } = await import(`./rememberSandboxes`);
const { sandboxIdOf } = await import(`../../../client/endpoint/endpoint`);
const { queryClient } = await import(`../../../lib/queryPersistence`);
const { SANDBOX_LIST_KEY } = await import(`../../../client/sandbox/useSandbox`);
const { forgetAccount, rememberedAccount } = await import(`../../../client/directory/deviceDirectory`);
const { directMode } = await import(`../../../client/directory/directState`);

startRememberingSandboxes();

const intentic = sandboxSummary({
    id: `s1`,
    name: `intentic`,
    daemonUrl: `https://sandbox-82789f4106b4.radarsu.com`,
    lastSeenAt: `2026-10-01T18:00:09.479Z`,
    daemonVersion: `1.2.3`,
});
const notes = sandboxSummary({ id: `s2`, name: `notes`, daemonUrl: `https://sandbox-574ea8038415.sbx.intentic.dev`, lastSeenAt: `2026-10-01T18:00:00.000Z` });
const trip = sandboxSummary({ id: `s3`, name: `trip`, daemonUrl: `https://sandbox-1ea6479e2362.sbx.intentic.dev`, lastSeenAt: `2026-10-01T18:00:00.000Z` });

const answer = (rows: SandboxSummary[]): void => {
    queryClient.setQueryData(SANDBOX_LIST_KEY, rows);
};
const remembered = () => rememberedAccount(owner.email)?.sandboxes.map((entry) => [entry.id, entry.missingSince === undefined ? `listed` : (entry.standing ?? `missing`)]);

beforeEach(() => {
    forgetAccount(owner.email);
    lookup.mockReset();
    directMode.value = false;
    user.value = owner;
});

it(`remembers a list the platform answered, with the database it came from`, async () => {
    answer([intentic]);
    await waitFor(() => expect(remembered()).toEqual([[`s1`, `listed`]]));
    expect(rememberedAccount(owner.email)?.identity).toBe(`id-1`);
    expect(lookup).not.toHaveBeenCalled();
});

it(`asks about the sandboxes a list lacks, letting go of the deleted and marking the unknown`, async () => {
    answer([intentic, notes, trip]);
    await waitFor(() => expect(remembered()).toEqual([[`s1`, `listed`], [`s2`, `listed`], [`s3`, `listed`]]));
    lookup.mockResolvedValue({
        sandboxes: [
            { sandboxId: `574ea8038415`, standing: `deleted` },
            { sandboxId: `1ea6479e2362`, standing: `unknown` },
        ],
    });
    answer([intentic]);
    await waitFor(() => expect(remembered()).toEqual([[`s1`, `listed`], [`s3`, `unknown`]]));
    expect(lookup.mock.calls).toEqual([[{ sandboxIds: [`574ea8038415`, `1ea6479e2362`] }]]);
});

// The loopback id is read off the owner's connect token when the list answers, so the device can dial this computer
// later without ever keeping the token.
it(`remembers where an owned sandbox answers on its own computer, read off its token`, async () => {
    const id = await sandboxIdOf(`token-s1`);
    answer([intentic]);
    await waitFor(() => expect(rememberedAccount(owner.email)?.sandboxes[0]?.localId).toBe(id));
});

it(`reads a loopback id off an owner's row only: none for a member's, none for a machine we run`, async () => {
    const member = sandboxSummary({ id: `s4`, tier: `writer`, token: null, daemonUrl: notes.daemonUrl });
    const hosted = sandboxSummary({ id: `s5`, hosted: { state: `awake`, region: `ams`, warm: true } });
    expect([...(await localIdsOf([intentic, member, hosted])).entries()]).toEqual([[`s1`, await sandboxIdOf(`token-s1`)]]);
});

// The row's token was made by this platform for the row; the sandbox runs with another, which its address names.
it(`reads the loopback id of a sandbox connected by its address off that address`, async () => {
    const byAddress = sandboxSummary({ id: `s6`, daemonUrl: notes.daemonUrl, localHostname: `bbbbbbbbbbbb.local.here.test` });
    expect([...(await localIdsOf([byAddress])).entries()]).toEqual([[`s6`, `574ea8038415`]]);
});

it(`never remembers a list this window seeded itself while open directly`, async () => {
    answer([intentic]);
    await waitFor(() => expect(remembered()).toEqual([[`s1`, `listed`]]));
    directMode.value = true;
    answer([]);
    // The next answer is remembered, and by then the seeded one would have been.
    directMode.value = false;
    answer([intentic, notes]);
    await waitFor(() => expect(remembered()).toEqual([[`s1`, `listed`], [`s2`, `listed`]]));
    expect(lookup).not.toHaveBeenCalled();
});
