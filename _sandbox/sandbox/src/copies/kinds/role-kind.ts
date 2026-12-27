import { join } from "node:path";
import { isBuiltInRole, type Role, roleJob, RoleSchema } from "@intentic/sandbox-contract/schemas/roles";
import { AccessProfileSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import { type SetupSettings, withJobsPlaced, withoutJob } from "@intentic/sandbox-contract/models/model-setups";
import type { CopyNext } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { servedModelRoles, type JobsHost } from "../../capabilities/extension-inventory/declared-roles.js";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { opt } from "../../opt.js";
import { roleKitDir } from "../../roles/role-kit.js";
import { forgetRoleJob } from "../../roles/role-setup.js";
import { refuseUnlessRemovable } from "../../roles/role-wearers.js";
import type { CopyKind, ListedItem } from "../kind.js";
import { exists, LISTED_AT_ONCE, putFolder, putFolderBack, readFolder } from "./folders.js";
import { jobModelsKey, jobModelsOf, type JobModels, JobModelsSchema, setupHere, withoutAccounts } from "./job-models.js";
import { type KeptDeps, keptAs } from "./kept.js";
import { limitKey, limitWrites, type RoleLimit, RoleLimitSchema, type RoleLimitDeps, roleLimitsReader, undoLimitWrites } from "./role-limits.js";

// THE ROLES CONVERSATIONS WEAR: the card, its own prompt, skills and tools, the models it runs on, and the limits it is
// held to. Left out: the two roles every sandbox has; the accounts and connections it speaks through, which are items of
// their own (one that is not here is named); which people have an assistant of it, which is each sandbox's own.

export type RoleKindDeps = KeptDeps & RoleLimitDeps & JobsHost & Pick<Services, "roles" | "sandboxSettings" | "members" | "logger">;

const nameOf = (id: string): string => RoleSchema.shape.id.parse(id.slice("role:".length));

const DocumentSchema = z.object({ role: RoleSchema, models: JobModelsSchema.optional(), limits: z.array(RoleLimitSchema) });
const BeforeSchema = z.object({
    role: RoleSchema.optional(),
    // The setup its job is on, by the id it has here.
    setup: z.string().optional(),
    kit: z.boolean(),
    limits: z.array(AccessProfileSchema),
    // Of those, the ones that are not here yet.
    made: z.array(z.string()),
    unknownAccounts: z.boolean(),
});
const UndoSchema = z.object({ kept: z.string(), kit: z.string() });

// A card from before roles ran on setups still carries its own list, where there was no room for another setup.
const bare = ({ models: _models, ...role }: Role): Role => role;

export const roleKind = (deps: RoleKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    const { root } = deps.workspace;
    const modelsOf = (role: Role, settings: SetupSettings): JobModels | undefined =>
        role.models !== undefined && role.models.length > 0
            ? { pins: withoutAccounts(role.models), name: role.label ?? role.id }
            : jobModelsOf(settings, roleJob(role.id));
    const partsOf = (role: Role, settings: SetupSettings, limits: readonly RoleLimit[], kit: string | undefined): readonly string[] => [
        canon(bare(role)),
        canon(jobModelsKey(modelsOf(role, settings))),
        canon([...new Set(limits.map(limitKey))].toSorted()),
        kit ?? "",
    ];
    const roleThere = async (id: string): Promise<Role> => {
        const role = await deps.roles.get(nameOf(id));
        if (role === undefined) {
            throw new Error("This role is no longer there.");
        }
        return role;
    };

    // Onto the setup that holds its models here, made where none does; false when there is no room for another.
    const placeModels = async (name: string, models: JobModels | undefined): Promise<boolean> => {
        if (models === undefined) {
            await forgetRoleJob(deps, name);
            return true;
        }
        const known = await servedModelRoles(deps);
        let placed = true;
        await deps.sandboxSettings.patch((settings) => {
            const onto = setupHere(settings, models);
            placed = onto !== undefined;
            return onto === undefined
                ? {}
                : { modelSetups: [...onto.modelSetups], roleSetups: withJobsPlaced(settings, known, [roleJob(name)], () => onto.id) };
        });
        return placed;
    };

    const leftToDo = async (role: Role, unknownAccounts: boolean, modelsPlaced: boolean): Promise<CopyNext | undefined> => {
        const here = new Set((await deps.capabilities.list()).map((capability) => capability.id));
        const missing = role.capabilities.filter((name) => !here.has(name));
        if (missing.length > 0) {
            return { kind: "add-credential", note: `It speaks through ${missing.join(", ")}, not connected here yet.`.slice(0, 300) };
        }
        if (unknownAccounts) {
            return { kind: "sign-in", note: "It may use only AI accounts that are not here yet. Choose them for it under Access." };
        }
        return modelsPlaced
            ? undefined
            : { kind: "turn-on", note: "There is no room for another model setup here. Choose the models it runs on under Jobs." };
    };

    return {
        kind: "role",
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const [roles, limitsOf, settings] = await Promise.all([deps.roles.list(), roleLimitsReader(deps), deps.sandboxSettings.get()]);
            return await Promise.all(
                roles
                    .filter((role) => !isBuiltInRole(role.id))
                    .map(async (role): Promise<ListedItem> => {
                        const kit = await readFolder(roleKitDir(root, role.id), { limit: LISTED_AT_ONCE });
                        return {
                            id: `role:${role.id}`,
                            label: role.label ?? role.id,
                            ...opt("detail", role.brief),
                            credentials: false,
                            ...opt("bytes", kit?.bytes),
                            // A kit too large to read while a list waits is measured.
                            ...(kit !== undefined && kit.digest === undefined
                                ? {}
                                : { fingerprint: fingerprint(...partsOf(role, settings, limitsOf(role.id), kit?.digest)) }),
                        };
                    }),
            );
        },
        measure: async (id, { fingerprint }) => {
            const role = await roleThere(id);
            const [kit, settings, limitsOf] = await Promise.all([
                readFolder(roleKitDir(root, role.id)),
                deps.sandboxSettings.get(),
                roleLimitsReader(deps),
            ]);
            return { ...opt("bytes", kit?.bytes), fingerprint: fingerprint(...partsOf(role, settings, limitsOf(role.id), kit?.digest)) };
        },
        pack: async (id) => {
            const role = await roleThere(id);
            const kit = roleKitDir(root, role.id);
            const [settings, limitsOf, hasKit] = await Promise.all([deps.sandboxSettings.get(), roleLimitsReader(deps), exists(kit)]);
            return {
                document: { role: bare(role), ...opt("models", modelsOf(role, settings)), limits: limitsOf(role.id) },
                trees: hasKit ? [{ name: "kit", from: kit, onto: "workspace" }] : [],
            };
        },
        place: async (placing) => {
            const { role, models, limits } = DocumentSchema.parse(placing.document);
            if (isBuiltInRole(role.id)) {
                throw new Error("Every sandbox has this role of its own.");
            }
            const kit = roleKitDir(root, role.id);
            const { was, undo } = await kept.before(placing, async () => {
                const [stored, settings, planned, profiles] = await Promise.all([
                    deps.roles.get(role.id),
                    deps.sandboxSettings.get(),
                    limitWrites(deps, role.id, limits),
                    deps.accessProfiles.list(),
                ]);
                const held = new Set(profiles.map((profile) => profile.id));
                return {
                    ...opt("role", stored),
                    ...opt("setup", settings.roleSetups?.[roleJob(role.id)]),
                    kit: await exists(kit),
                    limits: planned.writes,
                    made: planned.writes.filter((profile) => !held.has(profile.id)).map((profile) => profile.id),
                    unknownAccounts: planned.unknownAccounts,
                };
            });
            // The limits first, so no conversation wears the role without them.
            for (const profile of was.limits) {
                await deps.accessProfiles.upsert(profile);
            }
            const aside = join(await placing.keep("workspace"), "kit");
            await putFolder({ staged: placing.tree("kit"), to: kit, aside, had: was.kit });
            await deps.roles.upsert(role);
            const modelsPlaced = await placeModels(role.id, models);
            return { undo: { ...undo, kit: aside }, ...opt("next", await leftToDo(role, was.unknownAccounts, modelsPlaced)) };
        },
        undo: async (id, undo) => {
            const name = nameOf(id);
            const { kit: aside } = UndoSchema.parse(undo);
            const { role, setup, kit, limits, made } = await kept.open(id, undo);
            if (role === undefined) {
                await refuseUnlessRemovable(deps, name);
                await deps.roles.remove(name);
            } else {
                await deps.roles.upsert(role);
            }
            await putFolderBack({ to: roleKitDir(root, name), aside, had: kit });
            const known = await servedModelRoles(deps);
            await deps.sandboxSettings.patch((settings) =>
                setup === undefined
                    ? opt("roleSetups", withoutJob(settings, roleJob(name)))
                    : { roleSetups: withJobsPlaced(settings, known, [roleJob(name)], () => setup) },
            );
            // Last, so the role is never here without the limits it came with.
            await undoLimitWrites(
                deps,
                name,
                limits.map((profile) => ({ id: profile.id, made: made.includes(profile.id) })),
            );
        },
    };
};
