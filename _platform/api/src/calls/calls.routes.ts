import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import { takeHourlyAllowance } from "../directory/hourly-allowance.js";
import { ingressServer } from "../ingress.js";
import { type CodeAllowances, prismaCodeAllowances } from "../sign-in.js";
import { type CallsConfig, type RelayFetch, relayPasses } from "./relay-passes.js";

// Live calls go from browser to browser and never through the platform, which only names the relay they fall back to
// (relay-passes.ts) to a sandbox that shows its connect token.

type CallsEnv = { Variables: { logger: Logger } };

// A sandbox keeps a pass for half a day and asks again after a restart; a relay is paid for by what goes through it.
const PASSES_PER_HOUR = 30;

export interface CallsDeps {
    readonly prisma: PrismaClient;
    readonly calls: CallsConfig;
    readonly allowances?: CodeAllowances;
    readonly fetch?: RelayFetch;
    readonly now?: () => Date;
}

export const callsHttpRoutes = ({ prisma, calls, allowances = prismaCodeAllowances(prisma), fetch: ask = fetch, now = () => new Date() }: CallsDeps) => {
    const app = new Hono<CallsEnv>();
    const ingress = ingressServer(app, `/calls`);

    ingress(`callRelay`, async (c, kit) => {
        const caller =
            kit.connectToken === undefined ? null : await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(kit.connectToken) }, select: { id: true } });
        if (caller === null) {
            return kit.refuse(404, `unknown sandbox`);
        }
        const allowance = await takeHourlyAllowance(allowances, `call-relay:${caller.id}`, PASSES_PER_HOUR, now());
        if (!allowance.allowed) {
            return kit.refuse(429, `this sandbox asked for a relay pass ${PASSES_PER_HOUR} times in the last hour; try again after ${allowance.retryAt.toISOString()}`);
        }
        try {
            return kit.answer(await relayPasses(calls, caller.id, now().getTime(), ask));
        } catch (error) {
            c.get(`logger`).warn({ err: error, sandboxId: caller.id }, `no relay pass for live calls`);
            return kit.refuse(502, `the relay gave no pass`);
        }
    });

    return app;
};
