import { ExtensionManifestSchema } from "../manifest.js";
import { powersOf } from "../powers-diff.js";
import { publicRouteAutomationOf, publicRouteFor, PublicRouteContributionSchema } from "./public-routes.js";

// A public route's declaration: which protections need which others, what the owner is asked to approve, and which
// declared route a stranger's request lands on, which the daemon's door reads through `publicRouteFor`.

const refused = (declared: object): boolean => !PublicRouteContributionSchema.safeParse(declared).success;

test("a path is lowercase words or a lone `*`, never a dot segment, a slash at either end, or a glob inside a word", () => {
    for (const path of ["hook", "*/report", "sdk.js"]) {
        expect([path, refused({ path, methods: ["GET"] })]).toEqual([path, false]);
    }
    for (const path of ["", "/hook", "hook/", "..", "a/../b", "Hook", "a*", "**", "a/b/c/d/e/f/g/h/i"]) {
        expect([path, refused({ path, methods: ["GET"] })]).toEqual([path, true]);
    }
});

const LISTED = { path: "*/report", methods: ["POST"], automation: true, origins: "listed", key: true };
const HOOK = { path: "hook", methods: ["POST"] };
test.each<[string, object, boolean]>([
    ["an allowlisted automation's route with its key and proof of work", { ...LISTED, keyFromBrowsers: true, proofOfWork: true, dailyMax: 500 }, false],
    ["an allowlist with no automation to read it from", { ...HOOK, origins: "listed" }, true],
    ["a key with no allowlist it stands in for", { ...LISTED, origins: undefined }, true],
    ["a key from browsers on a route that takes none", { ...LISTED, key: undefined, keyFromBrowsers: true }, true],
    ["an automation with no `*` to read its id from", { path: "report", methods: ["POST"], automation: true }, true],
    ["no day's ceiling on a route that only serves", { path: "sdk.js", methods: ["GET"], dailyMax: "none" }, false],
    ["no day's ceiling on a route that takes calls", { ...HOOK, methods: ["GET", "POST"], dailyMax: "none" }, true],
    ["a body past a mebibyte", { ...HOOK, bodyMax: 1024 * 1024 + 1 }, true],
    ["a window past 600 a minute", { ...HOOK, rate: 601 }, true],
    ["a signature naming no secret", { ...HOOK, signature: { scheme: "github", secret: "not a name" } }, true],
    ["a Turnstile check holding a value", { ...HOOK, turnstile: { secret: "***" } }, true],
    ["a wake on its automation's path", { path: "*/events", methods: ["POST"], automation: true, wakes: true }, false],
    ["a wake on whatever path comes", { path: "*/events", methods: ["POST"], wakes: true }, true],
    ["a wake on an automation's path and whatever follows", { path: "*/events/*", methods: ["POST"], automation: true, wakes: true }, true],
])("%s", (_name, declared, refusal) => {
    expect(refused(declared)).toBe(refusal);
});

test("the owner is told who may call each route, and what it is checked against", () => {
    const manifest = ExtensionManifestSchema.parse({
        publisher: "acme",
        name: "doors",
        version: "1.0.0",
        engines: { intentic: "^2.53.0" },
        server: "dist/server.js",
        contributes: {
            publicRoutes: [
                { path: "stripe", methods: ["POST"], signature: { scheme: "stripe", secret: "STRIPE_WEBHOOK_SECRET" } },
                { path: "ping", methods: ["GET", "POST"] },
            ],
        },
    });
    const powers = powersOf(manifest);
    expect(powers.get("public:stripe")).toBe("anyone on the internet can call its backend at POST /stripe when signed with your secret STRIPE_WEBHOOK_SECRET");
    expect(powers.get("public:ping")).toBe("anyone on the internet can call its backend at GET, POST /ping");
});

test("a request lands on the first declared route its method and every segment match, and an automation is read from the first `*`", () => {
    const report = { path: "*/report", methods: ["POST" as const], automation: true as const };
    const routes = [{ path: "hook", methods: ["POST" as const] }, report, { path: "*/config", methods: ["GET" as const] }];
    expect(publicRouteFor(routes, "post", ["hook"])?.path).toBe("hook");
    expect(publicRouteFor(routes, "GET", ["hook"])).toBeUndefined();
    expect(publicRouteFor(routes, "POST", ["bugs-1", "report"])?.path).toBe("*/report");
    expect(publicRouteFor(routes, "POST", ["hook", "extra"])).toBeUndefined();
    expect(publicRouteFor(routes, "POST", ["..", "report"])).toBeUndefined();
    expect(publicRouteFor(routes, "POST", ["", "report"])).toBeUndefined();
    expect(publicRouteAutomationOf(report, ["bugs-1", "report"])).toBe("bugs-1");
    expect(publicRouteAutomationOf({ path: "*/config" }, ["bugs-1", "config"])).toBeUndefined();
});
