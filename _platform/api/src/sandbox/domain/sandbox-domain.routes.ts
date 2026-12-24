import { apiContract, type SandboxDomainAnswer } from "@intentic/api-contract";
import { parseOwnDomain } from "@intentic/sandbox-contract/ids/own-domain";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../context.js";
import { MINUTE_MS } from "../../durations.js";
import { requireOwnedSandbox } from "../../guards.js";
import { edgeTransports } from "../edge/edge-transports.js";
import { certify, domainTargetOf, domainView, isPlatformName, lookAgain, ownDomainsConfigured, setDomain } from "./sandbox-domain.js";

// A sandbox's own domain as its owner sets it (sandbox-domain.ts). A certificate takes the CA up to a couple of minutes,
// so an order a press starts goes on after its answer, and the editor asks again until the state moves.

const os = implement(apiContract).$context<OrpcContext>();

// How soon after an order that failed a press may place another; the sweep waits longer.
const PRESSED_AGAIN_MS = 2 * MINUTE_MS;

interface Owned {
    readonly id: string;
    readonly tunnelId: string;
    readonly answersOwnDomains: boolean;
}

const answerOf = async ({ prisma, config }: OrpcContext, sandbox: Owned): Promise<SandboxDomainAnswer> => {
    const [row, offered] = await Promise.all([
        prisma.sandboxDomain.findUnique({ where: { sandboxId: sandbox.id } }),
        ownDomainsConfigured(config) ? edgeTransports.servesOwnDomains(config) : false,
    ]);
    return {
        offered,
        supported: sandbox.answersOwnDomains,
        domain: row === null ? null : domainView(domainTargetOf(config, sandbox.tunnelId, row.domain), row, Date.now()),
    };
};

const lookAndOrder = async ({ prisma, config, logger }: OrpcContext, sandbox: Owned): Promise<void> => {
    const row = await prisma.sandboxDomain.findUnique({ where: { sandboxId: sandbox.id } });
    if (row === null) {
        return;
    }
    const deps = { prisma, config, logger };
    const target = domainTargetOf(config, sandbox.tunnelId, row.domain);
    const seen = await lookAgain(deps, row, target);
    if (seen !== undefined) {
        void certify(deps, seen, target, PRESSED_AGAIN_MS).catch((error: unknown) =>
            logger.warn({ domain: row.domain, err: error }, `own domain: the order did not finish`),
        );
    }
};

export const sandboxDomainRoutes = {
    get: os.sandboxDomain.get.handler(async ({ context, input }) => answerOf(context, await requireOwnedSandbox(context, input.sandboxId))),
    set: os.sandboxDomain.set.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        const { config, prisma, logger } = context;
        if (!ownDomainsConfigured(config)) {
            throw new ORPCError(`NOT_FOUND`, { message: `this platform serves no domains of your own` });
        }
        if (sandbox.daemonUrl !== null && !new URL(sandbox.daemonUrl).hostname.endsWith(`.${config.ingress.zone}`)) {
            throw new ORPCError(`CONFLICT`, { message: `this sandbox already answers at an address of its own` });
        }
        const domain = parseOwnDomain(input.domain);
        if (domain === undefined) {
            throw new ORPCError(`BAD_REQUEST`, { message: `that is not a domain, such as dev.example.com` });
        }
        if (isPlatformName(config, domain)) {
            throw new ORPCError(`BAD_REQUEST`, { message: `${domain} is not yours to use` });
        }
        const deps = { prisma, config, logger };
        const row = await setDomain(deps, sandbox, domain);
        void certify(deps, row, domainTargetOf(config, sandbox.tunnelId, domain), PRESSED_AGAIN_MS).catch((error: unknown) =>
            logger.warn({ domain, err: error }, `own domain: the order did not finish`),
        );
        return answerOf(context, sandbox);
    }),
    check: os.sandboxDomain.check.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await lookAndOrder(context, sandbox);
        return answerOf(context, sandbox);
    }),
    remove: os.sandboxDomain.remove.handler(async ({ context, input }) => {
        const sandbox = await requireOwnedSandbox(context, input.sandboxId);
        await context.prisma.sandboxDomain.deleteMany({ where: { sandboxId: sandbox.id } });
        return answerOf(context, sandbox);
    }),
};
