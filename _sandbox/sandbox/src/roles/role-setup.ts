import {
    MODEL_SETUPS_MAX,
    type ModelSetup,
    type PlacedJob,
    roleSetupId,
    samePins,
    type SetupSettings,
    setupForPins,
    withJobsPlaced,
    withoutJob,
} from "@intentic/sandbox-contract/models/model-setups";
import { type Role, roleJob } from "@intentic/sandbox-contract/schemas/roles";
import { ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { revisionOf, StaleRevision } from "../store/record-revision.js";

/* (2026-12-23) WHERE A ROLE'S CONVERSATIONS RUN: its job (schemas/roles.ts roleJob) on a setup, kept with the Jobs page's
   placements (`roleSetups`) and resolved there like any job's, as an automation's is (automations/automation-rung.ts).
   Until then each role card carried its own list of models, a second copy of what the setups already said, and one an
   automation wearing the role never ran on, since its own job's setup answers first. The editor writes the placement as
   the Jobs page does; a list still sent (an older editor, a script) is moved onto a setup here, the one already holding
   exactly it or a new one named after the role, and one stored before is moved the same way as the daemon starts. */

/** The settings fields a move writes, each whole. */
export interface RoleListWrite {
    readonly modelSetups: ModelSetup[];
    readonly roleSetups: Record<string, string>;
}

export type RoleListMove =
    // The card as stored, without the list it carried; `write` undefined leaves the settings as they are.
    | { readonly kind: "moved"; readonly role: Role; readonly write: RoleListWrite | undefined }
    // Every setup there may be is taken and none holds this list: the card keeps it and runs on it until there is room.
    | { readonly kind: "kept"; readonly role: Role }
    // As above, for a list the card did not hold before: the save is refused with `reason`.
    | { readonly kind: "full"; readonly reason: string };

/**
 * Where saving `sent` puts its job. A card that names no list leaves its job where it is. `known` is every job, which a
 * sandbox that never placed its jobs writes down on their suggestions beside this one, so placing it moves nothing else.
 */
const roleListMove = (settings: SetupSettings, known: readonly PlacedJob[], sent: Role, stored: Pick<Role, "models"> | undefined): RoleListMove => {
    const { models, ...role } = sent;
    if (models === undefined || models.length === 0) {
        return { kind: "moved", role, write: undefined };
    }
    const onto = setupForPins(settings, models, sent.label ?? sent.id);
    if (onto === undefined) {
        return stored?.models !== undefined && samePins(models, stored.models)
            ? { kind: "kept", role: sent }
            : {
                  kind: "full",
                  reason: `the model ladder already has ${MODEL_SETUPS_MAX} rungs, so these models cannot get one of their own: put the role on one of those instead, on Sandbox ▸ Agent ▸ Jobs`,
              };
    }
    const job = roleJob(sent.id);
    const stands = roleSetupId(settings, job) === onto.id && onto.modelSetups === settings.modelSetups;
    return {
        kind: "moved",
        role,
        write: stands ? undefined : { modelSetups: [...onto.modelSetups], roleSetups: withJobsPlaced(settings, known, [job], () => onto.id) },
    };
};

export type RoleSetupDeps = Pick<Services, "roles" | "sandboxSettings" | "logger">;
/** Every job the Jobs page places (capabilities/extension-inventory/declared-roles.ts `servedModelRoles`), handed in: this sits below it. */
export type EveryJob = () => Promise<readonly PlacedJob[]>;

const settingsOf = (move: RoleListMove): Partial<RoleListWrite> => (move.kind === "moved" ? (move.write ?? {}) : {});

/**
 * Saves a card, moving a list of models it carries onto a setup. The card is written first, at the revision the save was
 * made from, so a refused save moves nothing; the move is then worked out again against the settings as they stand.
 * Answers the revision the card is stored at.
 */
export const saveRole = async (services: RoleSetupDeps, everyJob: EveryJob, sent: Role, base: string | undefined): Promise<string> => {
    const { models, ...bare } = sent;
    if (models === undefined || models.length === 0) {
        return services.roles.upsertAt(bare, base);
    }
    const [known, stored, settings] = await Promise.all([everyJob(), services.roles.get(sent.id), services.sandboxSettings.get()]);
    const planned = roleListMove(settings, known, sent, stored);
    if (planned.kind === "full") {
        throw new ORPCError("BAD_REQUEST", { message: planned.reason });
    }
    const revision = await services.roles.upsertAt(planned.role, base);
    if (planned.kind === "moved" && planned.write !== undefined) {
        await services.sandboxSettings.patch((now) => settingsOf(roleListMove(now, known, sent, stored)));
    }
    return revision;
};

/**
 * The lists of models cards carried before roles ran on setups, moved there once as the daemon starts, as a save moves
 * one sent now. The settings are written first: a card whose own write then fails still holds its list, runs on it, and
 * finds the same setup at the next start. One edited meanwhile is left to its own save, and one there is no room for
 * keeps its list and runs on it. No turn waits for this: until its card is written, a role runs on the list it holds.
 */
export const moveRoleListsOntoSetups = async (services: RoleSetupDeps, everyJob: EveryJob): Promise<void> => {
    const holding = (await services.roles.list()).filter((role) => (role.models?.length ?? 0) > 0);
    if (holding.length === 0) {
        return;
    }
    const known = await everyJob();
    for (const card of holding) {
        let move: RoleListMove | undefined;
        await services.sandboxSettings.patch((settings) => {
            move = roleListMove(settings, known, card, card);
            return settingsOf(move);
        });
        if (move?.kind !== "moved") {
            services.logger.warn({ role: card.id }, "role keeps its own models: there is no room for another model setup");
            continue;
        }
        await services.roles.upsertAt(move.role, revisionOf(card)).catch((error: unknown) => {
            if (!(error instanceof StaleRevision)) {
                throw error;
            }
        });
        services.logger.info({ role: card.id }, "role's own models moved onto a model setup");
    }
};

/**
 * A removed role's job taken off its setup, which would otherwise wait for a role of the same id. A settings file that
 * cannot be written keeps it, said in the log: the role is gone either way.
 */
export const forgetRoleJob = async (services: Pick<Services, "sandboxSettings" | "logger">, id: string): Promise<void> => {
    try {
        await services.sandboxSettings.patch((settings) => opt("roleSetups", withoutJob(settings, roleJob(id))));
    } catch (error) {
        services.logger.warn({ err: error, role: id }, "role removed, but its model setup could not be forgotten");
    }
};
