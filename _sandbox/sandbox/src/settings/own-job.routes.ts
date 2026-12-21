import { settingsContract } from "@intentic/sandbox-contract/contracts/settings.contract";
import { roleSetupId, withOwnJobPlaced } from "@intentic/sandbox-contract/models/model-setups";
import { implement, ORPCError } from "@orpc/server";
import { servedModelRoles } from "../agent/models/declared-roles.js";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { settingsDiff } from "../audit/settings-diff.js";
import { outwardActionKeys, settingsPinRefusal } from "../compliance/org-pins.js";
import type { Services } from "../composition.js";
import { callingExtensionIdentity } from "../extensions/runtime/calling-extension.js";

/* AN EXTENSION ARRANGING A JOB IT DECLARES ITSELF (2026-12-21, POST /settings/model-roles/own). Where a job sits on the
   model ladder is the owner's, on Sandbox ▸ Agent ▸ Jobs, and since 2026-12-21 a job on a rung is also one its extension
   may start unasked. Two moves are an extension's own to make, because neither reaches a rung the owner gave none of its
   jobs: beside another of its own jobs, for a job split out of that one (main's CI repair, `pipeline-repair`, split from
   `pipeline-fix`: in a sandbox that placed its jobs the new id would otherwise be on none, and main's repair would stop
   without a word), and off the ladder, to carry an off switch it kept in a setting of its own until then. By its own
   token alone, and only for jobs it declares; an organisation's pin on the settings refuses it as it refuses a save. */

// A settings write committed as it lands (settings.routes.ts `versioned`).
type Versioned = <T>(subject: string, write: () => Promise<T>) => Promise<T>;

export const createOwnJobRoutes = (services: Services, versioned: Versioned) => {
    const i = implement(settingsContract).$context<OrpcContext>();
    return {
        ownJob: i.ownJob.handler(async ({ input, context }) => {
            const identity = await callingExtensionIdentity(services, (name) => context.headers.get(name));
            if (identity === undefined) {
                throw new ORPCError("FORBIDDEN", { message: "only an extension's own token asks this" });
            }
            const roles = await servedModelRoles(services);
            const own = (id: string): boolean => roles.some((role) => role.id === id && role.extension === identity);
            if (!own(input.job) || (input.beside !== undefined && !own(input.beside))) {
                throw new ORPCError("FORBIDDEN", { message: "an extension arranges only the jobs it declares itself" });
            }
            const before = await services.sandboxSettings.get();
            const roleSetups = withOwnJobPlaced(before, roles, input.job, input.beside);
            const after = roleSetups === undefined ? before : { ...before, roleSetups };
            if (roleSetups !== undefined) {
                const pinned = await settingsPinRefusal(services.orgPolicy, after, outwardActionKeys(() => services));
                if (pinned !== undefined) {
                    throw new ORPCError("FORBIDDEN", { message: pinned.error, data: pinned });
                }
                await versioned(`job ${input.job} arranged by ${identity}`, () => services.sandboxSettings.set(after));
                noteAudit({ details: { changed: settingsDiff(before, after) } });
                services.logger.info({ extension: identity, job: input.job, beside: input.beside }, "an extension arranged one of its own jobs on the model ladder");
            }
            const on = roleSetupId(after, input.job, roles.find((role) => role.id === input.job)?.setup);
            return on === undefined ? {} : { on };
        }),
    };
};
