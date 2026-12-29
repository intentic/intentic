import { HOST_NATIVE_ENVIRONMENT, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { INTENTIC_OS_USAGE_MOST_STEPS } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { type OsUsageHeld, OsUsageReportSchema } from "@intentic/sandbox-contract/schemas/os-usage-report";
import type { Context } from "hono";
import type { Services } from "../../composition.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { opt } from "../../opt.js";
import { bearerPeer } from "../../peers/peer-store.js";

export type UsageRoutesDeps = Pick<Services, "hosts" | "osUsage">;

// The most steps of 200 parts come to about 6 MB.
const MOST_BYTES = 8_000_000;

// Which computer is asking, by its link token: its card, since Intentic OS has no second environment on it.
const cardOf = async (services: UsageRoutesDeps, c: Context): Promise<string | Response> => {
    const machine = await bearerPeer(services.hosts, c);
    if (machine instanceof Response) {
        return machine;
    }
    const { card, environment } = parseHostConnection(machine);
    return environment === HOST_NATIVE_ENVIRONMENT ? card : c.json({ error: "only a computer's own system has these figures" }, 400);
};

// What a PC on Intentic OS hands over of its use (2026-12-28), when its own setting says so: it asks how far this sandbox
// has it, and posts what came since (schemas/os-usage-report.ts). Authenticated by its link token, so a computer speaks
// only of itself. A 4xx tells its agent to leave this sandbox alone for some hours, so it is answered only for what the
// next report would get as well.
export const usageRawRoutes = defineRawRoutes((services: UsageRoutesDeps) => ({
    "GET /system/hosts/os-usage": async (c: Context): Promise<Response> => {
        const card = await cardOf(services, c);
        if (card instanceof Response) {
            return card;
        }
        const held: OsUsageHeld = opt("until", await services.osUsage.heldUntil(card));
        return c.json(held);
    },
    "POST /system/hosts/os-usage": async (c: Context): Promise<Response> => {
        const card = await cardOf(services, c);
        if (card instanceof Response) {
            return card;
        }
        const body = await readBoundedJson(c.req.raw, MOST_BYTES);
        if (body.kind === "tooLarge") {
            return c.json({ error: "too much in one report" }, 413);
        }
        const report = OsUsageReportSchema.safeParse(body.kind === "ok" ? body.value : undefined);
        if (!report.success || report.data.steps.length > INTENTIC_OS_USAGE_MOST_STEPS) {
            return c.json({ error: "the body must be what `ic os telemetry show --json` answers on a computer that sends it" }, 400);
        }
        const taken = await services.osUsage.take(card, report.data);
        return "refused" in taken ? c.json({ error: taken.refused }, 422) : c.json(taken);
    },
}));
