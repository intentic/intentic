import { servicesContract } from "@intentic/sandbox-contract/contracts/services.contract";
import { ServiceSchema } from "@intentic/sandbox-contract/schemas/services";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import type { Services } from "../composition.js";
import { revised, staleAs } from "../store/record-revision.js";
import { stewardOf } from "./steward.js";

// The services unattended work runs as. A maintainer writes automations, so a maintainer may
// name who they run as (the contract's floor); whoever writes one, its runs never reach more than its steward may.

export type ServicesRoutesDeps = Pick<Services, "services" | "accessProfiles" | "members" | "ownerEmail" | "automations" | "s2s" | "controlTokens" | "auth">;

// Why a steward cannot be named (steward.ts).
const stewardRefusal = async (services: ServicesRoutesDeps, address: string): Promise<string | undefined> => {
    const steward = stewardOf(address, await services.ownerEmail(), await services.members.list());
    if (steward.runs) {
        return undefined;
    }
    return steward.why === "gone"
        ? `${address} is neither this sandbox's owner nor one of its people, so a bot acting for them would reach nothing`
        : `${address} does not run agents here, so unattended work cannot act for them`;
};

// Everything still running as a service, named, so a deletion that would leave them reaching nothing says who.
const runningAs = async (services: ServicesRoutesDeps, id: string): Promise<string[]> => {
    const [automations, contacts, tokens] = await Promise.all([services.automations.list(), services.s2s.contacts.list(), services.controlTokens.list()]);
    return [
        ...automations
            .filter((automation) => automation.runAs === id || (automation.senders?.rules.some((rule) => rule.runAs === id) ?? false))
            .map((automation) => `the automation "${automation.id}"`),
        ...contacts.filter((row) => row.grants.task?.runAs === id).map((row) => `the contact "${row.name ?? row.document.name}"`),
        ...tokens.filter((token) => token.runAs === id).map((token) => `the control token "${token.label}"`),
    ];
};

export const createServicesRoutes = (services: ServicesRoutesDeps) => {
    const i = implement(servicesContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async () => ({ services: (await services.services.list()).map(revised) })),
        save: i.save.handler(async ({ input: { revision: base, ...input }, errors }) => {
            const service = { ...input, steward: input.steward.trim().toLowerCase() };
            const refused =
                (await stewardRefusal(services, service.steward)) ??
                (input.profile === undefined || (await services.accessProfiles.get(input.profile)) !== undefined ? undefined : `no such shared access: ${input.profile}`);
            if (refused !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: refused });
            }
            const revision = await services.services.upsertAt(service, base).catch(staleAs(errors.CONFLICT, ServiceSchema));
            services.auth?.connections.revokeBots();
            noteAudit({ target: service.id, details: { profile: service.profile ?? "none" } });
            return { ok: true as const, revision };
        }),
        remove: i.remove.handler(async ({ input }) => {
            const users = await runningAs(services, input.id);
            if (users.length > 0) {
                throw new ORPCError("CONFLICT", { message: `${users.join(", ")} still ${users.length === 1 ? "runs" : "run"} as it; point them elsewhere first` });
            }
            noteAudit({ target: input.id });
            await services.services.remove(input.id);
            return { ok: true as const };
        }),
    };
};
