import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { errorMessage } from "@intentic/base/errors";
import type { ArrivalItem, ArrivalReport } from "@intentic/sandbox-contract/state/arrival";
import type { DefinitionDiff, DefinitionExport, SandboxDefinition } from "@intentic/sandbox-contract/state/definition";
import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import { askedHardware, type MachineHardware } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../composition.js";
import { syncEndpointCompat } from "../endpoints/endpoint-translator.js";
import { draftsDir } from "../environment/environment.js";
import { hardwareWords, lackingHardware, readHardwareNeeds, writeHardwareNeeds } from "../environment/hardware/hardware-needs.js";
import { NIX_ATTR, NIX_PACKAGES } from "../environment/nix/nix-declaration.js";
import { declaredNixPackages } from "../environment/nix/nix-profile.js";
import { composeEnvironment } from "../environment/overlay.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";
import { isValidRepoId } from "../workspace/layout/repo-discovery.js";
import { canon, definedSettings, definitionDiff, deriveDefinition, emitDefinitionToml, parseDefinitionToml } from "./definition.js";
import { withoutTokens } from "./definition-tokens.js";
import { type AdoptionDocuments, adoptWorkspaceRemote, workspaceIsPristine, workspaceRemoteUrl } from "./workspace-repo.js";

// Parser and apply loop for sandbox.toml, one of the arrival pipeline's four sources. Apply re-derives its checklist
// from the held document, never the wire plan; nothing lands verbatim, so it's all editable afterward. Lands beside
// what a sandbox already has, never over it; the overlay lands as a draft, not an approved custom section.

const dockerfileOf = (definition: SandboxDefinition): string => (definition.environment.dockerfile ?? "").trim();

// Derived fresh on every call, so plan and apply can't disagree. Every row is `recommended: true` with no `secrets`, by
// construction: a definition states a shape its owner already chose, and only secret names travel.
export const definitionItems = async (services: Services, definition: SandboxDefinition): Promise<ArrivalItem[]> => {
    const items: ArrivalItem[] = [];
    const row = (entry: Omit<ArrivalItem, "recommended" | "secrets">): ArrivalItem => ({ ...entry, recommended: true, secrets: [] });
    // Workspace goes first: a repo cloned before it would block the tree's own checkout over that directory.
    const workspace = definition.workspace;
    if (workspace !== undefined) {
        const published = await workspaceRemoteUrl(services.workspace.root);
        const pristine = await workspaceIsPristine(services.workspace.root);
        items.push(row({
            id: "workspace",
            group: "workspace",
            label: "The workspace itself",
            detail: `${workspace.remote}${workspace.ref === undefined ? "" : ` @ ${workspace.ref}`}; its notes, skills, roles, designs and approvals land in /work`,
            applicable: published === undefined && pristine,
            ...(published !== undefined
                ? { reason: `this workspace is already published at ${published}; a definition lands beside what is there, never over it` }
                : pristine
                  ? {}
                  : { reason: "this workspace already has a history of its own; a definition lands beside what is there, never over it" }),
        }));
    }
    for (const repo of definition.repositories) {
        const invalid = !isValidRepoId(repo.id);
        const exists = !invalid && (await pathExists(join(services.workspace.root, repo.id)));
        items.push(row({
            id: `repo:${repo.id}`,
            group: "repo",
            label: `Repository ${repo.id}`,
            detail: `${repo.remote}${repo.ref === undefined ? "" : ` @ ${repo.ref}`}`,
            applicable: !invalid && !exists,
            ...(invalid
                ? { reason: "not a valid repository id for this workspace" }
                : exists
                  ? { reason: "already in the workspace; a definition lands beside what is there, never over it" }
                  : {}),
        }));
    }
    if (dockerfileOf(definition) !== "") {
        items.push(row({
            id: "environment",
            group: "environment",
            label: "Environment overlay",
            detail: "Lands as a proposal on the Environment card; nothing builds until you approve it and rebuild.",
            applicable: true,
        }));
    }
    const hardware = askedHardware(definition.environment.hardware);
    if (hardware !== undefined) {
        const here = await readHardwareNeeds(services.workspace.root);
        const own = here !== undefined && canon(here) !== canon(hardware);
        items.push(row({
            id: "hardware",
            group: "environment",
            label: "Hardware needs",
            detail: `${hardwareWords(hardware)}; work is only placed on machines that have it`,
            applicable: !own,
            ...(own ? { reason: `this sandbox already asks a computer for ${hardwareWords(here)}` } : {}),
        }));
    }
    for (const capability of definition.capabilities) {
        const exists = (await services.capabilities.get(capability.id)) !== undefined;
        items.push(row({
            id: `capability:${capability.id}`,
            group: "capability",
            label: `Connection ${capability.id}`,
            detail: `${capability.kind}; lands unauthenticated, waiting for its credential`,
            applicable: !exists,
            ...(exists ? { reason: "a connection with this id already exists" } : {}),
        }));
    }
    const settingsKeys = Object.keys(definedSettings(definition)).toSorted();
    if (settingsKeys.length > 0) {
        items.push(row({
            id: "settings",
            group: "settings",
            label: "Agent settings",
            detail: settingsKeys.join(", "),
            applicable: true,
        }));
    }
    return items;
};

// What no apply can do for the owner, stated at preview time and again on the report: a checklist that looks complete
// is worse than one that visibly isn't. `here` is what this sandbox has to work with (hosts/hardware-here.ts).
export const definitionActions = (definition: SandboxDefinition, here: MachineHardware): NeedsAction[] => {
    const actions: NeedsAction[] = [];
    const lacking = lackingHardware(askedHardware(definition.environment.hardware), here);
    if (lacking !== undefined) {
        actions.push({
            subject: "Hardware this sandbox does not have",
            detail: `The environment needs ${lacking}. Everything still lands, but what uses that hardware will not work here: give this sandbox more of its computer, move it to one that has it, or add one as a runner.`,
        });
    }
    // Generic, since the tree isn't fetched yet to know what specifically got switched off; the report names the
    // specifics.
    if (definition.workspace !== undefined) {
        actions.push({
            subject: "What the workspace brings arrives switched off",
            detail: "A workspace repo carries a sandbox's own way of working. Anything in it that acts by itself — automations, workspace extensions, an environment overlay — lands disabled or as a proposal, and the report names each one so you can turn on what you trust.",
        });
    }
    if (dockerfileOf(definition) !== "") {
        actions.push({
            subject: "Approve and rebuild the environment",
            detail: "The overlay lands as a proposal. Review it on the Environment card, approve it, then run the rebuild command the card shows; until then this sandbox stays on its current image.",
        });
    }
    const nix = definition.environment.nix;
    if (nix !== undefined) {
        const packages = declaredNixPackages(nix[NIX_PACKAGES] ?? "").filter((attr) => NIX_ATTR.test(attr));
        actions.push({
            subject: "Install its Nix packages",
            detail: `${packages.length === 0 ? "Its Nix list is written by hand." : `Ask an agent to run \`environment nix add ${packages.join(" ")}\`.`} What was written by hand, such as an accepted licence, is in the file under [environment.nix]: read it, then ask for it to be added first.`,
        });
    }
    if (definition.capabilities.length > 0) {
        actions.push({
            subject: "Reconnect capabilities",
            detail: `Each connection arrives listed but unauthenticated. Open these on the Connections page and enter the credential each one asks for: ${definition.capabilities.map((capability) => `${capability.id} (${capability.kind})`).join(", ")}.`,
        });
    }
    if (definition.secrets.length > 0) {
        actions.push({
            subject: "Enter secret values",
            detail: `Secret names travel, values never do. Store values for: ${definition.secrets.join(", ")}.`,
        });
    }
    return actions;
};

// Exported apart from the arrival surface: the boot chain's definitionSeed applies everything applicable with no browser
// involved, using the same report shape either caller renders or logs. `documents` are the stores' documents a workspace
// arrival reads its staged files through, handed in by callers above the stores that own them, as `here` is by callers above
// the hardware it is read from.
export const applyDefinitionItems = async (
    services: Services,
    definition: SandboxDefinition,
    pick: (item: ArrivalItem) => boolean,
    documents: AdoptionDocuments,
    here: MachineHardware,
): Promise<ArrivalReport> => {
    const items = await definitionItems(services, definition);
    const applied: ArrivalReport["applied"] = [];
    const failed: ArrivalReport["failed"] = [];
    // What the workspace arrival switched off, learned only by doing it, added to the report.
    const gated: NeedsAction[] = [];
    // Whether the environment item will already park this overlay as a proposal: if so, a workspace carrying the
    // identical custom section must not park a second copy, or the composed proposal installs it twice.
    const overlayHandledBySection = items.some((item) => item.id === "environment" && item.applicable && pick(item));
    let touchedCapabilities = false;
    for (const item of items) {
        if (!item.applicable || !pick(item)) {
            continue;
        }
        try {
            if (item.group === "workspace") {
                const workspace = definition.workspace;
                if (workspace === undefined) {
                    throw new Error("the held definition no longer names a workspace");
                }
                const arrival = await adoptWorkspaceRemote(services, workspace, { overlayHandledBySection, ...documents });
                gated.push(...arrival.actions);
                // A delivered capability manifest converges like an upserted one; handled once after the loop.
                touchedCapabilities = true;
            } else if (item.group === "repo") {
                const repo = definition.repositories.find((entry) => `repo:${entry.id}` === item.id);
                if (repo === undefined) {
                    throw new Error("the held definition no longer names this repository");
                }
                // A nested id ("clients/foo") may need its parent dir made first; git creates the leaf, not the path.
                await mkdir(dirname(join(services.workspace.root, repo.id)), { recursive: true });
                await services.git.clone(services.workspace.root, repo.id, repo.remote, {
                    ...(repo.ref === undefined ? {} : { branch: repo.ref }),
                    separateGitDir: repoGitDir(services.config.historyRoot, repo.id),
                });
            } else if (item.id === "hardware") {
                await writeHardwareNeeds(services.workspace.root, definition.environment.hardware ?? {});
            } else if (item.group === "environment") {
                // Draft path, not the approved custom section; composeEnvironment folds it into the proposal to review.
                await services.files.write(join(draftsDir(services), "definition.Dockerfile"), `${dockerfileOf(definition)}\n`);
            } else if (item.group === "capability") {
                const capability = definition.capabilities.find((entry) => `capability:${entry.id}` === item.id);
                if (capability === undefined) {
                    throw new Error("the held definition no longer names this connection");
                }
                // Manifest entry only: no handler runs, since handlers assume a credential a definition never carries.
                await services.capabilities.upsert(capability);
                touchedCapabilities = true;
            } else {
                await services.sandboxSettings.patch(() => definedSettings(definition));
            }
            applied.push({ id: item.id, group: item.group, label: item.label });
        } catch (error) {
            failed.push({ id: item.id, label: item.label, error: errorMessage(error) });
        }
    }
    if (touchedCapabilities) {
        // Converges once after the loop, folding fragments into the overlay and updating the translator.
        await composeEnvironment(services);
        await syncEndpointCompat(services);
    }
    services.history.notifyUserWrite();
    // `refused` stays empty: a definition is parsed in full or rejected outright, no partial middle case.
    return { applied, failed, refused: [], needsAction: [...definitionActions(definition, here), ...gated] };
};

// Replaces settings rather than merging beside them: a runner's parent is its whole authority, so keys it no longer
// sets must revert to default via schema parsing. Returns the keys now holding non-default values.
export const adoptDefinitionSettings = async (services: Pick<Services, "sandboxSettings">, definition: SandboxDefinition): Promise<string[]> => {
    const given = definedSettings(definition);
    await services.sandboxSettings.set(SandboxSettingsSchema.parse(given));
    return Object.keys(given).toSorted();
};

// Both `derive` and `diff` only read: one emits what this sandbox is, the other compares it to a file; applying a
// definition is the arrival pipeline's job, not this interface's.
export interface Definitions {
    // Live sandbox as sandbox.toml, derived on every call.
    readonly derive: () => Promise<DefinitionExport>;
    // Where this sandbox stands relative to a definition file, one line per difference.
    readonly diff: (toml: string) => Promise<DefinitionDiff>;
}

export const createDefinitions = (services: Services): Definitions => ({
    derive: async () => {
        const { definition, omitted } = await deriveDefinition(services);
        return { toml: emitDefinitionToml(definition, omitted), omitted };
    },
    diff: async (toml) => {
        // A file exported before its tokens were left out is compared as it would be written now.
        const { definition: target } = withoutTokens(parseDefinitionToml(toml));
        const { definition: current } = await deriveDefinition(services);
        return { differences: definitionDiff(current, target) };
    },
});
