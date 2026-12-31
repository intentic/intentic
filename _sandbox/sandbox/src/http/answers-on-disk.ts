import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";

// The methods that ask for a change; a read promises nothing.
const CHANGES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The middleware that holds an answer until what its request wrote to the conversation database is on disk, since the
 * answer tells somebody outside the daemon that it happened. A request that wrote nothing waits for nothing, however far
 * behind the disk is.
 */
export const answersOnDisk =
    (services: Pick<Services, "conversationsDb">): MiddlewareHandler<AppEnv> =>
    async (c, next) =>
        await (CHANGES.has(c.req.method) ? services.conversationsDb.flushedAfter(next) : next());
