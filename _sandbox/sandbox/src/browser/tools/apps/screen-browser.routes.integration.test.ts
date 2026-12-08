import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import { errorCode } from "../../../harness/route-client.testing.js";
import { fileScreenBrowserSites, screenBrowserSitesDocument } from "./screen-browser-sites.js";
import { createScreenBrowserRoutes } from "./screen-browser.routes.js";

// The owner's list of sites agents may use in the browser this sandbox shows on their screen: the owner's alone to read
// and write, never an agent's, a panel's, an extension's or a control token's; nothing allowed until they add a site;
// each site read as a host and kept with when it was first allowed; and every attachment watching told of a change.

const dir = mkdtempSync(join(tmpdir(), "screen-browser-sites-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/screen/browser-access" };

test("only the owner reaches the two routes: no agent, panel, extension or control token", () => {
    for (const name of ["system.screenBrowserAccess", "system.setScreenBrowserAccess"]) {
        const route = SANDBOX_ROUTES.find((each) => each.name === name);
        expect(route === undefined ? undefined : routeAccess(route.method, route.meta)).toMatchObject({
            floor: "owner",
            agent: false,
            panel: false,
            extension: false,
            control: "never",
            guest: false,
        });
    }
});

test("allows nothing until the owner adds a site, then keeps each site as a host with when it was first allowed", async () => {
    const path = join(dir, "access", screenBrowserSitesDocument.path);
    const sites = fileScreenBrowserSites(path);
    const routes = createScreenBrowserRoutes(() => sites);
    expect(await call(routes.screenBrowserAccess, undefined, { context })).toEqual({ paused: false, sites: [] });

    const heard: ScreenBrowserAccess[] = [];
    const unwatch = fileScreenBrowserSites(path).watch((access) => heard.push(access));
    const first = await call(routes.setScreenBrowserAccess, { paused: false, sites: ["https://www.GitHub.com/owner/repo", "mail.google.com", "github.com"] }, { context });
    expect(first.sites.map((entry) => entry.site)).toEqual(["github.com", "mail.google.com"]);
    const githubAdded = first.sites[0]?.addedAt;
    expect(Number.isNaN(Date.parse(githubAdded ?? ""))).toBe(false);
    // Written where a turn's file tools do not look, readable by the daemon alone.
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const paused = await call(routes.setScreenBrowserAccess, { paused: true, sites: ["github.com", "docs.rs"] }, { context });
    expect(paused.paused).toBe(true);
    expect(paused.sites.map((entry) => entry.site)).toEqual(["github.com", "docs.rs"]);
    expect(paused.sites[0]?.addedAt).toBe(githubAdded);
    expect(await call(routes.screenBrowserAccess, undefined, { context })).toEqual(paused);
    // A handle opened elsewhere on the same file hears every change, as an attached agent's filter does.
    expect(heard).toEqual([first, paused]);
    unwatch();
});

test("refuses a site that names no host, and changes nothing", async () => {
    const sites = fileScreenBrowserSites(join(dir, "refused", screenBrowserSitesDocument.path));
    const routes = createScreenBrowserRoutes(() => sites);
    expect(await errorCode(call(routes.setScreenBrowserAccess, { paused: false, sites: ["com"] }, { context }))).toBe("BAD_REQUEST");
    expect(await errorCode(call(routes.setScreenBrowserAccess, { paused: false, sites: ["chrome://settings"] }, { context }))).toBe("BAD_REQUEST");
    expect(await sites.get()).toEqual({ paused: false, sites: [] });
});
