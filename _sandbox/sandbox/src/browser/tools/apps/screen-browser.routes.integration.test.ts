import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import { memoryGrants } from "../../../grants/grants.js";
import { errorCode } from "../../../harness/route-client.testing.js";
import { screenBrowserOpened } from "./screen-browser-gate.js";
import { screenBrowserSites } from "./screen-browser-sites.js";
import { createScreenBrowserRoutes } from "./screen-browser.routes.js";
import { toolActor } from "../../../auth/actor.js";

// The owner's list of sites agents may use in the browser this sandbox shows on their screen: the owner's alone to read
// and write, never an agent's, a panel's, an extension's or a control token's; nothing allowed until they add a site;
// each site read as a host and kept with when it was first allowed; every attachment watching told of a change; and
// whether there is such a browser yet, so the owner's page says nothing about one never opened.

const dir = mkdtempSync(join(tmpdir(), "screen-browser-sites-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/screen/browser-access", actor: toolActor("loopback") };

test("allows nothing until the owner adds a site, then keeps each site as a host with when it was first allowed", async () => {
    const grants = memoryGrants();
    const sites = screenBrowserSites(grants);
    const routes = createScreenBrowserRoutes(() => sites, async () => true);
    expect(await call(routes.screenBrowserAccess, undefined, { context })).toEqual({ opened: true, paused: false, sites: [] });

    const heard: ScreenBrowserAccess[] = [];
    const unwatch = screenBrowserSites(grants).watch((access) => heard.push(access));
    const first = await call(routes.setScreenBrowserAccess, { paused: false, sites: ["https://www.GitHub.com/owner/repo", "mail.google.com", "github.com"] }, { context });
    expect(first.sites.map((entry) => entry.site)).toEqual(["github.com", "mail.google.com"]);
    const githubAdded = first.sites[0]?.addedAt;
    expect(Number.isNaN(Date.parse(githubAdded ?? ""))).toBe(false);

    const paused = await call(routes.setScreenBrowserAccess, { paused: true, sites: ["github.com", "docs.rs"] }, { context });
    expect(paused.paused).toBe(true);
    expect(paused.sites.map((entry) => entry.site)).toEqual(["github.com", "docs.rs"]);
    expect(paused.sites[0]?.addedAt).toBe(githubAdded);
    expect(await call(routes.screenBrowserAccess, undefined, { context })).toEqual(paused);
    // Another reader of the same ledger hears every change, as an attached agent's filter does, and nobody else's.
    const choice = ({ paused: held, sites: kept }: ScreenBrowserAccess): ScreenBrowserAccess => ({ paused: held, sites: kept });
    expect(heard).toEqual([choice(first), choice(paused)]);
    await grants.give({ kind: "command-policy", what: "Local builds are fine." });
    expect(heard).toHaveLength(2);
    unwatch();

    // Nothing allowed and nothing paused is no yes at all.
    await call(routes.setScreenBrowserAccess, { paused: false, sites: [] }, { context });
    expect((await grants.read()).grants.map((grant) => grant.kind)).toEqual(["command-policy"]);
});

test("says whether a browser was ever opened on the owner's screen, from on-screen's profiles", async () => {
    const profiles = join(dir, "profiles");
    const routes = createScreenBrowserRoutes(() => screenBrowserSites(memoryGrants()), () => screenBrowserOpened(profiles));
    const opened = async () => (await call(routes.screenBrowserAccess, undefined, { context })).opened;
    // No browser of any kind has run here, then only the sandbox's own ones and an account's.
    expect(await opened()).toBe(false);
    mkdirSync(join(profiles, "_own"), { recursive: true });
    mkdirSync(join(profiles, "github-work"));
    expect(await opened()).toBe(false);
    mkdirSync(join(profiles, "_on-screen-chromium"));
    expect(await opened()).toBe(true);
    expect((await call(routes.setScreenBrowserAccess, { paused: false, sites: ["github.com"] }, { context })).opened).toBe(true);
});

test("refuses a site that names no host, and changes nothing", async () => {
    const sites = screenBrowserSites(memoryGrants());
    const routes = createScreenBrowserRoutes(() => sites, async () => true);
    expect(await errorCode(call(routes.setScreenBrowserAccess, { paused: false, sites: ["com"] }, { context }))).toBe("BAD_REQUEST");
    expect(await errorCode(call(routes.setScreenBrowserAccess, { paused: false, sites: ["chrome://settings"] }, { context }))).toBe("BAD_REQUEST");
    expect(await sites.get()).toEqual({ paused: false, sites: [] });
});
