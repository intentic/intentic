import { sandboxSummary } from "../testing/sandboxSummary";
import { readSetupRedirect } from "./setupGate";

const CONNECTED = { daemonUrl: `https://box.intentic.dev`, lastSeenAt: `2026-08-02T10:00:00.000Z` } as const;
const live = sandboxSummary({ id: `live`, ...CONNECTED });
const asleep = sandboxSummary({ id: `asleep`, lastSeenAt: CONNECTED.lastSeenAt });
const pending = sandboxSummary({ id: `pending` });
// A member cannot mint a setup code for someone else's sandbox, so it is never resumed.
const theirs = sandboxSummary({ id: `theirs`, tier: `collaborator` });
const RESUME = { path: `/setup`, query: { sandbox: `pending` } };

it.each([
    [`an account with no sandboxes`, [], [], `/setup`],
    [`a row removed since the cached list`, [pending], [], `/setup`],
    [`a named-but-never-started sandbox`, [], [pending], RESUME],
    [`someone else's unfinished sandbox`, [theirs], [theirs], `/setup`],
    [`the reader's own unfinished one listed after a shared one`, [], [theirs, pending], RESUME],
    [`a sandbox connected since an empty list was read`, [], [live], undefined],
    [`a sandbox that checked in since the cached list`, [pending], [pending, live], undefined],
])(`%s, in the shell`, async (_case, cached, fresh, redirect) => {
    expect(await readSetupRedirect({ list: async () => cached, refresh: async () => fresh }, `/agents`)).toEqual(redirect);
});

// One merely down keeps its stamp: bouncing the shell would strand someone whose container is stopped.
it(`keeps a sleeping sandbox in the workspace without another platform request`, async () => {
    const refresh = jest.fn(async () => []);
    expect(await readSetupRedirect({ list: async () => [asleep], refresh })).toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
});

it.each([`/home`, `/settings/billing`, `/deleted-sandboxes`])(`opens %s without a sandbox`, async (path) => {
    expect(await readSetupRedirect({ list: async () => [], refresh: async () => [pending] }, path)).toBeUndefined();
});

// The bare address lands on Home, and is still the arrival the gate answers (index.ts asks with the address that asked).
it(`answers the bare address that landed on Home as the arrival it is`, async () => {
    expect(await readSetupRedirect({ list: async () => [], refresh: async () => [pending] }, `/home`, true, `/`)).toEqual(RESUME);
    expect(await readSetupRedirect({ list: async () => [live], refresh: async () => [] }, `/home`, true, `/`)).toBeUndefined();
});

it(`opens anonymous home without reading the account's sandbox registry`, async () => {
    const read = jest.fn(async () => []);
    expect(await readSetupRedirect({ list: read, refresh: read }, `/home`, false)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
});

it(`propagates a failed refresh so the router can show the platform outage`, async () => {
    const refresh = () => Promise.reject(new Error(`platform unavailable`));
    await expect(readSetupRedirect({ list: async () => [], refresh })).rejects.toThrow(`platform unavailable`);
});
