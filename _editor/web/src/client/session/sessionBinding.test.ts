import { freshImport, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { DeviceKeySchema, readSessionProof, SESSION_PROOF_HEADER, SESSION_PROOF_REFUSED } from "@intentic/sandbox-contract/policy/session-proof";
import { fakeIndexedDb } from "../../testing/fakeIndexedDb";
import { deviceSignerFor } from "./deviceKey";
import { fetchAs } from "./sessionCall";

// The web's half of a session bound to this browser: which calls carry a proof, what an unbound one is traded for, and
// what a wrong clock costs (one more request, never a sign-in).

const TARGET = { sandboxId: `sb-1`, base: `https://daemon.test`, connectToken: undefined };
const DAY_MS = 24 * 60 * 60 * 1000;

const answer = (body: object, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": `application/json` } });
const headersOf = (init: RequestInit | undefined): Record<string, string> => init?.headers as Record<string, string>;

const storage = new Map<string, string>();
beforeEach(() => {
    storage.clear();
    stubGlobal(`localStorage`, {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
        key: (index: number) => [...storage.keys()][index] ?? null,
        get length() {
            return storage.size;
        },
    });
    stubGlobal(`indexedDB`, fakeIndexedDb().indexedDB);
});
afterEach(() => unstubAllGlobals());

const load = (): Promise<typeof import("./sandboxSession")> => freshImport("./sandboxSession", import.meta.url);
const stored = (): { token: string; bound?: boolean } => JSON.parse([...storage].find(([key]) => key.endsWith(`intentic.session.sb-1`))?.[1] ?? `{}`);

it(`trades a session it was handed for one bound to this browser's key, and signs with that key from then on`, async () => {
    const asked = jest.fn(async (_url: string, init: RequestInit) => {
        expect(DeviceKeySchema.safeParse(JSON.parse(String(init.body)).key).success).toBe(true);
        return answer({ token: `bound`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com`, bound: true, now: Date.now() });
    });
    stubGlobal(`fetch`, asked);
    const { adoptSession, getSessionToken } = (await load()).useSandboxSession();
    adoptSession(`sb-1`, { token: `handed`, expiresAt: Date.now() + 60 * 60 * 1000, email: `o@x.com` });
    // The call that finds it is served at once; the trade is behind it.
    expect(await getSessionToken(TARGET)).toMatchObject({ token: `handed`, kind: `session` });
    await waitFor(() => expect(stored()).toMatchObject({ token: `bound`, bound: true }));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(headersOf(asked.mock.calls[0]![1])).toMatchObject({ authorization: `Bearer handed` });
    expect(headersOf(asked.mock.calls[0]![1])).not.toHaveProperty(SESSION_PROOF_HEADER);

    const bearer = await getSessionToken(TARGET);
    expect(bearer).toEqual({ token: `bound`, kind: `session`, bound: true });
    asked.mockImplementation(async () => answer({ ok: true }));
    await fetchAs(TARGET, bearer!, `/system/ws-ticket`, { method: `POST` });
    expect(readSessionProof(headersOf(asked.mock.calls[1]![1])[SESSION_PROOF_HEADER])?.at).toBeGreaterThan(Date.now() - 5000);
});

it(`keeps a local folder's sidecar session without asking it for a daemon session`, async () => {
    stubGlobal(`window`, {
        __INTENTIC_LOCAL__: { daemonUrl: `http://127.0.0.1:1`, token: `local`, id: `folder`, name: `Folder`, path: `/folder` },
    });
    const asked = jest.fn();
    stubGlobal(`fetch`, asked);
    const { adoptSession, getSessionToken } = (await load()).useSandboxSession();
    const target = { sandboxId: `local-folder`, base: `http://127.0.0.1:1`, connectToken: undefined };
    adoptSession(`local-folder`, { token: `local`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` });
    expect(await getSessionToken(target)).toEqual({ token: `local`, kind: `session` });
    await new Promise((resolve) => setTimeout(resolve));
    expect(asked).not.toHaveBeenCalled();
});

it(`keeps the folder being left off the session exchange after the window takes another folder`, async () => {
    stubGlobal(`window`, {
        __INTENTIC_LOCAL__: { daemonUrl: `http://127.0.0.1:1`, token: `first`, id: `first`, name: `First`, path: `/first` },
    });
    const asked = jest.fn();
    stubGlobal(`fetch`, asked);
    const { adoptSession, getSessionToken } = (await load()).useSandboxSession();
    const first = { sandboxId: `local-first`, base: `http://127.0.0.1:1`, connectToken: undefined };
    const second = { sandboxId: `local-second`, base: `http://127.0.0.1:1`, connectToken: undefined };
    adoptSession(first.sandboxId, { token: `first`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` });
    adoptSession(second.sandboxId, { token: `second`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` });
    expect(await getSessionToken(first)).toEqual({ token: `first`, kind: `session` });
    window.__INTENTIC_LOCAL__ = { daemonUrl: second.base, token: `second`, id: `second`, name: `Second`, path: `/second` };
    expect(await getSessionToken(first)).toEqual({ token: `first`, kind: `session` });
    expect(await getSessionToken(second)).toEqual({ token: `second`, kind: `session` });
    await new Promise((resolve) => setTimeout(resolve));
    expect(asked).not.toHaveBeenCalled();
});

it(`asks a daemon from before keys once, and goes on with the plain session it answers`, async () => {
    const asked = jest.fn(async () => answer({ token: `plain-again`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` }));
    stubGlobal(`fetch`, asked);
    const { adoptSession, getSessionToken } = (await load()).useSandboxSession();
    adoptSession(`sb-1`, { token: `plain`, expiresAt: Date.now() + 30 * DAY_MS, email: `o@x.com` });
    await getSessionToken(TARGET);
    await waitFor(() => expect(stored().token).toBe(`plain-again`));
    for (let call = 0; call < 3; call += 1) {
        expect(await getSessionToken(TARGET)).toEqual({ token: `plain-again`, kind: `session`, bound: undefined });
    }
    expect(asked).toHaveBeenCalledTimes(1);
});

it(`signs again by the daemon's clock where this one's is wrong, and asks nobody to sign in`, async () => {
    await deviceSignerFor(`sb-1`);
    const ahead = 2 * 60 * 60 * 1000;
    const asked = jest.fn(async (_url: string, init: RequestInit) => {
        const at = readSessionProof(headersOf(init)[SESSION_PROOF_HEADER])?.at ?? 0;
        return Math.abs(at - (Date.now() + ahead)) < 5000
            ? answer({ ok: true })
            : answer({ error: `unauthorized`, reason: SESSION_PROOF_REFUSED, now: Date.now() + ahead }, 401);
    });
    stubGlobal(`fetch`, asked);
    const bearer = { token: `bound`, kind: `session`, bound: true } as const;
    expect((await fetchAs(TARGET, bearer, `/x`, {})).status).toBe(200);
    expect(asked).toHaveBeenCalledTimes(2);
    // Known from then on.
    expect((await fetchAs(TARGET, bearer, `/x`, {})).status).toBe(200);
    expect(asked).toHaveBeenCalledTimes(3);
});

it(`sends a bound session this browser has lost the key to once, to be refused and replaced`, async () => {
    const asked = jest.fn(async () => answer({ error: `unauthorized`, reason: SESSION_PROOF_REFUSED, now: Date.now() }, 401));
    stubGlobal(`fetch`, asked);
    const elsewhere = { ...TARGET, sandboxId: `sb-lost` };
    expect((await fetchAs(elsewhere, { token: `bound`, kind: `session`, bound: true }, `/x`, {})).status).toBe(401);
    expect(asked).toHaveBeenCalledTimes(1);
});
