import { bundlesContract } from "@intentic/sandbox-contract/contracts/bundles.contract";
import { implement, ORPCError } from "@orpc/server";
import { ensureMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { ExportBusyError, isReadyExport, listExports, openExport, removeExport, startExport } from "./exports.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// Environment bundle: this sandbox's two volumes packed for a move, and the restore that unpacks one. The arbitrary-size
// streams on both ends are raw Hono; owner-only, since export reads every credential and restore overwrites the workspace. An export is an artifact, not a response: it lands in a directory and survives the tab that asked for it.

export const createBundlesRoutes = (services: Services) => {
    const i = implement(bundlesContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return { exports: await listExports(services.config.historyRoot) };
        }),
        // `?secrets=1` changes the bytes, not the framing; the bundle records what it was made with and the restore report
        // explains the cost. Default off, so the safe bundle is the one you can hand to somebody else.
        start: i.start.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            try {
                return { name: await startExport(services, { secrets: input.query.secrets === "1", now: Date.now() }) };
            } catch (error) {
                if (error instanceof ExportBusyError) {
                    throw new ORPCError("CONFLICT", { message: error.message });
                }
                throw error;
            }
        }),
        remove: i.remove.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            if (!(await removeExport(services.config.historyRoot, input.query.name))) {
                throw new ORPCError("NOT_FOUND", { message: "no such export" });
            }
            return { ok: true as const };
        }),
        // Mints a ticket for one bundle, since a navigated download carries no Authorization header (same problem as
        // workspace media). Namespaced `bundle:` so it can't be replayed against another kind of ticket. Carries who minted
        // it, so signing out everywhere or removing that person drops it too (media-tickets.ts).
        ticket: i.ticket.handler(async ({ input: { query }, context }) => {
            await ensureMaintainer(services, context.headers);
            if (!(await isReadyExport(services.config.historyRoot, query.name))) {
                throw new ORPCError("NOT_FOUND", { message: "no such export" });
            }
            return services.mediaTickets.mint(`bundle:${query.name}`, undefined, context.identity?.email);
        }),
    };
};

// The export's bytes. Navigated to, so the browser's own download manager streams to disk; exempt from the bearer
// middleware since navigation carries no Authorization header, gated by the ticket instead.
export const bundleRawRoutes = defineRawRoutes((services: Services) => ({
    "GET /bundles/download": async (c) => {
        const name = c.req.query("name") ?? "";
        if (services.auth !== undefined && !services.mediaTickets.valid(c.req.query("ticket") ?? "", `bundle:${name}`)) {
            return c.json({ error: "unauthorized" }, 401);
        }
        // Resolved through the export list, so only a finished bundle this daemon produced can be named here.
        const opened = await openExport(services.config.historyRoot, name);
        if (opened === undefined) {
            return c.json({ error: "no such export" }, 404);
        }
        return c.body(opened.body, 200, {
            "Content-Type": "application/gzip",
            // Real length: the file exists in full before download, so the browser can show progress and resume.
            "Content-Length": String(opened.size),
            "Content-Disposition": `attachment; filename="${name}"`,
            "Cache-Control": "no-store",
        });
    },
}));
