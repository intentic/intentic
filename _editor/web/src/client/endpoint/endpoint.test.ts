import { localDaemonUrlInsecure } from "@intentic/sandbox-run";
import {
    candidatesFor,
    certifiedLoopbackUrl,
    couldBeOnThisMachine,
    healthAnswers,
    PLAIN_HTTP_REPROBE_FLOOR_MS,
    plainHttpStandsMs,
    probeEndpoint,
    PROMOTION_INTERVAL_MS,
    sandboxIdOf,
    selectEndpoint,
    settledEndpoint,
    UNANSWERED_RETRY_MS,
    shortcutFailedAlone,
} from "./endpoint";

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

it(`accepts a loopback candidate only when the daemon behind it names THIS sandbox`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const local = { kind: `local` as const, base: certifiedLoopbackUrl(id, CERT_HOST)! };

    expect(
        await probeEndpoint(
            local,
            id,
            jest.fn(async () => health(id)),
        ),
    ).toBe(true);
    expect(
        await probeEndpoint(
            local,
            id,
            jest.fn(async () => health(`0123456789ab`)),
        ),
    ).toBe(false);
    expect(
        await probeEndpoint(
            local,
            id,
            jest.fn(async () => health(undefined)),
        ),
    ).toBe(false);
    expect(
        await probeEndpoint(
            local,
            id,
            jest.fn(async () => new Response(`<html>`, { status: 200 })),
        ),
    ).toBe(false);
    expect(
        await probeEndpoint(
            local,
            id,
            jest.fn(async () => new Response(``, { status: 502 })),
        ),
    ).toBe(false);
});

it(`treats every way a loopback call can be refused as the same instruction: use the tunnel`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const local = { kind: `local` as const, base: certifiedLoopbackUrl(id, CERT_HOST)! };
    // Models Safari's mixed-content refusal, a declined LNA prompt, and nothing listening: all reject the fetch the
    // same way.
    const refused = jest.fn(async () => {
        throw new TypeError(`Failed to fetch`);
    });
    expect(await probeEndpoint(local, id, refused)).toBe(false);
});

it(`qualifies the tunnel too, now that something ranks below it`, async () => {
    const id = await sandboxIdOf(TOKEN);
    const tunnel = { kind: `public` as const, base: TUNNEL };
    const answering = jest.fn(async () => health(id));
    expect(await probeEndpoint(tunnel, id, answering)).toBe(true);
    expect(answering).toHaveBeenCalledWith(`${TUNNEL}/health`, expect.anything());

    const offline = jest.fn(async () => {
        throw new TypeError(`Failed to fetch`);
    });
    expect(await probeEndpoint(tunnel, id, offline)).toBe(false);
});

// A member holds no connect token, so no id to expect: whether a sandbox answers at the address at all is the question
// they can still ask before a sign-in is raised for a machine that may be off.
it(`asks only whether a sandbox answers, when there is no id to expect`, async () => {
    expect(await healthAnswers(TUNNEL, undefined, 1000, jest.fn(async () => health(`whoever`)))).toBe(true);
    expect(await healthAnswers(TUNNEL, undefined, 1000, jest.fn(async () => new Response(``, { status: 502 })))).toBe(false);
    const offline = jest.fn(async () => {
        throw new TypeError(`Failed to fetch`);
    });
    expect(await healthAnswers(TUNNEL, undefined, 1000, offline)).toBe(false);
});

it(`takes the tunnel on trust when nothing ranks below it`, async () => {
    const fetchMock = jest.fn();
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, hosted: { state: `started` } }, fetchMock)).toEqual({
        kind: `public`,
        base: TUNNEL,
    });
    expect(fetchMock).not.toHaveBeenCalled();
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

    // Certificate lookup fails but everything else answers: falls to the tunnel, not the plain loopback.
    const noCertificate = jest.fn(async (input: string | URL | Request) => {
        if (String(input).startsWith(certifiedLoopbackUrl(id, CERT_HOST)!)) {
            throw new TypeError(`Failed to fetch`);
        }
        return health(id);
    });
    expect(await selectEndpoint({ daemonUrl: TUNNEL, token: TOKEN, ...anywhere }, noCertificate)).toEqual({ kind: `public`, base: TUNNEL });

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

it(`ages a plain-HTTP answer out after the time its rung gives it`, () => {
    const now = 1_000_000;
    const plain = { kind: `local-insecure` as const, base: TUNNEL };
    for (const stands of [5_000, 10_000, 20_000, 40_000, 60_000]) {
        expect(settledEndpoint(plain, now - stands + 1, now, stands)).toBe(true);
        expect(settledEndpoint(plain, now - stands, now, stands)).toBe(false);
    }
});

it(`treats an undated answer as fresh rather than expired`, () => {
    expect(settledEndpoint({ kind: `local-insecure`, base: TUNNEL }, undefined, 1_000_000)).toBe(true);
});

it(`has nothing to say about a sandbox with no answer yet: that is the probe's job`, () => {
    expect(settledEndpoint(undefined, undefined, 1_000_000)).toBe(false);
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
