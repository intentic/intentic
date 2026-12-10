import { HostLeftSchema } from "@intentic/sandbox-contract/schemas/hosts";
import type { Context } from "hono";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { bearerPeer } from "../../peers/peer-store.js";

export type LeavingRoutesDeps = Pick<Services, "hosts" | "computersAway">;

// A computer saying it is leaving on purpose (2026-12-09): its uninstall posts this to every sandbox it is linked to just
// before it unlinks, with what goes and why (HostLeftSchema), and the owner is told at once (computer-away.ts).
// Authenticated by the link token it is about to drop, so only an enrolled computer can say it, and only of itself.
// Answered at once: an uninstall waits a few seconds at most and must never fail on a sandbox.
const createLeavingRoute =
    (services: LeavingRoutesDeps) =>
    async (c: Context): Promise<Response> => {
        const machine = await bearerPeer(services.hosts, c);
        if (machine instanceof Response) {
            return machine;
        }
        // allow(silent-catch): a body that is not JSON is answered as one that does not read as a leaving
        const said = HostLeftSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!said.success) {
            return c.json({ error: "the body must say what is removed (agent or link) and why" }, 400);
        }
        services.computersAway.leaving(machine, said.data);
        return c.json({ ok: true }, 202);
    };

export const leavingRawRoutes = defineRawRoutes((services: LeavingRoutesDeps) => ({
    "POST /system/hosts/leaving": createLeavingRoute(services),
}));
