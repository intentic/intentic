import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import { RAW_ROUTE_LIST } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import { devtoolsBinding, devtoolsFrontendRoute } from "./devtools/devtools-proxy.js";
import { downloadFileRoute } from "./downloads/downloads.routes.js";

/* Who reaches what a browser window does besides its pages. Every route of it is operating the window, as taking the
   wheel over its picture is (the browser view's ticket is redeemed at maintainer), so each typed route floors there,
   reads included. The three a header cannot reach (a saved file, the DevTools frame and its socket) check a ticket in
   the handler, minted at maintainer by a typed route, and a ticket for anything else (a workspace file, another
   window's page) opens nothing. */

test("every typed browser route is the maintainer's and no control token's, as is the upload; the ticketed doors take no session", () => {
    const routes = SANDBOX_ROUTES.filter((route) => route.name.startsWith("browser."));
    expect(routes.length).toBeGreaterThan(10);
    for (const route of routes) {
        expect({ route: route.name, ...routeAccess(route.method, route.meta) }).toMatchObject({ route: route.name, floor: "maintainer", control: "never", guest: false });
    }
    const raw = RAW_ROUTE_LIST.filter((route) => route.path.startsWith("/browser/"));
    expect(raw).toContainEqual(expect.objectContaining({ name: "POST /browser/uploads" }));
    for (const route of raw) {
        const expected = route.name === "POST /browser/uploads" ? { auth: "session", floor: "maintainer" } : { auth: "door" };
        expect({ route: route.name, ...routeAccess(route.method, route.meta) }).toMatchObject({ route: route.name, ...expected, guest: false, control: "never" });
    }
});

test("a ticketed door opens for its own live ticket alone", async () => {
    const tickets = createMediaTickets();
    const app = new Hono<AppEnv>()
        .get("/browser/downloads/file", downloadFileRoute({ mediaTickets: tickets }))
        // A window by this name runs, on a port nothing listens on: past the ticket, the request would reach for it.
        .get("/browser/devtools/:ticket/*", devtoolsFrontendRoute({ mediaTickets: tickets, portOf: (window) => (window === "browser-own" ? 1 : undefined) }));
    const status = async (path: string): Promise<number> => (await app.request(path)).status;
    const workspaceFile = tickets.mint(join(WORKSPACE_ROOT, "secrets.txt")).ticket;
    const gone = tickets.mint("browser-download:0000aaaa-0000-0000-0000-000000000000").ticket;
    for (const query of ["", "?ticket=made-up", `?ticket=${workspaceFile}`, `?ticket=${gone}`]) {
        expect(await status(`/browser/downloads/file${query}`)).toBe(401);
    }
    const closed = tickets.mint(devtoolsBinding("browser-gone", "ABCDEF0123456789")).ticket;
    for (const ticket of ["made-up", workspaceFile, closed]) {
        expect(await status(`/browser/devtools/${ticket}/inspector.html`)).toBe(401);
    }
    // The frontend's own files, never a way out of /devtools/ on Chromium's debugging port.
    const own = tickets.mint(devtoolsBinding("browser-own", "ABCDEF0123456789")).ticket;
    expect(await status(`/browser/devtools/${own}/..%2Fjson%2Flist`)).toBe(404);
    expect(await status(`/browser/devtools/${own}/inspector.html%00`)).toBe(404);
    expect(await status(`/browser/devtools/${own}/inspector.html`)).toBe(502);
});
