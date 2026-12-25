import { ExtensionManifestSchema } from "./manifest.js";
import { extensionRouteReach, permissionProblem, sandboxRouteAllowed } from "./permissions.js";

// The glob grammar: each segment of the declared path is literal or a lone `*`, and a `*` matches one whole segment
// that the URL layer would route rather than resolve away.

describe("sandboxRouteAllowed", () => {
    test.each([
        ["an exact route", "GET /panels", "GET", "/panels", true],
        ["the root", "GET /", "GET", "/", true],
        ["a trailing slash is its own route", "GET /panels", "GET", "/panels/", false],
        ["a `*` matches one segment", "POST /panels/*/start", "POST", "/panels/my-repo/start", true],
        ["two `*`s, two segments", "POST /workspace/repos/*/apps/*/start", "POST", "/workspace/repos/intentic/apps/web/start", true],
        ["a `*` matches an encoded slash, which stays inside its segment", "GET /git/*/log", "GET", "/git/a%2Fb/log", true],
        ["a `*` matches a segment holding dots", "GET /git/*/log", "GET", "/git/.config/log", true],
        ["a `*` matches a segment of dots beyond two", "GET /git/*/log", "GET", "/git/.../log", true],
        ["a `*` never matches an empty segment", "POST /panels/*/start", "POST", "/panels//start", false],
        ["a `*` never crosses a slash", "POST /panels/*/start", "POST", "/panels/a/b/start", false],
        ["a `*` never matches `..`, which resolves to /start", "POST /panels/*/start", "POST", "/panels/../start", false],
        ["a `*` never matches `.`", "POST /panels/*/start", "POST", "/panels/./start", false],
        ["a `*` never matches an encoded `..`", "DELETE /approvals/*", "DELETE", "/approvals/%2e%2E", false],
        ["a `*` never matches a half-encoded `..`", "DELETE /approvals/*", "DELETE", "/approvals/.%2e", false],
        ["a `*` never matches a backslash, which a URL reads as a slash", "POST /panels/*/start", "POST", "/panels/..\\..\\secrets/start", false],
        ["the query string is ignored", "GET /logs/file", "GET", "/logs/file?name=daemon.log&bytes=4096", true],
        ["the method is case-insensitive", "get /panels", "GET", "/panels", true],
        ["the asked method is case-insensitive", "GET /panels", "get", "/panels", true],
        ["the wrong method", "GET /panels/*/start", "POST", "/panels/a/start", false],
        ["an undeclared path", "GET /panels", "GET", "/secrets", false],
        ["a relative path", "GET /panels", "GET", "panels", false],
    ] as const)("%s", (_name, entry, method, path, allowed) => {
        expect(sandboxRouteAllowed([entry], method, path)).toBe(allowed);
    });

    test("a malformed entry throws, naming itself", () => {
        expect(() => sandboxRouteAllowed(["/panels"], "GET", "/panels")).toThrow(
            `invalid permission "/panels": expected "<METHOD> <path-glob>", e.g. "GET /panels"`,
        );
    });
});

test.each([
    "/panels",
    "GET",
    "GET /panels extra",
    "FETCH /panels",
    "GET panels",
    "GET /logs/file?name=x",
    "GET /panels#top",
    "GET /panels\\x",
    "GET /files/**",
    "GET /files/*.json",
    "GET /panels/../secrets",
    "GET /panels/%2E/x",
])("%s is refused as a permission", (entry) => {
    expect(permissionProblem(entry)).toStartWith(`invalid permission "${entry}": `);
});

describe("a manifest's permissions", () => {
    const parse = (permissions: object) =>
        ExtensionManifestSchema.safeParse({ publisher: "acme", name: "demo", version: "1.0.0", engines: { intentic: "^1.0.0" }, permissions });

    test.each(["sandbox", "daemon"])("a malformed %s entry fails the parse, at the entry, with the reason", (half) => {
        expect(parse({ [half]: ["GET /panels", "GET /files/**"] }).error?.issues).toMatchObject([{ path: ["permissions", half, 1] }]);
    });
});

describe("extensionRouteReach", () => {
    const gateway = { permissions: ["GET /ports"], listener: "slack" };
    test.each([
        ["its own settings, undeclared", "GET", "/extension/settings", true],
        ["its own event stream, undeclared", "GET", "/extension/events", true],
        ["no write through its own routes", "POST", "/extension/settings", false],
        // Reached by the token; each door then checks its own declaration (`permissions.work`, `permissions.exec`).
        ["the work-hold door, judged by the daemon against `work`", "POST", "/extension/work/hold", true],
        ["the exec door, judged by the daemon against `exec`", "POST", "/extension/exec", true],
        ["no read through a door", "GET", "/extension/exec", false],
        ["what it declared", "GET", "/ports", true],
        ["what it did not declare", "GET", "/agents", false],
        ["its own provider's listener route", "GET", "/listeners/slack/state", true],
        ["another provider's listener route, however it is declared", "GET", "/listeners/discord/state", false],
        ["a provider spelled to decode into its own", "GET", "/listeners/sl%61ck/state", false],
    ])("%s", (_name, method, path, expected) => {
        expect(extensionRouteReach(gateway, method, path)).toBe(expected);
    });

    test("an extension without a listener reaches no listener route, even one it globbed", () => {
        expect(extensionRouteReach({ permissions: ["GET /listeners/*/state"] }, "GET", "/listeners/slack/state")).toBe(false);
    });
});

