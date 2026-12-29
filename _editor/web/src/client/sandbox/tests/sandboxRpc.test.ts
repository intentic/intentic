import { resetSandboxScope } from "@intentic/extension-api";
import { REQUEST_ID_HEADER, UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { SANDBOX_ROUTE_NAMES, sandboxRouteFingerprints, sandboxRoutePrints } from "@intentic/sandbox-contract";
import { RoleConflictSchema } from "@intentic/sandbox-contract/schemas/roles";
import { staleRefusal } from "@intentic/sandbox-contract/schemas/revisions";
import { ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { SETTLES, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { initialConnection } from "../connection";
import { readFailure, setDaemonRoutes, setDaemonRoutesFor } from "../useDaemonRoutes";
import { SandboxHttpError } from "../sandboxHttpError";
import { ref } from "vue";

const authState = {
    token: `session-token` as string | undefined,
    rejected: [] as string[],
    // What each ask for a credential said about who is waiting, and which box it was for.
    asked: [] as { base: string; background: boolean | undefined }[],
};
jest.doMock("../../session/sandboxSession", () => ({
    useSandboxSession: () => ({
        // A bearer names which credential it is, so a 401 can be attributed without re-reading storage.
        getSessionToken: async (target: { base: string }, options?: { background?: boolean }) => {
            authState.asked.push({ base: target.base, background: options?.background });
            return authState.token === undefined ? undefined : { token: authState.token, kind: `session` };
        },
        rejectSessionToken: (_target: unknown, bearer: { token: string }) => {
            authState.rejected.push(bearer.token);
            authState.token = `replacement-token`;
        },
    }),
}));
// The real useEndpoint runs on this mock: with no loopback resolved, daemonBase falls through to daemonUrl.
// Refs, not plain holders, because `daemonBase` is a computed built once at useEndpoint's load: the last case
// unaddresses the sandbox in place, a jest.mock being file-wide and permanent. `s2` is another box this browser
// knows, reached through its own address and connect token.
const sandbox = {
    active: ref<{ token: string } | undefined>({ token: `connect` }),
    activeSandboxId: ref<string | undefined>(`s1`),
    daemonUrl: ref<string | undefined>(`https://daemon.test`),
    sandboxes: ref([{ id: `s2`, daemonUrl: `https://other.test`, token: `other-connect`, tier: `collaborator`, hosted: null }]),
};
jest.doMock("../useSandbox", () => ({ useSandbox: () => sandbox }));

const { sandboxRpc, gatedSandboxRpc } = await import("../sandboxRpc");
const { connection } = await import("../wake/sandboxAway");
const { SandboxUnaddressedError } = await import("../sandboxAuthFetch");

// The daemon serves /events as an oRPC event iterator over text/event-stream; this reproduces that exact wire
// shape so the typed client's own decoding is what's under test.
const eventStream = (frames: readonly unknown[]): Response =>
    new Response(frames.map((frame) => `event: message\ndata: ${JSON.stringify(frame)}\n\n`).join(``), {
        status: 200,
        headers: { "content-type": `text/event-stream` },
    });

afterEach(() => unstubAllGlobals());

it(`tells a caller who asks of every chunk a stream brings, the keep-alives its frames never show`, async () => {
    // oRPC's keep-alive is an SSE comment: bytes on the wire, swallowed by the event iterator.
    const body = `: \n\nevent: message\ndata: ${JSON.stringify({ kind: `heartbeat` })}\n\n: \n\n`;
    stubGlobal(
        `fetch`,
        jest.fn(async () => {
            const encoder = new TextEncoder();
            const chunks = body.split(/(?<=\n\n)/u).map((part) => encoder.encode(part));
            const stream = new ReadableStream<Uint8Array>({
                start: (controller) => {
                    for (const chunk of chunks) {
                        controller.enqueue(chunk);
                    }
                    controller.close();
                },
            });
            return new Response(stream, { status: 200, headers: { "content-type": `text/event-stream` } });
        }),
    );
    let heard = 0;
    const frames: string[] = [];
    for await (const frame of await sandboxRpc.system.events({ clientId: `c1` }, { context: { heard: () => (heard += 1) } })) {
        frames.push(frame.kind);
    }
    expect(frames).toEqual([`heartbeat`]);
    expect(heard).toBe(3);
});

it(`sends the session bearer and the TOFU connect token on the stream request`, async () => {
    authState.token = `session-token`;
    authState.rejected = [];
    const fetchMock = jest.fn(async (_request: Request) => eventStream([{ kind: `heartbeat` }]));
    stubGlobal(`fetch`, fetchMock);
    // One pull is all it takes: what this asserts on is the request that goes out, not the frames that come back.
    await (await sandboxRpc.system.events({ clientId: `c1` }))[Symbol.asyncIterator]().next();
    const request = fetchMock.mock.calls[0]![0];
    expect(request.headers.get(`authorization`)).toBe(`Bearer session-token`);
    expect(request.headers.get(`x-intentic-connect`)).toBe(`connect`);
    expect(request.url).toContain(`https://daemon.test/events`);
    // clientId must survive as a query param on this route; a typed client could otherwise drop it.
    expect(new URL(request.url).searchParams.get(`clientId`)).toBe(`c1`);
});

it(`invalidates and retries exactly once when daemon middleware rejects a session`, async () => {
    authState.token = `session-token`;
    authState.rejected = [];
    const fetchMock = jest
        .fn<(request: Request) => Promise<Response>>()
        .mockResolvedValueOnce(
            new Response(JSON.stringify({ error: `unauthorized` }), { status: 401, headers: { "content-type": `application/json` } }),
        )
        .mockResolvedValueOnce(eventStream([{ kind: `heartbeat` }]));
    stubGlobal(`fetch`, fetchMock);

    await (await sandboxRpc.system.events({ clientId: `c1` }))[Symbol.asyncIterator]().next();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0].headers.get(`authorization`)).toBe(`Bearer session-token`);
    expect(fetchMock.mock.calls[1]?.[0].headers.get(`authorization`)).toBe(`Bearer replacement-token`);
    expect(authState.rejected).toEqual([`session-token`]);
});

const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": `application/json` } });

it(`refuses an answer its output schema cannot read, as the version drift it is`, async () => {
    stubGlobal(`fetch`, jest.fn(async () => json(200, { skills: `not a list` })));
    const failure = await sandboxRpc.settings.get().catch((error: unknown) => error);
    expect(readFailure(failure)).toStartWith(`This sandbox answered in a shape this app doesn't expect.`);
});

// A refusal the contract declares carries a record (a stale write's current copy, schemas/revisions.ts): kept whole, for
// the caller that declared it to parse.
it(`keeps what a declared refusal carries beside its words`, async () => {
    const current = { id: `work`, capabilities: [], revision: `r2` };
    stubGlobal(
        `fetch`,
        jest.fn(async () =>
            json(409, { defined: true, code: `CONFLICT`, status: 409, message: `this role changed since it was read`, data: { reason: `stale`, current } }),
        ),
    );
    const failure = await sandboxRpc.roles.save({ id: `work`, capabilities: [], revision: `r1` }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SandboxHttpError);
    expect(failure).toMatchObject({ status: 409, message: `this role changed since it was read`, data: { reason: `stale`, current } });
    expect(staleRefusal(RoleConflictSchema).parse(failure).data.current).toEqual(current);
});

// An extension calls through its own gated client (extension-host/apiImpl.ts), and reads what comes back as the app does.
it(`gives an extension's gated client the app's reading of an answer and a refusal`, async () => {
    stubGlobal(
        `fetch`,
        jest
            .fn<(request: Request) => Promise<Response>>()
            .mockResolvedValueOnce(json(200, {}))
            .mockResolvedValueOnce(json(409, { message: `This agent is running a turn.` })),
    );
    const gated = gatedSandboxRpc(() => undefined);
    expect(await gated.settings.get()).toEqual(ServedSettingsSchema.parse({}));
    const failure = await gated.settings.get().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SandboxHttpError);
    expect(failure).toMatchObject({ status: 409, message: `This agent is running a turn.` });
});

it(`refuses an extension's undeclared call at its gate, before anything is sent`, async () => {
    const fetchMock = jest.fn(async () => json(200, {}));
    stubGlobal(`fetch`, fetchMock);
    const gated = gatedSandboxRpc((procedure) => {
        throw new Error(`${procedure.join(`.`)} is not declared`);
    });
    expect(await gated.settings.get().catch((error: unknown) => (error as Error).message)).toBe(`settings.get is not declared`);
    expect(fetchMock.mock.calls).toEqual([]);
});

// A compiled-in extension runs on a sandbox whose image predates it, and its badge timer asked the older daemon for a
// route it never had on every tick: a 404 in the daemon's log each time (the compatibility tier against 1.344.0, run
// 39328287293). The hello already said so, so the call is refused as that 404 before it goes.
it(`refuses an extension's call to a procedure the daemon never advertised, before anything is sent`, async () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `vpn.list`));
    const fetchMock = jest.fn(async () => json(200, { items: [] }));
    stubGlobal(`fetch`, fetchMock);
    const gated = gatedSandboxRpc(() => undefined);
    const failure = await gated.vpn.list().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SandboxHttpError);
    expect(failure).toMatchObject({ status: 404, message: expect.stringMatching(/^This sandbox is too old for this part of the app \(VPN: vpn\.list\)\./u) });
    expect(fetchMock.mock.calls).toEqual([]);
    resetSandboxScope();
});

it(`reads a hand-written route's { error } the same way, and a wordless refusal by its status`, async () => {
    stubGlobal(
        `fetch`,
        jest
            .fn<(request: Request) => Promise<Response>>()
            .mockResolvedValueOnce(json(403, { error: `not a member` }))
            .mockResolvedValueOnce(new Response(`<html>bad gateway</html>`, { status: 502, headers: { "content-type": `text/html` } })),
    );
    expect(await sandboxRpc.settings.get().catch((error: unknown) => error)).toMatchObject({ status: 403, message: `not a member` });
    expect(await sandboxRpc.settings.get().catch((error: unknown) => error)).toMatchObject({ status: 502, message: `Request failed (502).` });
});

// The daemon's "maintainer access required" names a tier nobody chose a word for; wherever a refusal's message is drawn
// (an extension's view, a toast, a notice's detail) it says the person's access in the app's words instead.
it(`says an access refusal in the app's words, and keeps what the daemon said beside it`, async () => {
    stubGlobal(`fetch`, jest.fn(async () => json(403, { error: `maintainer access required`, floor: `maintainer`, reason: `floor` })));
    expect(await sandboxRpc.settings.get().catch((error: unknown) => error)).toMatchObject({
        status: 403,
        message: `You can look around. Only maintainers can change things here.`,
        said: { error: `maintainer access required`, floor: `maintainer`, reason: `floor` },
    });
});

it(`blames the sandbox's image for a 404 on a route its daemon never advertised`, async () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `vpn.list`));
    stubGlobal(`fetch`, jest.fn(async () => json(404, { message: `Not Found` })));
    const failure = await sandboxRpc.vpn.list().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 404 });
    expect((failure as Error).message).toStartWith(`This sandbox is too old for this part of the app (VPN: vpn.list).`);
    resetSandboxScope();
});

// The refusal that read as drift: a fresh session's title past the cap, which every daemon refuses whatever its build,
// and whose field the words now name ahead of the drift that had stood in for them.
it(`names the fields a schema refused, ahead of any drift`, async () => {
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES], { ...sandboxRouteFingerprints(), "agent.run": `different` });
    const refused = {
        defined: false,
        code: `BAD_REQUEST`,
        status: 400,
        message: `Input validation failed`,
        data: { issues: [{ code: `too_big`, path: [`title`], message: `Too big: expected string to have <=80 characters` }] },
    };
    stubGlobal(`fetch`, jest.fn(async () => json(400, refused)));
    const failure = await sandboxRpc.agent.run({ prompt: `/code-review`, conversationId: `brave-otter-ab12` }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 400, said: { message: `Input validation failed (title: Too big: expected string to have <=80 characters)` } });
    expect(failure).toMatchObject({
        message: expect.stringMatching(
            /^Input validation failed \(title: Too big: expected string to have <=80 characters\)\. This sandbox answers this part of the app \(Running a turn: agent\.run\)/u,
        ),
    });

    setDaemonRoutes([...SANDBOX_ROUTE_NAMES], { ...sandboxRouteFingerprints() });
    const level = await sandboxRpc.agent.run({ prompt: `/code-review`, conversationId: `brave-otter-ab12` }).catch((error: unknown) => error);
    expect(level).toMatchObject({ message: `Input validation failed (title: Too big: expected string to have <=80 characters)` });
    resetSandboxScope();
});

it(`aims a call at another sandbox by id, through that box's address and connect token`, async () => {
    const fetchMock = jest.fn(async (_request: Request) => json(200, {}));
    stubGlobal(`fetch`, fetchMock);
    await sandboxRpc.settings.get(undefined, { context: { at: `s2` } });
    const request = fetchMock.mock.calls[0]![0];
    expect(request.url).toBe(`https://other.test/settings`);
    expect(request.headers.get(`x-intentic-connect`)).toBe(`other-connect`);
});

it(`keeps another box's refusal in its own words, since this daemon's routes say nothing about it`, async () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `vpn.list`));
    stubGlobal(`fetch`, jest.fn(async () => json(404, { message: `Not Found` })));
    expect(await sandboxRpc.vpn.list(undefined, { context: { at: `s2` } }).catch((error: unknown) => error)).toMatchObject({
        status: 404,
        message: `Not Found`,
    });
    resetSandboxScope();
});

// A run's record named on the request doing its work (operationRun.ts `report.undertaking`), from the app's own client
// and an extension's alike, which hands it in a context its own types know nothing of (extension-api `recordedCall`).
it(`names a run's record on the call that does its work, and on no other`, async () => {
    const fetchMock = jest.fn(async (_request: Request) => json(200, {}));
    stubGlobal(`fetch`, fetchMock);
    await sandboxRpc.settings.get(undefined, { context: { undertaking: `lease-1` } });
    const recorded = { context: { undertaking: `lease-2` } };
    await gatedSandboxRpc(() => undefined).settings.get(undefined, recorded);
    await sandboxRpc.settings.get(undefined, { context: { undertaking: undefined } });
    await sandboxRpc.settings.get();
    expect(fetchMock.mock.calls.map(([request]) => request.headers.get(UNDERTAKING_HEADER))).toEqual([`lease-1`, `lease-2`, null, null]);
    resetSandboxScope();
});

// A scope of the active sandbox names its id (scope/sandboxScopeOf.ts): the same call as one naming none, so its refusal
// gets this daemon's reading and it carries the correlation header.
it(`treats a call aimed at the active sandbox by its id as a call to it`, async () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `vpn.list`));
    const fetchMock = jest.fn(async (_request: Request) => json(404, { message: `Not Found` }));
    stubGlobal(`fetch`, fetchMock);
    const refused = await sandboxRpc.vpn.list(undefined, { context: { at: `s1` } }).catch((error: unknown) => error);
    const request = fetchMock.mock.calls[0]![0];
    expect(request.url).toBe(`https://daemon.test/vpn`);
    expect(request.headers.get(REQUEST_ID_HEADER)).toEqual(expect.stringMatching(/\S/));
    expect(refused).toMatchObject({ status: 404, message: expect.stringMatching(/^This sandbox is too old for this part of the app \(VPN: vpn\.list\)\./u) });
    resetSandboxScope();
});

it(`asks for a credential quietly on a background call, and fails like an unreachable box without one`, async () => {
    authState.token = `session-token`;
    authState.asked = [];
    stubGlobal(`fetch`, jest.fn(async () => json(200, {})));
    await sandboxRpc.settings.get(undefined, { context: { at: `s2`, background: true } });
    await sandboxRpc.settings.get();
    expect(authState.asked).toEqual([
        { base: `https://other.test`, background: true },
        { base: `https://daemon.test`, background: false },
    ]);
    authState.token = undefined;
    await expect(sandboxRpc.settings.get(undefined, { context: { at: `s2`, background: true } })).rejects.toThrow(
        `This browser holds no session for that sandbox yet.`,
    );
    authState.token = `session-token`;
});

it(`lifts the headers deadline only for a call that says its answer takes as long as its work`, async () => {
    stubGlobal(`fetch`, jest.fn(async () => json(200, {})));
    const timeout = jest.spyOn(AbortSignal, `timeout`);
    await sandboxRpc.settings.get(undefined, { context: { deadline: false } });
    expect(timeout).not.toHaveBeenCalled();
    // A call naming the record whose work it does says so too: the daemon serves it to its end.
    await sandboxRpc.settings.get(undefined, { context: { undertaking: `lease-1` } });
    expect(timeout).not.toHaveBeenCalled();
    await sandboxRpc.settings.get();
    expect(timeout).toHaveBeenCalledWith(45_000);
    timeout.mockRestore();
});

// A path parameter is one segment whatever it holds, so a crafted id cannot reach another route.
it(`encodes a path parameter into its own segment`, async () => {
    const fetchMock = jest.fn(async (_request: Request) => json(200, { ok: true }));
    stubGlobal(`fetch`, fetchMock);
    await sandboxRpc.panels.start({ repo: `../../etc` });
    expect(new URL(fetchMock.mock.calls[0]![0].url).pathname).toBe(`/panels/..%2F..%2Fetc/start`);
});

// A newer daemon than this page is ordinary; a frame of a kind this build has no name for must not end the stream.
it(`hands a streamed frame on unparsed, including a kind this build does not know`, async () => {
    stubGlobal(`fetch`, jest.fn(async () => eventStream([{ kind: `somethingLater`, detail: 1 }, { kind: `heartbeat` }])));
    const received: unknown[] = [];
    for await (const frame of await sandboxRpc.system.events({ clientId: `c1` })) {
        received.push(frame);
    }
    expect(received).toEqual([{ kind: `somethingLater`, detail: 1 }, { kind: `heartbeat` }]);
});

// The daemon has parsed its answer by its own output schema; where its hello says that schema is this build's, the page
// does not do it over. Seen by an answer no daemon of this build could give: parsed it is refused, handed on it is not.
describe(`an answer from a daemon of this very build`, () => {
    const IMPOSSIBLE = { skills: `not a list` };
    // SAFETY: the route is in the contract, so it has a print; a missing one fails every test here.
    const own = sandboxRoutePrints()[`settings.get`] as readonly [string, string];
    const [wire, core] = own;
    const hello = (id: string, given: readonly [string, string] | undefined): void =>
        setDaemonRoutesFor(id, SANDBOX_ROUTE_NAMES, undefined, undefined, given === undefined ? undefined : { prints: { "settings.get": [...given] } });
    const online = (): void => void (connection.value = { ...initialConnection, phase: `online` });
    const asked = async (at?: string): Promise<"parsed" | "handed on"> =>
        await sandboxRpc.settings.get(undefined, { context: { at } }).then(
            (answer) => {
                expect(answer).toEqual(IMPOSSIBLE as never);
                return `handed on`;
            },
            (failure: unknown) => {
                expect(failure).not.toBeInstanceOf(SandboxHttpError);
                return `parsed`;
            },
        );
    // Until this build's own print of the route is there, which the second answer has worked out at idle.
    const untilPrinted = async (): Promise<void> => void (await waitFor(async () => expect(await asked()).toBe(`handed on`), SETTLES));

    beforeEach(() => {
        authState.token = `session-token`;
        stubGlobal(`fetch`, jest.fn(async () => json(200, IMPOSSIBLE)));
        hello(`s1`, own);
        online();
    });
    afterEach(() => {
        connection.value = initialConnection;
        hello(`s1`, undefined);
        hello(`s2`, undefined);
    });

    it(`is parsed until this build's own print of the route is worked out, and handed on as it came from then on`, async () => {
        expect(await asked()).toBe(`parsed`);
        await untilPrinted();
        expect(await asked()).toBe(`handed on`);
        expect(await asked(`s1`)).toBe(`handed on`);
    });

    it.each<[string, () => void]>([
        [`has not said how it prints the route`, () => hello(`s1`, undefined)],
        [`prints what it takes and answers another way`, () => hello(`s1`, [`0000000000000`, core])],
        [`prints the core of it another way`, () => hello(`s1`, [wire, `0000000000000`])],
        [`is not on the line now, and may come back as another build`, () => void (connection.value = { ...initialConnection, phase: `retrying` })],
    ])(`is parsed all the same where the daemon %s`, async (_why, change) => {
        await untilPrinted();
        expect(await asked()).toBe(`handed on`);
        change();
        expect(await asked()).toBe(`parsed`);
    });

    it(`is parsed where it is another sandbox's, whatever that one has said`, async () => {
        hello(`s2`, own);
        await untilPrinted();
        expect(await asked(`s2`)).toBe(`parsed`);
    });

    it(`is parsed where the daemon said hello again while it was on its way`, async () => {
        await untilPrinted();
        stubGlobal(
            `fetch`,
            jest.fn(async () => {
                hello(`s1`, [`0000000000000`, core]);
                return json(200, IMPOSSIBLE);
            }),
        );
        expect(await asked()).toBe(`parsed`);
    });
});

// Last, since it leaves the sandbox unaddressed for good.
it(`names an unaddressed sandbox as its own condition, before any request goes out`, async () => {
    sandbox.active.value = undefined;
    sandbox.activeSandboxId.value = undefined;
    sandbox.daemonUrl.value = undefined;
    const fetchMock = jest.fn();
    stubGlobal(`fetch`, fetchMock);
    await expect(sandboxRpc.system.info()).rejects.toBeInstanceOf(SandboxUnaddressedError);
    expect(fetchMock).not.toHaveBeenCalled();
});
