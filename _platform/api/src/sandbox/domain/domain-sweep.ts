import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { MINUTE_MS } from "../../durations.js";
import { JOB_SANDBOX_DOMAINS, runExclusive } from "../../jobs-lock.js";
import { ownDomainsConfigured, sweepDomains } from "./sandbox-domain.js";

// Boot wiring (main.ts): the domains due a look, every minute, one replica at a time. It finds the records an owner made
// after closing the page, renews certificates, and notices records somebody took away.
export const startDomainSweep = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (!ownDomainsConfigured(config)) {
        return;
    }
    const tick = (): void => {
        void runExclusive(config, JOB_SANDBOX_DOMAINS, async () => {
            await sweepDomains({ prisma, config, logger });
        }).catch((error: unknown) => logger.error({ err: error }, `own domains: the sweep failed`));
    };
    tick();
    // allow(product-polling): a record made in somebody else's DNS announces itself to nobody
    setInterval(tick, MINUTE_MS);
};
