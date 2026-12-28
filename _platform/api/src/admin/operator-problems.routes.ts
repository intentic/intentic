import { timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Config } from "../config.js";
import { ingressServer } from "../ingress.js";
import { readProblems } from "./operator-problems.js";

/* THE OPERATOR'S SANDBOX READING WHAT IS WRONG (2026-12-28). Its key opens this one list and nothing else, so an agent
 * holding it gains no admin power; the platform is configured with the key's hash alone, which can sit in a repository. */

const presentsKey = (keyHash: string, authorization: string | undefined): boolean => {
    const presented = Buffer.from(sha256Hex(authorization?.startsWith(`Bearer `) === true ? authorization.slice(`Bearer `.length) : ``));
    const expected = Buffer.from(keyHash);
    return presented.length === expected.length && timingSafeEqual(presented, expected);
};

export const operatorProblemRoutes = ({ config, prisma, now = Date.now }: { readonly config: Pick<Config, "operator">; readonly prisma: PrismaClient; readonly now?: () => number }) => {
    const app = new Hono();
    ingressServer(app)(`operatorProblems`, async (c, kit) => {
        if (config.operator.keyHash === ``) {
            return kit.refuse(404, `this platform hands out no problem list`);
        }
        if (!presentsKey(config.operator.keyHash, c.req.header(`authorization`))) {
            return kit.refuse(401, `the operator's key opens this list`);
        }
        return kit.answer({ problems: await readProblems(prisma, now()) });
    });
    return app;
};
