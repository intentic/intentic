import { localDaemonUrlInsecure } from "@intentic/sandbox-run";
import { candidatesFor, certifiedLoopbackUrl, couldBeOnThisMachine, PLAIN_HTTP_REPROBE_FLOOR_MS, plainHttpStandsMs, probeEndpoint, PROMOTION_INTERVAL_MS, sandboxIdOf, selectEndpoint, provisionalStandsMs, settledEndpoint, TUNNEL_HERE_INTERVAL_MS, UNANSWERED_RETRY_MS, shortcutFailedAlone } from "./endpoint";

const TUNNEL = `https://sandbox-abc.example.com`;
const TOKEN = `connect-token`;
// Deliberately under a different zone than the sandbox's own, since the platform's name need not match it.
const CERT_HOST = `abc123def456.local.example.com`;

// Self-hosted lane: no machine record, so it might be a loopback hop away.
const anywhere = { hosted: null, localHostname: CERT_HOST };

it(`never offers the loopback shortcut on a phone, which no sandbox runs on`, () => {
    const android = `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36`;
    const iphone = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`;
    const linuxApp = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15`;
    expect(couldBeOnThisMachine(anywhere, android)).toBe(false);
    expect(couldBeOnThisMachine(anywhere, iphone)).toBe(false);
    expect(couldBeOnThisMachine(anywhere, linuxApp)).toBe(true);
});

// Mocks GET /health; `id` undefined models a daemon too old to name itself.
const health = (id: string | undefined): Response =>
    new Response(JSON.stringify({ ok: true, sandboxId: id }), { status: 200, headers: { "content-type": `application/json` } });

it(`derives the sandbox id from the connect TOKEN, matching what the container published under`, async () => {
    const id = await sandboxIdOf(TOKEN);
    expect(id).toHaveLength(12);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(await sandboxIdOf(TOKEN)).toBe(id);
    expect(await sandboxIdOf(`other`)).not.toBe(id);
});

it(`ranks by multiplexing, not by distance: the HTTP/1.1 address is last`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const withToken = await candidatesFor({ daemonUrl: TUNNEL, token: TOKEN, ...anywhere });
    expect(withToken.map((candidate) => candidate.kind)).toEqual([`local`, `public`, `local-insecure`]);
    expect(withToken[0]?.base).toBe(certifiedLoopbackUrl(id, CERT_HOST));
    expect(withToken[1]?.base).toBe(TUNNEL);
    expect(withToken[2]?.base).toBe(localDaemonUrlInsecure(id));
    expect(new URL(withToken[0]!.base).hostname).toBe(CERT_HOST);
    expect(new URL(withToken[0]!.base).port).toBe(new URL(withToken[2]!.base).port);

    expect(await candidatesFor({ daemonUrl: TUNNEL, token: undefined, ...anywhere })).toEqual([{ kind: `public`, base: TUNNEL }]);
});

// A sandbox opened directly while the platform is down has no token on its row: the id this device remembered for it
// (deviceDirectory.ts `localId`) stands in, so this computer is still tried before the tunnel.
it(`dials this computer by the remembered loopback id when the row has no token, and the token's own id wins`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const remembered = await candidatesFor({ daemonUrl: TUNNEL, token: undefined, localId: id, ...anywhere });
    const secure = certifiedLoopbackUrl(id, CERT_HOST) ?? `no certified address`;
    expect(remembered).toEqual([
        { kind: `local`, base: secure },
        { kind: `public`, base: TUNNEL },
        { kind: `local-insecure`, base: localDaemonUrlInsecure(id) },
    ]);
    const tokenWins = await candidatesFor({ daemonUrl: TUNNEL, token: TOKEN, localId: `000000000000`, ...anywhere });
    expect(tokenWins[2]?.base).toBe(localDaemonUrlInsecure(id));
    // A machine we run is never this computer, remembered id or not.
    expect(await candidatesFor({ daemonUrl: TUNNEL, token: undefined, localId: id, hosted: { state: `started` } })).toEqual([{ kind: `public`, base: TUNNEL }]);
});

it(`takes a remembered loopback address only when the daemon behind it names the remembered sandbox`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const plain = localDaemonUrlInsecure(id);
    const someoneElse = async (input: RequestInfo | URL): Promise<Response> => (String(input).startsWith(plain) ? health(`ffffffffffff`) : new Response(``, { status: 502 }));
    const itself = async (input: RequestInfo | URL): Promise<Response> => (String(input).startsWith(plain) ? health(id) : new Response(``, { status: 502 }));
    const sandbox = { daemonUrl: TUNNEL, token: undefined, localId: id, hosted: null, localHostname: null };
    expect(await selectEndpoint(sandbox, someoneElse)).toEqual({ kind: `public`, base: TUNNEL, unanswered: true });
    expect(await selectEndpoint(sandbox, itself)).toEqual({ kind: `local-insecure`, base: plain });
});

it(`offers no loopback candidate for a machine the platform put somewhere this browser is not`, async () => {
    // Platform-hosted machine (`hosted: { state: "started" }`), which can never be a loopback hop away.
    const hosted = await candidatesFor({ daemonUrl: TUNNEL, token: TOKEN, hosted: { state: `started` } });
    expect(hosted).toEqual([{ kind: `public`, base: TUNNEL }]);

    expect(couldBeOnThisMachine(anywhere)).toBe(true);
    expect(couldBeOnThisMachine({ hosted: { state: `started` } })).toBe(false);
});

it(`never reaches for the machine when the sandbox cannot be on it`, async () => {
    const fetchMock = jest.fn();
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, hosted: { state: `started` } }, fetchMock)).toEqual({
        kind: `public`,
        base: TUNNEL,
    });
    expect(fetchMock).not.toHaveBeenCalled();
});

it(`drops the certified candidate when the platform reports no loopback name`, async () => {
    // `localHostname: null` means the platform reports no certified shortcut; a normal state, not a failure.
    const candidates = await candidatesFor({ daemonUrl: TUNNEL, token: TOKEN, hosted: null, localHostname: null });
    expect(candidates.map((candidate) => candidate.kind)).toEqual([`public`, `local-insecure`]);

    // Missing `localHostname` (older platform) is treated the same as null.
    const legacy = await candidatesFor({ daemonUrl: TUNNEL, token: TOKEN, hosted: null });
    expect(legacy.map((candidate) => candidate.kind)).toEqual([`public`, `local-insecure`]);
});

it(`selects the shortcut when it answers as us, and always resolves to something dialable`, async () => {
    const id = await sandboxIdOf(TOKEN);
    expect(
        await selectEndpoint(
            { daemonUrl: TUNNEL, token: TOKEN, ...anywhere },
            jest.fn(async () => health(id)),
        ),
    ).toEqual({
        kind: `local`,
        base: certifiedLoopbackUrl(id, CERT_HOST)!,
    });

    // Certificate lookup fails but everything else answers: falls to the tunnel, not the plain loopback, which says that
    // the sandbox runs here all the same.
    const noCertificate = jest.fn(async (input: string | URL | Request) => {
        if (String(input).startsWith(certifiedLoopbackUrl(id, CERT_HOST)!)) {
            throw new TypeError(`Failed to fetch`);
        }
        return health(id);
    });
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, ...anywhere }, noCertificate)).toEqual({ kind: `public`, base: TUNNEL, here: `uncertified` });
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, hosted: null, localHostname: null }, noCertificate)).toEqual({
        kind: `public`,
        base: TUNNEL,
        here: `unnamed`,
    });

    // The tunnel alone answers: a sandbox on some other computer.
    const elsewhere = jest.fn(async (input: string | URL | Request) => {
        if (!String(input).startsWith(TUNNEL)) {
            throw new TypeError(`Failed to fetch`);
        }
        return health(id);
    });
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, ...anywhere }, elsewhere)).toEqual({ kind: `public`, base: TUNNEL });

    // Only the plain loopback address answers: models being offline, which is what plain http exists for.
    const offline = jest.fn(async (input: string | URL | Request) => {
        if (!String(input).startsWith(localDaemonUrlInsecure(id))) {
            throw new TypeError(`Failed to fetch`);
        }
        return health(id);
    });
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, ...anywhere }, offline)).toEqual({
        kind: `local-insecure`,
        base: localDaemonUrlInsecure(id),
    });

    expect(
        await selectEndpoint(
            { daemonUrl: TUNNEL, token: TOKEN, ...anywhere },
            jest.fn(async () => {
                throw new TypeError(`Failed to fetch`);
            }),
        ),
    ).toEqual({ kind: `public`, base: TUNNEL, unanswered: true });
});

it(`asks again soon when it settled on the tunnel only because nothing answered`, () => {
    const now = 1_000_000;
    const fallback = { kind: `public` as const, base: TUNNEL, unanswered: true as const };
    expect(settledEndpoint(fallback, now - 1, now)).toBe(true);
    expect(settledEndpoint(fallback, now - UNANSWERED_RETRY_MS - 1, now)).toBe(false);
    // The tunnel that answered its probe stays chosen.
    expect(settledEndpoint({ kind: `public`, base: TUNNEL }, now - UNANSWERED_RETRY_MS - 1, now)).toBe(true);
});

it(`keeps the tunnel and the certified shortcut for good, and only ages out the plain one`, () => {
    const now = 1_000_000;
    const stale = now - PROMOTION_INTERVAL_MS - 1;
    for (const kind of [`public`, `local`] as const) {
        expect(settledEndpoint({ kind, base: TUNNEL }, stale, now)).toBe(true);
        expect(settledEndpoint({ kind, base: TUNNEL }, stale, now, PLAIN_HTTP_REPROBE_FLOOR_MS)).toBe(true);
    }
    expect(settledEndpoint({ kind: `local-insecure`, base: TUNNEL }, stale, now)).toBe(false);
    expect(settledEndpoint({ kind: `local-insecure`, base: TUNNEL }, now - 1, now)).toBe(true);
});

it(`asks the tunnel to a sandbox that runs here again while its certificate is to come, ever more rarely`, () => {
    // 2026-12-27: a PC's own sandbox opened 16 s before its certificate came was reached through the tunnel for the page's
    // life, and its reader taken for someone at another computer.
    const now = 1_000_000;
    const [soon, never] = [{ kind: `public`, base: TUNNEL, here: `uncertified` } as const, { kind: `public`, base: TUNNEL, here: `unnamed` } as const];
    expect(provisionalStandsMs(soon, 1)).toBe(PLAIN_HTTP_REPROBE_FLOOR_MS);
    expect(provisionalStandsMs(soon, 99)).toBe(TUNNEL_HERE_INTERVAL_MS);
    expect(settledEndpoint(soon, now - PLAIN_HTTP_REPROBE_FLOOR_MS, now, provisionalStandsMs(soon, 1))).toBe(false);
    expect(settledEndpoint(soon, now - 1, now, provisionalStandsMs(soon, 1))).toBe(true);
    // Nothing better is to come.
    expect(settledEndpoint(never, now - TUNNEL_HERE_INTERVAL_MS, now, PLAIN_HTTP_REPROBE_FLOOR_MS)).toBe(true);
});

it(`asks about plain HTTP again on a ladder that starts at 5 s and stops climbing at a minute`, () => {
    // 2026-12-15: a browser that fell to plain HTTP while the tunnel flapped sat on six connections for a minute at a time
    // after the tunnel was back. The first probes come fast, and a route that keeps answering only on plain HTTP is
    // asked no more than once a minute.
    expect([1, 2, 3, 4, 5, 6, 20].map(plainHttpStandsMs)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    expect(plainHttpStandsMs(1)).toBe(PLAIN_HTTP_REPROBE_FLOOR_MS);
    expect(plainHttpStandsMs(99)).toBe(PROMOTION_INTERVAL_MS);
    // No probe yet counted reads as the first rung, never shorter.
    expect(plainHttpStandsMs(0)).toBe(PLAIN_HTTP_REPROBE_FLOOR_MS);
});

it(`blames the shortcut only when the tunnel answers and the shortcut does not: a busy daemon answers neither`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const local = { kind: `local` as const, base: certifiedLoopbackUrl(id, CERT_HOST) as string };
    // Each lane answers or hangs up on its own base, so the four combinations are one fetch fake apiece.
    const lanes = (shortcut: boolean, tunnel: boolean) =>
        jest.fn(async (input: RequestInfo | URL) => {
            const up = new URL(String(input)).origin === new URL(TUNNEL).origin ? tunnel : shortcut;
            if (!up) {
                throw new TypeError(`Failed to fetch`);
            }
            return health(id);
        });
    expect(await shortcutFailedAlone(local, TUNNEL, id, lanes(false, true))).toBe(true);
    expect(await shortcutFailedAlone(local, TUNNEL, id, lanes(false, false))).toBe(false);
    expect(await shortcutFailedAlone(local, TUNNEL, id, lanes(true, true))).toBe(false);
    expect(await shortcutFailedAlone(local, TUNNEL, id, lanes(true, false))).toBe(false);
});

it(`accepts a loopback candidate only when the daemon behind it names THIS sandbox`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const local = { kind: `local` as const, base: certifiedLoopbackUrl(id, CERT_HOST)! };
    const answers = (answer: () => Response): Promise<boolean> => probeEndpoint(local, id, async () => answer());
    expect(await answers(() => health(id))).toBe(true);
    for (const wrong of [health(`0123456789ab`), health(undefined), new Response(`<html>`), new Response(``, { status: 502 })]) {
        expect(await answers(() => wrong)).toBe(false);
    }
    // Safari's mixed-content refusal, a declined local-network prompt and nothing listening all reject the same way.
    expect(await probeEndpoint(local, id, () => Promise.reject(new TypeError(`Failed to fetch`)))).toBe(false);
});
