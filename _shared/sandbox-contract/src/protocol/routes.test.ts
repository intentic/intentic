import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";
import { RAW_JSON_ROUTES } from "./raw/raw-json-routes.js";
import { RAW_ROUTE_NAMES, rawRouteFingerprints, SANDBOX_ROUTE_NAMES, sandboxContract, sandboxRouteFingerprints, sandboxRoutePrints, sandboxRouteSurface } from "../index.js";
import { procedure } from "./route-meta.js";
import { contractRoutes, rawRouteFingerprintsOf, routeNameForRequest, routePrintsOf, routeShapes, routeSurfaceOf, servedRoute, streamOf } from "./routes.js";

const fixture = {
    vpn: {
        list: oc.route({ method: "GET", path: "/vpn" }),
        connect: procedure.meta({ agent: true, control: `never` }).route({ method: "POST", path: "/vpn/{id}/connect" }).meta({ floor: `collaborator` }),
        NOT_A_ROUTE: { hello: true },
    },
    // Sorted by name, `agents.get` precedes `agents.search`, so first-match would read `/agents/search` as an id.
    agents: {
        get: oc.route({ method: "GET", path: "/agents/{id}" }),
        search: oc.route({ method: "GET", path: "/agents/search" }),
    },
    system: {
        killTerminal: oc.route({ method: "DELETE", path: "/system/terminals/{name}" }),
    },
};
const contract = contractRoutes(fixture);

test(`a contract's routes are its procedures by <group>.<route>, sorted, each with its policy merged over its builder's`, () => {
    expect(contract.map((route) => route.name)).toEqual([`agents.get`, `agents.search`, `system.killTerminal`, `vpn.connect`, `vpn.list`]);
    expect(contract.find((route) => route.name === `vpn.connect`)).toEqual({
        name: `vpn.connect`,
        method: `POST`,
        path: `/vpn/{id}/connect`,
        meta: { agent: true, control: `never`, floor: `collaborator` },
    });
});

// What oRPC's router (rou3) dispatches: a spelling it serves must resolve to the route it serves, or a policy keyed on
// the route would not hold at that spelling.
test.each<[string, string | undefined]>([
    [`GET /vpn`, `vpn.list`],
    [`GET /vpn?refresh=1`, `vpn.list`],
    [`POST /vpn/corp-gw/connect`, `vpn.connect`],
    [`GET /agents/search`, `agents.search`],
    [`GET /agents/abc`, `agents.get`],
    // Two trailing slashes are dropped, and an empty inner segment is still a param.
    [`GET /vpn/`, `vpn.list`],
    [`GET /vpn//`, `vpn.list`],
    [`GET /vpn///`, undefined],
    [`POST /vpn//connect`, `vpn.connect`],
    [`POST /vpn/corp-gw/connect/`, `vpn.connect`],
    [`GET //vpn`, undefined],
    // A trailing slash is the end of the path, never an empty param.
    [`DELETE /system/terminals/`, undefined],
    [`POST /vpn`, undefined],
    [`POST /vpn/corp-gw/connect/extra`, undefined],
    [`POST /vpn/connect`, undefined],
    [`GET /health`, undefined],
])(`the contract serves %s as %p`, (request, name) => {
    const [method = ``, path = ``] = request.split(` `);
    expect(routeNameForRequest(contract, method, path)).toBe(name);
});

test.each<[string, string | undefined]>([
    // The daemon registers its raw routes ahead of oRPC's catch-all.
    [`POST /vpn/corp-gw/connect`, `POST /vpn/{id}/connect`],
    [`GET /vpn`, `vpn.list`],
    // Hono is strict where oRPC is not, so a raw route's variant spelling falls through to the contract.
    [`POST /vpn/corp-gw/connect/`, `vpn.connect`],
    [`POST /vpn//connect`, `vpn.connect`],
    [`GET /health/`, undefined],
    // A raw GET answers HEAD, and an ALL every method, in registration order.
    [`HEAD /health`, `GET /health`],
    [`HEAD /vpn`, undefined],
    [`PATCH /x/a/b`, `ALL /x/*`],
    [`DELETE /vpn/corp-gw/connect`, `DELETE /vpn/{id}/connect`],
    // The CORS middleware answers a preflight for whatever sits at the path, before any route runs.
    [`OPTIONS /vpn/corp-gw/connect`, `POST /vpn/{id}/connect`],
    [`OPTIONS /vpn`, `vpn.list`],
    [`OPTIONS /no/such/route`, undefined],
    // A trailing /* takes the segments after its prefix, never the bare prefix.
    [`GET /x/`, `ALL /x/*`],
    [`GET /x`, undefined],
    [`GET /xy/a`, undefined],
])(`the daemon serves %s as %p`, (request, name) => {
    const [method = ``, path = ``] = request.split(` `);
    const raw = [
        { name: `GET /health`, method: `GET`, path: `/health`, meta: { auth: `door` as const } },
        { name: `POST /vpn/{id}/connect`, method: `POST`, path: `/vpn/{id}/connect`, meta: { auth: `door` as const } },
        { name: `DELETE /vpn/{id}/connect`, method: `DELETE`, path: `/vpn/{id}/connect`, meta: {} },
        { name: `ALL /x/*`, method: `ALL`, path: `/x/*`, meta: {} },
    ];
    expect(servedRoute(raw, contract, method, path)?.name).toBe(name);
});

// Which prints of a route move when its schemas do: `shape` is the first one, `wire` the shape without its words, and
// `core` what has to hold for the call to work at all (routes.ts RoutePrints).
describe(`a route's prints`, () => {
    interface Sides {
        readonly input?: z.ZodType;
        readonly output: Parameters<ReturnType<typeof oc.route>["output"]>[0];
    }
    const printed = ({ input, output }: Sides) => {
        const route = oc.route({ method: "GET", path: "/vpn" });
        const one = { vpn: { list: input === undefined ? route.output(output) : route.input(input).output(output) } };
        const [wire, core] = routePrintsOf(one, {})[`vpn.list`] ?? [];
        return { shape: routeShapes(one)[`vpn.list`], wire, core };
    };
    const a = z.object({ a: z.string() });

    test.each<[string, Sides, Sides, readonly ("shape" | "wire" | "core")[]]>([
        [`nothing`, { output: a }, { output: z.object({ a: z.string() }) }, []],
        [`the order of its fields`, { output: z.object({ a: z.string(), b: z.number() }) }, { output: z.object({ b: z.number(), a: z.string() }) }, []],
        [`its words`, { output: z.object({ a: z.string().describe(`one`) }) }, { output: z.object({ a: z.string().describe(`another`) }) }, [`shape`]],
        [`a field that is itself called description`, { output: z.object({ description: z.string() }) }, { output: z.object({ title: z.string() }) }, [`shape`, `wire`, `core`]],
        [`a required field`, { output: a }, { output: z.object({ a: z.string(), b: z.number() }) }, [`shape`, `wire`, `core`]],
        [`a field's type`, { output: a }, { output: z.object({ a: z.number() }) }, [`shape`, `wire`, `core`]],
        [`an enum's values`, { output: z.object({ a: z.enum([`x`, `y`]) }) }, { output: z.object({ a: z.enum([`x`]) }) }, [`shape`, `wire`, `core`]],
        // A sandbox without these answers every call and lacks some optional part of one: an update coming, not a fault.
        [`an optional field, nested too`, { output: z.object({ a }) }, { output: z.object({ a: a.extend({ y: z.string().optional() }) }) }, [`shape`, `wire`]],
        [`a defaulted field, which a parser fills in`, { output: a }, { output: a.extend({ h: z.object({ from: z.string() }).prefault({ from: `23:00` }) }) }, [`shape`, `wire`]],
        // There an unknown key is a refusal.
        [`a strict input's optional field`, { input: z.strictObject({ q: z.string() }), output: a }, { input: z.strictObject({ q: z.string(), r: z.boolean().optional() }), output: a }, [`shape`, `wire`, `core`]],
        [`the frame of a stream`, { output: streamOf(a) }, { output: streamOf(z.object({ a: z.number() })) }, [`shape`, `wire`, `core`]],
        [`an answer into a stream of it`, { output: a }, { output: streamOf(a) }, [`shape`, `wire`, `core`]],
    ])(`changing %s`, (_name, before, after, moved) => {
        const [one, other] = [printed(before), printed(after)];
        expect(one).toEqual({ shape: expect.any(String), wire: expect.any(String), core: expect.any(String) });
        expect(([`shape`, `wire`, `core`] as const).filter((print) => one[print] !== other[print])).toEqual([...moved]);
    });
});

describe(`the surface a daemon's hello carries`, () => {
    // A streamed route, a route oRPC's bare eventIterator leaves inexpressible, and raw routes beside them.
    const surfaced = {
        vpn: {
            list: oc.route({ method: "GET", path: "/vpn" }).input(z.object({ q: z.string().default(`x`) })).output(z.object({ a: z.string() })),
            watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(streamOf(z.object({ a: z.string() }))),
            hidden: oc.route({ method: "GET", path: "/vpn/hidden" }).output(eventIterator(z.object({ a: z.string() }))),
        },
    };
    const raw = { "GET /x": { output: z.object({ a: z.string() }) }, "POST /y": { input: z.object({ b: z.number() }), output: z.object({}) } };

    it(`is the three maps it stands for, a route it cannot express left out of them alone`, async () => {
        const surface = await routeSurfaceOf(surfaced, raw);
        expect(surface).toEqual({ fingerprints: routeShapes(surfaced), rawFingerprints: rawRouteFingerprintsOf(raw), prints: routePrintsOf(surfaced, raw) });
        expect(Object.keys(surface.prints)).toEqual([`vpn.list`, `vpn.watch`, `GET /x`, `POST /y`]);
        expect(contractRoutes(surfaced).map((route) => route.name)).toContain(`vpn.hidden`);
    });

    it(`hands the thread back between slices, so a timer set before it runs before it ends`, async () => {
        const order: string[] = [];
        setTimeout(() => order.push(`timer`), 0);
        await routeSurfaceOf(surfaced, raw, 0).then(() => order.push(`surface`));
        expect(order).toEqual([`timer`, `surface`]);
    });

    // The daemon's hello reads the sliced surface and a browser the three maps one by one: one print each, or a
    // browser would read its own daemon as drifted.
    it(`prints the real contract exactly as the three maps do`, async () => {
        expect(await sandboxRouteSurface()).toEqual({ fingerprints: sandboxRouteFingerprints(), rawFingerprints: rawRouteFingerprints(), prints: sandboxRoutePrints() });
    });
});

// Whether an input's schema turns down a field sent as the text an address carries.
const refusesText = (input: z.ZodType, field: string, text: string): boolean =>
    (input.safeParse({ [field]: text }).error?.issues ?? []).some((issue) => issue.path[0] === field && issue.code === `invalid_type`);
const inputOf = (name: string): z.ZodType | undefined => {
    const [group = ``, procedureName = ``] = name.split(`.`);
    // SAFETY: contractRoutes named this procedure off the contract itself, and every one carries `~orpc`.
    return (sandboxContract as unknown as Record<string, Record<string, { "~orpc": { inputSchema?: z.ZodType } }>>)[group]?.[procedureName]?.["~orpc"].inputSchema;
};

describe(`the real sandbox contract`, () => {
    // A GET's input arrives in the address, where `true` and `20` are text. (2026-12-22) `needs.list` took a bare boolean,
    // so every read of it was refused and each need's card kept the buttons it was raised with after it was answered.
    it(`reads a flag or a number in a GET's input from the text the address carries`, () => {
        const read: string[] = [];
        const refused: string[] = [];
        for (const { name, method } of contractRoutes(sandboxContract)) {
            const input = method === `GET` ? inputOf(name) : undefined;
            const { properties = {} } = input === undefined ? {} : z.toJSONSchema(input, { io: `input`, unrepresentable: `any` });
            for (const [field, spec] of Object.entries(properties)) {
                const type = typeof spec === `object` ? spec.type : undefined;
                if (input !== undefined && (type === `boolean` || type === `number` || type === `integer`)) {
                    (refusesText(input, field, type === `boolean` ? `true` : `1`) ? refused : read).push(`${name}: ${field}`);
                }
            }
        }
        expect(refused).toEqual([]);
        expect(read.length).toBeGreaterThan(0);
    });

    // Nothing may opt out: a route with no fingerprint is one the browser can never tell has drifted, and the streaming
    // ones (system.events, agent.attach, the exit dials) carry the frames a stale daemon breaks first.
    it(`fingerprints every route, streams included, and every hand-written one that answers JSON`, () => {
        expect(SANDBOX_ROUTE_NAMES.length).toBeGreaterThan(100);
        expect(SANDBOX_ROUTE_NAMES.filter((name) => !(name in sandboxRouteFingerprints()))).toEqual([]);
        expect(Object.keys(rawRouteFingerprints()).toSorted()).toEqual(Object.keys(RAW_JSON_ROUTES).toSorted());
    });

    // A browser calling a route an older daemon predates looks the name up in one set: a name twice hides one of the two.
    it(`names every route once, hand-written ones beside the procedures`, () => {
        const names = [...SANDBOX_ROUTE_NAMES, ...RAW_ROUTE_NAMES];
        expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
        expect(Object.keys(RAW_JSON_ROUTES).filter((name) => !RAW_ROUTE_NAMES.includes(name))).toEqual([]);
    });
});
