import { allowance } from "@intentic/base/allowance";
import { clientNetwork } from "@intentic/base/client-network";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";
import { clientIp } from "../client-ip.js";
import type { Config } from "../config.js";
import { presentsPlatformToken } from "../sandbox/edge/edge-certificate.js";

/* HOW FAST ONE CALLER MAY CALL, over every route at once. A pace for floods and nothing else: what a route itself bounds
 * (codes, share passwords, reports) it counts on its own, and much lower. A caller is an address, so this is set for the
 * most that share one: an office opening the editor at nine sends a few thousand calls over some minutes, and the hosted
 * sandboxes behind one of Fly's addresses announce a few times a second between them. One machine asking as fast as it
 * can is past it within a second, and is answered from memory from then on.
 *
 * Counted per replica, which is what each one has to survive. No address, no limit: a platform with no proxy in front
 * (api.trustedIpHeader) would count everybody as one caller and shut them all out together. The edge's machines carry
 * every visitor's questions about a sandbox, so their platform token is let through; they limit each visitor themselves
 * (_platform/ingress/src/rules/clients.blood). */

const AT_ONCE = 1000;
const EVERY_MS = 10;
const LINE_EVERY_MS = 60_000;

export const clientPace = (
    config: Pick<Config, "api" | "ingress" | "webOrigin">,
    logger: Pick<Logger, "warn">,
    now: () => number = Date.now,
): MiddlewareHandler => {
    const calls = allowance(AT_ONCE, EVERY_MS);
    const origin = new URL(config.webOrigin).origin;
    let refused = 0;
    let nextLineAt = 0;
    return async (c, next) => {
        const ip = clientIp(c.req.raw.headers, config);
        if (ip === undefined || calls.spend(clientNetwork(ip), now()) || presentsPlatformToken(config, c.req.header(`authorization`))) {
            return next();
        }
        refused += 1;
        if (now() >= nextLineAt) {
            nextLineAt = now() + LINE_EVERY_MS;
            // How many, and not whose: the line is there to say a flood is on.
            logger.warn({ refused }, `requests refused: a caller is past its pace`);
            refused = 0;
        }
        // In oRPC's error shape, and readable by the editor's page, which CORS further in would have allowed.
        c.header(`Retry-After`, `1`);
        c.header(`Access-Control-Allow-Origin`, origin);
        c.header(`Access-Control-Allow-Credentials`, `true`);
        return c.json({ defined: false, code: `TOO_MANY_REQUESTS`, status: 429, message: `too many requests; try again in a moment` }, 429);
    };
};
