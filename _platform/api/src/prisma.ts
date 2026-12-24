import { PrismaClient } from "@intentic/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Config } from "./config.js";

// How long a query waits for a connection of the pool before it fails. pg waits for good unless told, so under a flood
// every request behind it was held open too, and answered minutes later to browsers that had left.
const CONNECTION_WAIT_MS = 30_000;

// One PrismaClient per process, backed by the pg driver adapter (same pattern as the
// reference stack). The connection string and pool cap come from validated config.
export const createPrisma = (config: Config): PrismaClient => {
    const adapter = new PrismaPg({
        connectionString: config.database.url,
        max: config.database.poolMax,
        connectionTimeoutMillis: CONNECTION_WAIT_MS,
    });
    return new PrismaClient({ adapter });
};
