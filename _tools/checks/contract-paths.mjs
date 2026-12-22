// A route a contract declares is called through a typed client, never by spelling its path: a spelled path is a second
// copy of the route that the contract cannot type, validate or rename. Discovered by shape: the contract's own
// `path: "…"` literals (read by regex, since this runs pre-install) against every literal, and every literal inside
// one, outside tests. The raw routes typed in raw-json-routes.ts count as contract routes too, read off their
// `METHOD /path` keys.
// Two contracts, each against its callers: the sandbox contract's routes in the app, the extension seed, the site's
// samples and the extensions; the platform's ingress routes (api-contract's PLATFORM_INGRESS) in the daemon and the
// device agents, which reach them through the daemon's platform client.
import { TEST_FILE } from "./lib/repo.mjs";
import { codeOf, pathsIn, spelledRoutes } from "./lib/route-literals.mjs";
import { perTree } from "./lib/tree.mjs";

const CONTRACT = /^_shared\/sandbox-contract\/src\/contracts\/[^/]+\.contract\.ts$/;
// The raw routes that answer plain JSON, each typed in the contract by its `METHOD /path` key and reached by that key
// (sandboxRaw in the app), so their paths are held like a procedure's.
const RAW_JSON = `_shared/sandbox-contract/src/protocol/raw/raw-json-routes.ts`;
const INGRESS = `_shared/api-contract/src/ingress/routes.ts`;
// The app's own route table: `/agents/:id` is a screen as well as a daemon route, and a literal it answers to is
// navigation unless its line hands it to a daemon call.
const APP_ROUTER = `_editor/web/src/router/index.ts`;

// The app, and what an author copies from (the extension seed, the site's code samples); each has a typed client.
const APP = /^(_editor\/web\/src|_tools\/extension-example\/seed\/src|_site\/site\/src\/lib)\//;
const EXTENSION = /^(_extensions\/[^/]+\/src|_shared\/extension-[^/]+\/src)\//;
// Read against the platform's routes: the daemon and every device agent's TypeScript.
const PLATFORM = /^(_sandbox\/sandbox\/src|_devices\/[^/]+\/src)\//;
const SOURCE = /\.(ts|mts|cts|js|mjs|vue)$/;

const absolute = (paths) => paths.filter((path) => path.startsWith("/"));
const routesOf = perTree((tree) => {
    const pathsOf = (file) => pathsIn(tree.read(file) ?? "");
    const contracts = tree.paths().filter((path) => CONTRACT.test(path));
    const rawJson = [...(tree.read(RAW_JSON) ?? "").matchAll(/^\s*"(?:GET|POST|PUT|DELETE) (\/[^"]*)":/gm)].map((match) => match[1]);
    const declared = contracts.flatMap((file) => absolute(pathsOf(file)));
    // Absolute, or a child of the shell's `/`; a catch-all or a param-first pattern answers to everything, so it says nothing.
    const appRoutes = pathsOf(APP_ROUTER)
        .map((path) => (path.startsWith("/") ? path : `/${path}`))
        .filter((path) => path !== "/" && !path.includes("(.*)") && !path.startsWith("/:"));
    const platform = [...new Set(absolute(pathsOf(INGRESS)))];
    const empty = Object.entries({ "the contracts": declared, [RAW_JSON]: rawJson, [APP_ROUTER]: appRoutes, [INGRESS]: platform }).find(([, routes]) => routes.length === 0);
    if (empty !== undefined) {
        throw new Error(`contract-paths: no route paths read from ${empty[0]}, so there is nothing to tell a route by`);
    }
    return { sandbox: { routes: [...new Set([...declared, ...rawJson])], appRoutes }, platform: { routes: platform, appRoutes: [] } };
});

export const rules = [
    {
        id: "contract-paths",
        subjects: (path) => SOURCE.test(path) && !TEST_FILE.test(path) && (APP.test(path) || EXTENSION.test(path) || PLATFORM.test(path)),
        crossFile: true,
        // A literal inside a literal counts (a code sample shipped as a string), and so does a path joined to a base
        // (`${target.base}/system/session`).
        find: (text, path, { tree }) => {
            const { sandbox, platform } = routesOf(tree);
            const ofPlatform = PLATFORM.test(path);
            return spelledRoutes(codeOf(path, text), ofPlatform ? platform : sandbox).map(({ line, route }) => ({
                line,
                why: `spells ${route}`,
                ...(ofPlatform
                    ? {
                          heading:
                              "a platform route spelled as a path in the daemon or a device agent: call it by name through callIngress or callPlatform (the daemon's system/platform-client.ts), or say at the site why the call must stay raw with `// allow(contract-paths): <reason>`",
                      }
                    : {}),
            }));
        },
        heading:
            "a contract route spelled as a path where a typed client reaches it: call it through sandboxRpc (or rpcQuery) in the app, a JSON raw route through sandboxRaw by its key, api.sandbox.rpc or api.daemon.rpc in an extension, or say at the site why the call must stay raw with `// allow(contract-paths): <reason>`",
    },
];
