import { basename, join } from "node:path";
import { extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import { CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { ExtensionConfigSchema } from "@intentic/sandbox-contract/schemas/git-installs";
import type { CopyNext } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { capabilityCtx } from "../../capabilities/capability.js";
import { invalidateContributions } from "../../capabilities/contributions.js";
import { workspaceExtensionsRoot } from "../../capabilities/extension-dirs.js";
import {
    forgetExtensionEnablement,
    readExtensionEnablement,
    writeExtensionEnablement,
} from "../../capabilities/extension-inventory/extension-enablement.js";
import { comesOn, extensionInventory, type InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { composeEnvironment, rebuildNeeded } from "../../environment/overlay.js";
import { approveAndConverge } from "../../extensions/extension-approve.js";
import { startAutoStartProcesses, stopExtensionProcesses } from "../../extensions/extension-processes.js";
import { planExtensionRemoval, removeExtension, unapproveExtension } from "../../extensions/extension-removal.js";
import { forgetExtensionSettings, readAllExtensionSettings, writeExtensionSettings } from "../../extensions/extension-settings.js";
import { forgetUpdatePolicy, readUpdatePolicies, writeUpdatePolicy } from "../../extensions/extension-update-policy.js";
import { applyAndStore, convergeAfterConnectionChange } from "../../hub/connection-install.js";
import { opt, present } from "../../opt.js";
import type { CopyKind, CopyListing, ListedItem, Placing } from "../kind.js";
import { exists, type FolderReading, LISTED_AT_ONCE, putFolder, putFolderBack, readFolder } from "./folders.js";
import { keptAs } from "./kept.js";

/* WHAT WAS ADDED TO THE EDITOR AND TO AGENTS: an extension installed from its repository, at the commit it is on and fetched
   from there again; one written in the sandbox, as its folder; and for one that came with the product only what somebody set
   on it. With each go its switch, its settings and its own answer about updates. Left out: a source checkout it is pointed at
   while it is worked on; what it stored for itself and how often it was used; the connections made from its cards, which are
   items of their own. */

const PolicySchema = z.object({ updates: z.enum(["notify", "agent", "auto"]).optional(), advisories: z.enum(["auto-disable", "notify"]).optional() });
const SettingsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
type Settings = z.infer<typeof SettingsSchema>;

const CodeSchema = z.discriminatedUnion("from", [
    z.object({ from: z.literal("repository"), id: z.string(), config: ExtensionConfigSchema }),
    z.object({ from: z.literal("folder"), name: z.string().regex(/^[A-Za-z0-9][\w.-]*$/), approved: z.boolean() }),
    z.object({ from: z.literal("product") }),
]);
type Code = z.infer<typeof CodeSchema>;

const ChoicesSchema = z.object({ enabled: z.boolean(), policy: PolicySchema, settings: SettingsSchema, secretKeys: z.array(z.string()) });
type Choices = z.infer<typeof ChoicesSchema>;

const DocumentSchema = z.object({
    identity: z.string().regex(/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/),
    code: CodeSchema,
    choices: ChoicesSchema,
    withoutKeys: z.boolean(),
});

const BeforeSchema = z.object({ code: CodeSchema.optional(), choices: ChoicesSchema.optional(), folder: z.string().optional() });

interface Here {
    readonly identity: string;
    readonly extension: InstalledExtension;
    readonly code: Code;
    readonly choices: Choices;
}

const secretsOf = ({ settings, secretKeys }: Choices): Settings =>
    Object.fromEntries(Object.entries(settings).filter(([key, value]) => secretKeys.includes(key) && value !== ""));
const openOf = ({ settings, secretKeys }: Choices): Settings =>
    Object.fromEntries(Object.entries(settings).filter(([key]) => !secretKeys.includes(key)));

const extensionsHere = async (services: Services): Promise<Map<string, Here>> => {
    const { root } = services.workspace;
    const [inventory, capabilities, enablement, policies, settings] = await Promise.all([
        extensionInventory(services),
        services.capabilities.list(),
        readExtensionEnablement(root),
        readUpdatePolicies(root),
        readAllExtensionSettings(root, services.extensionSecretVault),
    ]);
    const codeOf = (extension: InstalledExtension, approved: boolean): Code | undefined => {
        if (extension.source === "builtin") {
            return { from: "product" };
        }
        if (extension.source === "workspace") {
            return { from: "folder", name: basename(extension.dir), approved };
        }
        const entry = capabilities.find((capability) => capability.id === extension.id);
        return entry?.kind === "extension" ? { from: "repository", id: entry.id, config: entry.config } : undefined;
    };
    const found = new Map<string, Here>();
    const every = [
        ...inventory.extensions.map((extension) => ({ extension, approved: true })),
        ...inventory.pending.map((extension) => ({ extension, approved: false })),
    ];
    for (const { extension, approved } of every) {
        const identity = extensionIdOf(extension.manifest);
        const code = codeOf(extension, approved);
        // A second copy of one shares its switch and its settings with the first.
        if (code !== undefined && !found.has(identity)) {
            const secretKeys = (extension.manifest.contributes?.settings ?? [])
                .filter((setting) => setting.secret === true)
                .map((setting) => setting.key);
            const choices = {
                enabled: enablement[identity] ?? comesOn(extension),
                policy: present(policies[identity] ?? {}),
                settings: settings[identity] ?? {},
                secretKeys,
            };
            found.set(identity, { identity, extension, code, choices });
        }
    }
    return found;
};

const folderOf = async ({ code, extension }: Here, all: boolean): Promise<FolderReading | undefined> =>
    code.from === "folder" ? await readFolder(extension.dir, all ? {} : { limit: LISTED_AT_ONCE }) : undefined;

const isSet = ({ code, choices, extension }: Here): boolean =>
    code.from !== "product" || choices.enabled !== comesOn(extension) || Object.keys(choices.policy).length > 0 || Object.keys(choices.settings).length > 0;

const itemOf = ({ identity, extension, code, choices }: Here, folder: FolderReading | undefined, { fingerprint }: CopyListing): ListedItem => {
    // What it is called in this sandbox's list of connections is not what it is.
    const compared =
        code.from === "repository"
            ? { from: code.from, config: code.config }
            : code.from === "folder"
              ? { from: code.from, approved: code.approved }
              : code;
    const from = { repository: "", folder: "Written in the sandbox", product: "Its settings" }[code.from];
    const parts = [canon(compared), canon({ enabled: choices.enabled, policy: choices.policy, settings: choices.settings }), folder?.digest ?? ""];
    return {
        id: `extension:${identity}`,
        label: extensionTitleOf(extension.manifest),
        detail: [`${extension.manifest.publisher} ${extension.manifest.version}`, from, choices.enabled ? "" : "Switched off"]
            .filter((part) => part !== "")
            .join(" · "),
        credentials: (code.from === "repository" && code.config.token !== undefined) || Object.keys(secretsOf(choices)).length > 0,
        ...opt("bytes", folder?.bytes),
        ...opt("changedAt", folder?.changedAt),
        ...(folder !== undefined && folder.digest === undefined ? {} : { fingerprint: fingerprint(...parts) }),
    };
};

const writeChoices = async (services: Services, identity: string, { enabled, policy, settings, secretKeys }: Choices): Promise<void> => {
    const { root } = services.workspace;
    // Only what differs from how it comes is written, so one installed again later is on (or, an app of the image's, off).
    const own = (await extensionInventory(services)).extensions.find((extension) => extensionIdOf(extension.manifest) === identity);
    const isAsItComes = enabled === (own === undefined || comesOn(own));
    await (isAsItComes ? forgetExtensionEnablement(root, identity) : writeExtensionEnablement(root, identity, enabled));
    await forgetUpdatePolicy(root, identity);
    if (Object.keys(policy).length > 0) {
        await writeUpdatePolicy(root, identity, present(policy));
    }
    await (Object.keys(settings).length === 0
        ? forgetExtensionSettings(root, services.extensionSecretVault, identity)
        : writeExtensionSettings(root, services.extensionSecretVault, identity, settings, new Set(secretKeys)));
};

// What runs of it follows its code and its switch, as the Extensions page brings it in step.
const bringInStep = async (services: Services, identity: string): Promise<Here | undefined> => {
    invalidateContributions();
    const here = (await extensionsHere(services)).get(identity);
    if (here !== undefined && (here.code.from !== "folder" || here.code.approved)) {
        await (here.extension.enabled
            ? startAutoStartProcesses(services, here.extension)
            : Promise.resolve(stopExtensionProcesses(services, here.extension.id, here.extension.manifest)));
    }
    services.extensionBackend.restart();
    await convergeAfterConnectionChange(services, "extension");
    return here;
};

const install = async (services: Services, code: Extract<Code, { from: "repository" }>, say: Placing["say"]): Promise<void> => {
    const entry = CapabilitySchema.parse({ id: code.id, kind: "extension", config: code.config });
    for await (const frame of applyAndStore(services, capabilityCtx(services), entry)) {
        const said = frame["message"];
        if (frame.kind === "log" && typeof said === "string") {
            say({ detail: said.slice(0, 200) });
        }
    }
};

// The owner's yes there, or here before: the folder runs with the powers it declares only once it is said again here.
const approve = async (services: Services, identity: string, approved: boolean): Promise<void> => {
    invalidateContributions();
    if (!approved) {
        await unapproveExtension(services, identity);
        return;
    }
    await approveAndConverge(
        services,
        (await extensionInventory(services)).pending.filter((extension) => extensionIdOf(extension.manifest) === identity),
    );
};

const refuseOther = (code: Code, here: Here | undefined): void => {
    if (code.from === "product" && here === undefined) {
        throw new Error("This sandbox does not have this extension yet. Update the sandbox first.");
    }
    if (here !== undefined && code.from !== "product" && here.code.from !== "product" && here.code.from !== code.from) {
        throw new Error(
            here.code.from === "folder"
                ? "This sandbox has a copy of it that was written here. Remove that one first."
                : "This sandbox has it installed from its repository. Remove that one first.",
        );
    }
};

const identityOf = (id: string): string => id.slice("extension:".length);

export const extensionKind = (services: Services): CopyKind => {
    const kept = keptAs(services, BeforeSchema);
    const { root } = services.workspace;
    const there = async (id: string): Promise<Here> => {
        const here = (await extensionsHere(services)).get(identityOf(id));
        if (here === undefined) {
            throw new Error("This extension is no longer there.");
        }
        return here;
    };
    const freeId = async (wanted: string): Promise<string> => {
        const taken = new Set((await services.capabilities.list()).map((capability) => capability.id));
        return [wanted, ...Array.from({ length: taken.size + 1 }, (_, at) => `${wanted}-${String(at + 2)}`)].find((id) => !taken.has(id)) ?? wanted;
    };
    const freeFolder = async (wanted: string, identity: string): Promise<string> =>
        (await exists(join(workspaceExtensionsRoot(root), wanted))) ? identity : wanted;
    const putFolderHere = async (folder: Parameters<typeof putFolder>[0]): Promise<void> => {
        await putFolder(folder);
        // The owner's files, written as an edit of theirs is.
        services.history.notifyUserWrite();
    };

    return {
        kind: "extension",
        withoutCredentials: true,
        oneAtATime: true,
        list: async (listing) =>
            await Promise.all(
                [...(await extensionsHere(services)).values()].filter(isSet).map(async (here) => itemOf(here, await folderOf(here, false), listing)),
            ),
        measure: async (id, listing) => {
            const here = await there(id);
            const { bytes, changedAt, fingerprint } = itemOf(here, await folderOf(here, true), listing);
            return { ...opt("bytes", bytes), ...opt("changedAt", changedAt), ...opt("fingerprint", fingerprint) };
        },
        pack: async (id, { credentials }) => {
            const here = await there(id);
            const { identity, extension, choices } = here;
            const holds = itemOf(here, undefined, { fingerprint: () => "", signal: new AbortController().signal }).credentials;
            const withoutKeys = !credentials && holds;
            const { token: _token, ...open } = here.code.from === "repository" ? here.code.config : {};
            const code = withoutKeys && here.code.from === "repository" ? { ...here.code, config: open } : here.code;
            return {
                document: { identity, code, choices: withoutKeys ? { ...choices, settings: openOf(choices) } : choices, withoutKeys },
                trees: here.code.from === "folder" ? [{ name: "extension", from: extension.dir, onto: "workspace" }] : [],
            };
        },
        place: async (placing) => {
            const { identity, code, choices, withoutKeys } = DocumentSchema.parse(placing.document);
            const here = (await extensionsHere(services)).get(identity);
            const { was, undo } = await kept.before(placing, async () => {
                refuseOther(code, here);
                const folder =
                    code.from === "folder" ? (here?.code.from === "folder" ? here.code.name : await freeFolder(code.name, identity)) : undefined;
                return { ...opt("code", here?.code), ...opt("choices", here?.choices), ...opt("folder", folder) };
            });
            // Its own keys go on beside the same settings, and only the same: a changed address would be sent them.
            const ours = was.choices !== undefined && canon(openOf(was.choices)) === canon(openOf(choices)) ? secretsOf(was.choices) : {};
            const keys = withoutKeys ? ours : {};
            // Switched off before its code is here, so one that was off there never runs here.
            await writeChoices(services, identity, { ...choices, settings: { ...choices.settings, ...keys } });
            const aside = join(await placing.keep("workspace"), "extension");
            if (code.from === "repository") {
                const id = here?.code.from === "repository" ? here.code.id : await freeId(code.id);
                // The same commit from the same place is not fetched twice.
                if (here?.code.from !== "repository" || canon(here.code.config) !== canon(code.config)) {
                    await install(services, { ...code, id }, placing.say);
                }
            } else if (code.from === "folder") {
                const to = join(workspaceExtensionsRoot(root), was.folder ?? code.name);
                await putFolderHere({ staged: placing.tree("extension"), to, aside, had: was.code?.from === "folder" });
                await approve(services, identity, code.approved);
            }
            const now = await bringInStep(services, identity);
            const next = async (): Promise<CopyNext | undefined> => {
                if (code.from === "folder" && !code.approved) {
                    return { kind: "turn-on", note: "It waits for your yes under Extensions, as it did there." };
                }
                if (withoutKeys && Object.keys(ours).length === 0) {
                    return { kind: "add-credential", note: "Enter its keys again under Extensions." };
                }
                const image = now?.extension.enabled === true && now.extension.manifest.contributes?.environment !== undefined;
                return image && (await rebuildNeeded(services)) ? { kind: "rebuild" } : undefined;
            };
            return { undo: { ...undo, aside }, ...opt("next", await next()) };
        },
        undo: async (id, undo) => {
            const identity = identityOf(id);
            const { aside } = z.object({ aside: z.string() }).parse(undo);
            const { code, choices, folder } = await kept.open(id, undo);
            const here = (await extensionsHere(services)).get(identity);
            if (code === undefined || choices === undefined) {
                if (here === undefined) {
                    return;
                }
                const { connections } = await planExtensionRemoval(services, here.extension);
                if (connections.length > 0) {
                    throw new Error(`${connections.map((connection) => connection.id).join(", ")} connect through it here. Remove them first.`);
                }
                await removeExtension(services, here.extension);
                return;
            }
            await writeChoices(services, identity, choices);
            if (code.from === "repository" && (here?.code.from !== "repository" || canon(here.code.config) !== canon(code.config))) {
                await install(services, code, () => {});
            } else if (code.from === "folder") {
                await putFolderBack({ to: join(workspaceExtensionsRoot(root), folder ?? code.name), aside, had: true });
                services.history.notifyUserWrite();
                await approve(services, identity, code.approved);
            }
            await bringInStep(services, identity);
        },
        settle: async () => {
            await composeEnvironment(services);
        },
    };
};
