import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";
import { RAW_JSON_ROUTES } from "./raw/raw-json-routes.js";
import { RAW_ROUTE_NAMES, rawRouteFingerprints, SANDBOX_ROUTE_NAMES, SANDBOX_ROUTES, sandboxContract, sandboxRouteFingerprints, sandboxRouteName, sandboxRoutePrints, sandboxRouteSurface } from "../index.js";
import { procedure } from "./route-meta.js";
import { contractRoutes, rawRouteFingerprintsOf, routeNameForRequest, routePrintsOf, routeShapes, routeSurfaceOf, servedRoute, streamOf } from "./routes.js";

const fixture = {
    vpn: {
        list: oc.route({ method: "GET", path: "/vpn" }),
        connect: oc.route({ method: "POST", path: "/vpn/{id}/connect" }),
    },
    system: {
        killTerminal: oc.route({ method: "DELETE", path: "/system/terminals/{name}" }),
    },
};

// A contract whose one route carries real schemas, so its shape can change between builds.
const shaped = (output: z.ZodType) => ({ vpn: { list: oc.route({ method: "GET", path: "/vpn" }).output(output) } });

describe(`contractRoutes`, () => {
    it(`names every procedure <group>.<route>, sorted`, () => {
        expect(contractRoutes(fixture).map((route) => route.name)).toEqual([`system.killTerminal`, `vpn.connect`, `vpn.list`]);
    });

    it(`carries the wire method and path template`, () => {
        expect(contractRoutes(fixture).find((route) => route.name === `vpn.connect`)).toEqual({
            name: `vpn.connect`,
            method: `POST`,
            path: `/vpn/{id}/connect`,
            meta: {},
        });
    });

    it(`carries the policy a procedure declared, merged over its builder's`, () => {
        const operated = procedure.meta({ agent: true, control: `never` });
        const routes = contractRoutes({
            vpn: { connect: operated.route({ method: "POST", path: "/vpn/{id}/connect" }).meta({ floor: `collaborator` }) },
        });
        expect(routes).toEqual([
            { name: `vpn.connect`, method: `POST`, path: `/vpn/{id}/connect`, meta: { agent: true, control: `never`, floor: `collaborator` } },
        ]);
    });

    it(`ignores non-procedure members rather than inventing routes for them`, () => {
        expect(contractRoutes({ vpn: { list: fixture.vpn.list, NOT_A_ROUTE: { hello: true } } }).map((r) => r.name)).toEqual([`vpn.list`]);
    });
});

describe(`routeNameForRequest`, () => {
    const routes = contractRoutes(fixture);

    it(`matches a literal path`, () => {
        expect(routeNameForRequest(routes, `GET`, `/vpn`)).toBe(`vpn.list`);
    });

    it(`matches a templated segment`, () => {
        expect(routeNameForRequest(routes, `POST`, `/vpn/corp-gw/connect`)).toBe(`vpn.connect`);
        expect(routeNameForRequest(routes, `DELETE`, `/system/terminals/web-1`)).toBe(`system.killTerminal`);
    });

    // Sorted by name, `agents.get` precedes `agents.search`, so first-match would read `/agents/search` as an id.
    it(`prefers a literal segment over a parameter, whichever the sorted list holds first`, () => {
        const siblings = contractRoutes({
            agents: {
                get: oc.route({ method: "GET", path: "/agents/{id}" }),
                search: oc.route({ method: "GET", path: "/agents/search" }),
            },
        });
        expect(routeNameForRequest(siblings, `GET`, `/agents/search`)).toBe(`agents.search`);
        expect(routeNameForRequest(siblings, `GET`, `/agents/abc`)).toBe(`agents.get`);
    });

    it(`strips the query string before matching`, () => {
        expect(routeNameForRequest(routes, `GET`, `/vpn?refresh=1`)).toBe(`vpn.list`);
    });

    it(`is method-sensitive`, () => {
        expect(routeNameForRequest(routes, `POST`, `/vpn`)).toBeUndefined();
    });

    it(`never matches a longer or shorter path than the template`, () => {
        expect(routeNameForRequest(routes, `POST`, `/vpn/corp-gw/connect/extra`)).toBeUndefined();
        expect(routeNameForRequest(routes, `POST`, `/vpn/connect`)).toBeUndefined();
    });

    it(`reads a trailing slash as the end of the path, never as an empty param`, () => {
        expect(routeNameForRequest(routes, `DELETE`, `/system/terminals/`)).toBeUndefined();
    });

    // What oRPC's router (rou3) dispatches: a spelling it serves must resolve to the route it serves, or a policy
    // keyed on the route would not hold at that spelling.
    it(`reads the path as oRPC's router does: two trailing slashes dropped, an empty inner segment still a param`, () => {
        expect(routeNameForRequest(routes, `GET`, `/vpn/`)).toBe(`vpn.list`);
        expect(routeNameForRequest(routes, `GET`, `/vpn//`)).toBe(`vpn.list`);
        expect(routeNameForRequest(routes, `GET`, `/vpn///`)).toBeUndefined();
        expect(routeNameForRequest(routes, `POST`, `/vpn//connect`)).toBe(`vpn.connect`);
        expect(routeNameForRequest(routes, `POST`, `/vpn/corp-gw/connect/`)).toBe(`vpn.connect`);
        expect(routeNameForRequest(routes, `GET`, `//vpn`)).toBeUndefined();
    });

    it(`returns undefined for the daemon's hand-written non-contract routes`, () => {
        expect(routeNameForRequest(routes, `GET`, `/health`)).toBeUndefined();
    });
});

describe(`servedRoute`, () => {
    const contract = contractRoutes(fixture);
    const raw = [
        { name: `GET /health`, method: `GET`, path: `/health`, meta: { auth: `door` as const } },
        { name: `POST /vpn/{id}/connect`, method: `POST`, path: `/vpn/{id}/connect`, meta: { auth: `door` as const } },
        { name: `DELETE /vpn/{id}/connect`, method: `DELETE`, path: `/vpn/{id}/connect`, meta: {} },
        { name: `ALL /x/*`, method: `ALL`, path: `/x/*`, meta: {} },
    ];
    const served = (method: string, path: string) => servedRoute(raw, contract, method, path)?.name;

    it(`answers with a raw route before the contract, as the daemon registers them ahead of oRPC's catch-all`, () => {
        expect(served(`POST`, `/vpn/corp-gw/connect`)).toBe(`POST /vpn/{id}/connect`);
        expect(served(`GET`, `/vpn`)).toBe(`vpn.list`);
    });

    // Hono is strict where oRPC is not, so a raw route's variant spelling falls through to the contract.
    it(`matches a raw route exactly: no trailing slash, no empty param`, () => {
        expect(served(`POST`, `/vpn/corp-gw/connect/`)).toBe(`vpn.connect`);
        expect(served(`POST`, `/vpn//connect`)).toBe(`vpn.connect`);
        expect(served(`GET`, `/health/`)).toBeUndefined();
    });

    it(`answers HEAD with a raw GET route and every method with an ALL one, in registration order`, () => {
        expect(served(`HEAD`, `/health`)).toBe(`GET /health`);
        expect(served(`HEAD`, `/vpn`)).toBeUndefined();
        expect(served(`PATCH`, `/x/a/b`)).toBe(`ALL /x/*`);
        expect(served(`DELETE`, `/vpn/corp-gw/connect`)).toBe(`DELETE /vpn/{id}/connect`);
    });

    // The CORS middleware answers a preflight for whatever sits at the path, before any route runs.
    it(`resolves a preflight to the most literal route at its path, whatever method that route serves`, () => {
        expect(served(`OPTIONS`, `/vpn/corp-gw/connect`)).toBe(`POST /vpn/{id}/connect`);
        expect(served(`OPTIONS`, `/vpn`)).toBe(`vpn.list`);
        expect(served(`OPTIONS`, `/no/such/route`)).toBeUndefined();
    });

    it(`gives a trailing /* the segments after the prefix, never the bare prefix`, () => {
        expect(served(`GET`, `/x/`)).toBe(`ALL /x/*`);
        expect(served(`GET`, `/x/a`)).toBe(`ALL /x/*`);
        expect(served(`GET`, `/x`)).toBeUndefined();
        expect(served(`GET`, `/xy/a`)).toBeUndefined();
    });
});

describe(`routeShapes`, () => {
    it(`gives the same fingerprint for the same shape, twice`, () => {
        expect(routeShapes(shaped(z.object({ a: z.string() })))).toEqual(routeShapes(shaped(z.object({ a: z.string() }))));
    });

    it(`changes the fingerprint when a field is added`, () => {
        const before = routeShapes(shaped(z.object({ a: z.string() })))[`vpn.list`];
        const after = routeShapes(shaped(z.object({ a: z.string(), b: z.number() })))[`vpn.list`];
        expect(before).toEqual(expect.any(String));
        expect(after).not.toBe(before);
    });

    it(`changes the fingerprint when a field's type changes`, () => {
        const before = routeShapes(shaped(z.object({ a: z.string() })))[`vpn.list`];
        const after = routeShapes(shaped(z.object({ a: z.number() })))[`vpn.list`];
        expect(after).not.toBe(before);
    });

    it(`is blind to the order fields are declared in: a reordered object is not a wire change`, () => {
        const one = routeShapes(shaped(z.object({ a: z.string(), b: z.number() })))[`vpn.list`];
        const other = routeShapes(shaped(z.object({ b: z.number(), a: z.string() })))[`vpn.list`];
        expect(other).toBe(one);
    });

    it(`reads a defaulted field differently on the way in than on the way out`, () => {
        // `.default()` makes a field optional on input, required on output: same declaration, two shapes.
        const one = z.object({ a: z.string().default(`x`) });
        const asOutput = routeShapes(shaped(one))[`vpn.list`];
        const asInput = routeShapes({ vpn: { list: oc.route({ method: "GET", path: "/vpn" }).input(one) } })[`vpn.list`];
        expect(asOutput).toEqual(expect.any(String));
        expect(asInput).not.toBe(asOutput);
    });

    it(`treats a route declaring no schemas as a shape of its own`, () => {
        // All three fixture routes declare nothing, so all three share one shape; giving one an output later is a real
        // change.
        const shapes = routeShapes(fixture);
        expect(Object.keys(shapes).toSorted()).toEqual([`system.killTerminal`, `vpn.connect`, `vpn.list`]);
        expect(new Set(Object.values(shapes)).size).toBe(1);
        expect(routeShapes(shaped(z.object({ a: z.string() })))[`vpn.list`]).not.toBe(shapes[`vpn.list`]);
    });

    it(`fingerprints a stream through the frames it declares`, () => {
        const withStream = {
            vpn: {
                list: fixture.vpn.list,
                watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(streamOf(z.object({ a: z.string() }))),
            },
        };
        expect(Object.keys(routeShapes(withStream)).toSorted()).toEqual([`vpn.list`, `vpn.watch`]);
        // A changed frame is a changed route, which is the whole point of reaching past the iterator.
        const reframed = { vpn: { watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(streamOf(z.object({ a: z.number() }))) } };
        expect(routeShapes(reframed)[`vpn.watch`]).not.toBe(routeShapes(withStream)[`vpn.watch`]);
    });

    it(`tells a stream of X apart from a route that answers X`, () => {
        const frame = z.object({ a: z.string() });
        const streamed = { vpn: { watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(streamOf(frame)) } };
        const answered = { vpn: { watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(frame) } };
        expect(routeShapes(streamed)[`vpn.watch`]).not.toBe(routeShapes(answered)[`vpn.watch`]);
    });

    it(`omits a route whose shape cannot be expressed rather than failing the walk`, () => {
        // oRPC's own eventIterator hides its frames, which is why contracts declare streams with streamOf; one that
        // slipped through keeps its name and loses only its shape, instead of breaking the walk for every other route.
        const withRawIterator = {
            vpn: {
                list: fixture.vpn.list,
                watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(eventIterator(z.object({ a: z.string() }))),
            },
        };
        expect(Object.keys(routeShapes(withRawIterator)).toSorted()).toEqual([`vpn.list`]);
        expect(
            contractRoutes(withRawIterator)
                .map((route) => route.name)
                .toSorted(),
        ).toEqual([`vpn.list`, `vpn.watch`]);
    });
});

describe(`routePrintsOf`, () => {
    // [wire, core] of `vpn.list` answering `output` and taking `input`.
    const printed = (output: z.ZodType, input?: z.ZodType) => {
        const route = oc.route({ method: "GET", path: "/vpn" });
        const prints = routePrintsOf({ vpn: { list: input === undefined ? route.output(output) : route.input(input).output(output) } }, {});
        const found = prints[`vpn.list`];
        if (found === undefined) {
            throw new Error(`vpn.list was not printed`);
        }
        return { wire: found[0], core: found[1] };
    };

    it(`is blind to a description: rewording a field is not a wire change`, () => {
        const one = printed(z.object({ a: z.string().describe(`one`) }));
        const other = printed(z.object({ a: z.string().describe(`another`) }));
        expect(other).toEqual(one);
    });

    it(`still reads a field that is itself called description`, () => {
        expect(printed(z.object({ description: z.string() })).wire).not.toBe(printed(z.object({ title: z.string() })).wire);
    });

    it(`tells an added optional field apart on the wire and not in the core`, () => {
        const before = printed(z.object({ a: z.string() }), z.object({ q: z.string() }));
        const after = printed(z.object({ a: z.string(), b: z.number().optional() }), z.object({ q: z.string(), r: z.boolean().optional() }));
        expect(after.wire).not.toBe(before.wire);
        expect(after.core).toBe(before.core);
    });

    it(`keeps a defaulted field out of the core, since a parser fills it in`, () => {
        const before = printed(z.object({ a: z.string() }));
        const after = printed(z.object({ a: z.string(), hours: z.object({ from: z.string() }).prefault({ from: `23:00` }) }));
        expect(after.wire).not.toBe(before.wire);
        expect(after.core).toBe(before.core);
    });

    it(`changes the core when a required field is added or retyped`, () => {
        const before = printed(z.object({ a: z.string() }));
        expect(printed(z.object({ a: z.string(), b: z.number() })).core).not.toBe(before.core);
        expect(printed(z.object({ a: z.number() })).core).not.toBe(before.core);
    });

    it(`changes the core when an enum moves, in either direction`, () => {
        const before = printed(z.object({ a: z.enum([`x`, `y`]) }));
        expect(printed(z.object({ a: z.enum([`x`, `y`, `z`]) })).core).not.toBe(before.core);
        expect(printed(z.object({ a: z.enum([`x`]) })).core).not.toBe(before.core);
    });

    it(`keeps a strict object's optional fields in the core, since there an unknown key is a refusal`, () => {
        const before = printed(z.object({ a: z.string() }), z.strictObject({ q: z.string() }));
        const after = printed(z.object({ a: z.string() }), z.strictObject({ q: z.string(), r: z.boolean().optional() }));
        expect(after.core).not.toBe(before.core);
    });

    it(`reaches optional fields nested inside required ones`, () => {
        const before = printed(z.object({ a: z.object({ x: z.string() }) }));
        const after = printed(z.object({ a: z.object({ x: z.string(), y: z.string().optional() }) }));
        expect(after.core).toBe(before.core);
        expect(after.wire).not.toBe(before.wire);
    });

    it(`prints the hand-written routes in the same map`, () => {
        const prints = routePrintsOf({}, { "GET /x": { output: z.object({ a: z.string() }) } });
        expect(Object.keys(prints)).toEqual([`GET /x`]);
    });
});

describe(`routeSurfaceOf`, () => {
    // A streamed route, a route oRPC's bare eventIterator leaves inexpressible, and raw routes beside them.
    const contract = {
        vpn: {
            list: oc.route({ method: "GET", path: "/vpn" }).input(z.object({ q: z.string().default(`x`) })).output(z.object({ a: z.string() })),
            watch: oc.route({ method: "GET", path: "/vpn/watch" }).output(streamOf(z.object({ a: z.string() }))),
            hidden: oc.route({ method: "GET", path: "/vpn/hidden" }).output(eventIterator(z.object({ a: z.string() }))),
        },
    };
    const raw = { "GET /x": { output: z.object({ a: z.string() }) }, "POST /y": { input: z.object({ b: z.number() }), output: z.object({}) } };

    it(`is the three maps it stands for, entry for entry and in their order`, async () => {
        const surface = await routeSurfaceOf(contract, raw);
        expect(Object.entries(surface.fingerprints)).toEqual(Object.entries(routeShapes(contract)));
        expect(Object.entries(surface.rawFingerprints)).toEqual(Object.entries(rawRouteFingerprintsOf(raw)));
        expect(Object.entries(surface.prints)).toEqual(Object.entries(routePrintsOf(contract, raw)));
        expect(Object.keys(surface.fingerprints)).toEqual([`vpn.list`, `vpn.watch`]);
        expect(Object.keys(surface.prints)).toEqual([`vpn.list`, `vpn.watch`, `GET /x`, `POST /y`]);
    });

    it(`hands the thread back between slices, so a timer set before it runs before it ends`, async () => {
        const order: string[] = [];
        setTimeout(() => order.push(`timer`), 0);
        await routeSurfaceOf(contract, raw, 0).then(() => order.push(`surface`));
        expect(order).toEqual([`timer`, `surface`]);
    });

    // The daemon's hello reads the sliced surface and a browser the three maps one by one: one print each, or a
    // browser would read its own daemon as drifted.
    it(`prints the real contract exactly as the three maps do`, async () => {
        const surface = await routeSurfaceOf(sandboxContract, RAW_JSON_ROUTES);
        expect(surface).toEqual({ fingerprints: routeShapes(sandboxContract), rawFingerprints: rawRouteFingerprintsOf(RAW_JSON_ROUTES), prints: routePrintsOf(sandboxContract, RAW_JSON_ROUTES) });
        expect(await sandboxRouteSurface()).toEqual({ fingerprints: sandboxRouteFingerprints(), rawFingerprints: rawRouteFingerprints(), prints: sandboxRoutePrints() });
    });
});

describe(`the real sandbox contract`, () => {
    // A GET's input arrives in the address, where `true` and `20` are text. (2026-12-22) `needs.list` took a bare boolean,
    // so every read of it was refused and each need's card kept the buttons it was raised with after it was answered.
    it(`reads a flag or a number in a GET's input from the text the address carries`, () => {
        const refused = contractRoutes(sandboxContract)
            .filter((route) => route.method === `GET`)
            .flatMap(({ name }) => {
                const [group = ``, procedureName = ``] = name.split(`.`);
                const input = (sandboxContract as unknown as Record<string, Record<string, { "~orpc": { inputSchema?: z.ZodType } }>>)[group]?.[procedureName]?.["~orpc"].inputSchema;
                if (input === undefined) {
                    return [];
                }
                const { properties = {} } = z.toJSONSchema(input, { io: `input`, unrepresentable: `any` });
                return Object.entries(properties).flatMap(([field, spec]) => {
                    const type = typeof spec === `object` ? spec.type : undefined;
                    if (type !== `boolean` && type !== `number` && type !== `integer`) {
                        return [];
                    }
                    const issues = input.safeParse({ [field]: type === `boolean` ? `true` : `1` }).error?.issues ?? [];
                    return issues.some((issue) => issue.path[0] === field && issue.code === `invalid_type`) ? [`${name}: ${field}`] : [];
                });
            });
        expect(refused).toEqual([]);
    });

    it(`fingerprints every route, streams included`, () => {
        // Nothing may opt out: a route with no fingerprint is a route the browser can never tell has drifted, and the
        // streaming ones (system.events, agent.attach, the exit dials) carry the frames a stale daemon breaks first.
        expect(SANDBOX_ROUTE_NAMES.filter((name) => !(name in sandboxRouteFingerprints()))).toEqual([]);
    });

    it(`fingerprints the streaming routes eventIterator used to hide`, () => {
        expect(
            [
                `agent.attach`,
                `capabilities.add`,
                `exit.rotate`,
                `exit.start`,
                `exit.use`,
                `netdisk.mount`,
                `system.events`,
                `system.manageDeviceSandbox`,
                `system.runDeviceAgentFlow`,
                `vpn.connect`,
            ]
                .filter((name) => name in sandboxRouteFingerprints())
                .toSorted(),
        ).toEqual([
            `agent.attach`,
            `capabilities.add`,
            `exit.rotate`,
            `exit.start`,
            `exit.use`,
            `netdisk.mount`,
            `system.events`,
            `system.manageDeviceSandbox`,
            `system.runDeviceAgentFlow`,
            `vpn.connect`,
        ]);
    });

    it(`prints every route the first print covers, procedures and hand-written ones in one map`, () => {
        const prints = sandboxRoutePrints();
        const first = [...Object.keys(sandboxRouteFingerprints()), ...Object.keys(rawRouteFingerprints())].toSorted();
        expect(Object.keys(prints).toSorted()).toEqual(first);
    });

    it(`fingerprints every route exactly once`, () => {
        expect(Object.keys(sandboxRouteFingerprints()).every((name) => SANDBOX_ROUTE_NAMES.includes(name))).toBe(true);
        expect(Object.keys(sandboxRouteFingerprints()).length).toBe(SANDBOX_ROUTE_NAMES.length);
    });

    // The other half of the surface. Unfingerprinted and unnamed, these were the routes no version check could see:
    // a browser calling one an older daemon predates got a bare 404 and nothing to say about it.
    it(`names every hand-written route beside the procedures, and keeps the two sets apart`, () => {
        expect(RAW_ROUTE_NAMES).toContain(`GET /s2s/identity`);
        expect(RAW_ROUTE_NAMES.filter((name) => SANDBOX_ROUTE_NAMES.includes(name))).toEqual([]);
        expect(new Set(RAW_ROUTE_NAMES).size).toBe(RAW_ROUTE_NAMES.length);
    });

    it(`fingerprints every hand-written route whose schemas can be expressed`, () => {
        const prints = rawRouteFingerprints();
        expect(Object.keys(RAW_JSON_ROUTES).filter((name) => !(name in prints))).toEqual([]);
        // Only those: a WebSocket upgrade or a byte stream declares nothing to compare, and an unfingerprinted route
        // is compared on nothing rather than read as a disagreement.
        expect(Object.keys(prints).every((name) => name in RAW_JSON_ROUTES)).toBe(true);
    });

    it(`fingerprints a route by what it carries, so a changed field is a different print`, () => {
        const prints = rawRouteFingerprints();
        expect(prints[`GET /s2s/identity`]).toEqual(expect.any(String));
        expect(prints[`GET /s2s/identity`]).not.toBe(prints[`GET /s2s/card`]);
        // A body of bytes has no input schema, and the answer alone decides its print.
        expect(prints[`POST /workspace/upload`]).toBe(prints[`POST /workspace/upload-archive`]);
    });

    it(`derives a route table with no duplicate names`, () => {
        expect(SANDBOX_ROUTE_NAMES.length).toBe(SANDBOX_ROUTES.length);
        expect(new Set(SANDBOX_ROUTE_NAMES).size).toBe(SANDBOX_ROUTE_NAMES.length);
    });

    it(`covers every oc.route in the contract`, () => {
        // Guards against a contract nesting deeper than group → procedure, which would silently under-report routes.
        expect(SANDBOX_ROUTES.length).toBeGreaterThan(100);
    });

    // The fleet payload decides whether every "do it out there" button is drawn at all, so a daemon shaping it
    // differently has to read as drift rather than as a machine that runs nothing.
    it(`fingerprints the fleet view the device buttons are gated on`, () => {
        expect(sandboxRouteName(`GET`, `/system/devices`)).toBe(`system.devices`);
        expect(sandboxRouteFingerprints()[`system.devices`]).toEqual(expect.any(String));
    });

    it(`resolves a known concrete request back to its contract name`, () => {
        expect(sandboxRouteName(`GET`, `/vpn`)).toBe(`vpn.list`);
    });
});
