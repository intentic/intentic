// What a new tab of Intentic Browser has to know before a page that signed in gives its place to one: the account's
// sandboxes, remembered with their logos, as the app is told them from there.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ref } from "vue";
import { sandboxSummary } from "../../testing/sandboxSummary";

const OWNER = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null };
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref(OWNER) }) }));
let listed: () => Promise<SandboxSummary[]>;
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ list: () => listed() }) }));
const { forgetAccount, rememberListed } = await import(`../../client/directory/deviceDirectory`);
const { newTabHasSandboxes } = await import(`./newTabHasSandboxes`);

const box = (id: string, lastSeenAt: string | null = `2026-12-27T00:00:00.000Z`): SandboxSummary =>
    sandboxSummary({ id, lastSeenAt, daemonUrl: `https://sandbox-${id.repeat(12)}.sbx.intentic.dev` });

beforeEach(() => {
    jest.useFakeTimers();
    forgetAccount(OWNER.email);
});
afterEach(() => {
    jest.useRealTimers();
});

const answer = (): { said: boolean | undefined } => {
    const held: { said: boolean | undefined } = { said: undefined };
    void newTabHasSandboxes().then((has) => (held.said = has));
    return held;
};

it(`waits until the device remembers them all`, async () => {
    const rows = [box(`a`), box(`b`)];
    listed = async () => rows;
    const held = answer();
    rememberListed(OWNER, [rows[0]!], `id-1`);
    await advanceTimersByTimeAsync(1_000);
    expect(held.said).toBeUndefined();
    rememberListed(OWNER, rows, `id-1`);
    await advanceTimersByTimeAsync(200);
    expect(held.said).toBe(true);
});

it(`does not wait long for one that is not`, async () => {
    listed = async () => [box(`a`)];
    const held = answer();
    await advanceTimersByTimeAsync(3_000);
    expect(held.said).toBe(true);
});

it.each([
    { of: `nothing`, list: async () => [] },
    { of: `one never set up`, list: async () => [box(`a`, null)] },
    {
        of: `a list the platform would not give`,
        list: async () => {
            throw new Error(`down`);
        },
    },
    { of: `a list that never comes`, list: () => new Promise<SandboxSummary[]>(() => {}) },
])(`has none for $of`, async ({ list }) => {
    listed = list;
    const held = answer();
    await advanceTimersByTimeAsync(8_000);
    expect(held.said).toBe(false);
});
