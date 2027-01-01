import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { isRecord } from "@intentic/base/escape";
import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import {
    type DefinitionRepository,
    type DefinitionWorkspace,
    type SandboxDefinition,
    SandboxDefinitionSchema,
} from "@intentic/sandbox-contract/state/definition";
import { askedHardware, type HardwareNeeds } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { DEV_VERSION, isNewer } from "@intentic/sandbox-contract/state/versions";
import { SETTINGS_HISTORY } from "@intentic/sandbox-contract/schemas/settings-history";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { parse } from "smol-toml";
import { ArrivalFormatError } from "../arrival-error.js";
import { capabilitiesDocument } from "../capabilities/capabilities-store.js";
import { convertDocument, nested as carriedAt } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { version } from "../version.js";
import { contributionRegistry, type ResolvedContribution } from "../capabilities/contributions.js";
import { mixedConfigOf, openConfigOf } from "../capabilities/credentials/secret-fields.js";
import type { Services } from "../composition.js";
import { hardwareWords, readHardwareNeeds } from "../environment/hardware/hardware-needs.js";
import { isNixDeclarationFile, NIX_PACKAGES, readNixDeclaration } from "../environment/nix/nix-declaration.js";
import { nixDeclaresSomething } from "../environment/nix/nix-profile.js";
import { baseImageOf, customPath, pinnedBase } from "../environment/overlay.js";
import { remoteState } from "../git/remote/remote.js";
import { discoverRepos } from "../workspace/layout/repo-discovery.js";
import { opt, present } from "../opt.js";
import { stateRelPath } from "../state-paths.js";
import { withoutTokens } from "./definition-tokens.js";

// Derives a sandbox's declarable shape from its live manifests, emits it as sandbox.toml, and parses it back for
// apply/diff (apply-definition.ts writes it). Every export reads the same stores the sandbox runs on; the copy git keeps
// (definition-on-git.ts) is written from here and never read back.
// Emission is hand-rolled TOML for byte-identical, commented output; parsing is smol-toml plus the contract schema.

// Filename used wherever this lands: a download, a repo, the boot-seed description.
export const DEFINITION_FILE = "sandbox.toml";

export class DefinitionFormatError extends ArrivalFormatError {}

// A definition lives in repositories and downloads this daemon never sees, so it cannot be converted in place: it is
// read through the same conversions as the documents it carries (the settings table through settings.json's, each
// capability through capabilities.json's), then held to the strict schema, so an old file applies and a genuinely unknown
// field is still refused. Never looked for on disk by the boot step.
export const definitionDocument = defineDocument({
    path: DEFINITION_FILE,
    schema: SandboxDefinitionSchema,
    boot: false,
    history: [
        ...carriedAt("settings", SETTINGS_HISTORY),
        ...carriedAt("capabilities", capabilitiesDocument.history, true),
    ],
});

// Which release wrote a definition, from the comment line the emitter adds (a comment, since an older daemon's strict
// parse refuses any field it does not know, and a version stamp must never be why a file stops applying).
const WRITTEN_BY = /^# written by intentic (\S+)$/m;
const writerOf = (text: string): string | undefined => WRITTEN_BY.exec(text)?.[1];

// What an unreadable definition is told: a newer release's file says so, and says what to do; anything else is not one.
export const unreadableDefinition = (text: string, problem: string, running: string = version): DefinitionFormatError => {
    const writer = writerOf(text);
    return writer !== undefined && running !== DEV_VERSION && isNewer(writer, running)
        ? new DefinitionFormatError(`this definition was written by intentic ${writer}, newer than this sandbox (${running}); update the sandbox to apply it (${problem})`)
        : new DefinitionFormatError(`this is TOML but not a sandbox definition: ${problem}`);
};

// Every versioned .intentic/config/ entry appears in exactly one of DEFINITION_SOURCES or DEFINITION_WORKSPACE, checked
// against WORKSPACE_STATE_FILES by definition-coverage.test.ts. A source travels as a typed document section through a
// native write path; everything else rides the workspace repo as the file it already is.

// Each entry sources one document section and wins over whatever the workspace checkout delivered for it.
export const DEFINITION_SOURCES: readonly string[] = [
    ".intentic/config/capabilities.json",
    ".intentic/config/environment.custom.Dockerfile",
    stateRelPath(".intentic/config/environment.hardware.json"),
    ".intentic/config/settings.json",
];

// Manifests riding the workspace repo, not a section; a workspaceless definition omits them all.
export const DEFINITION_WORKSPACE: readonly { readonly path: string; readonly note: string }[] = [
    {
        path: ".intentic/config/roles.json",
        note: "Roles arrive naming accounts the target has not connected; each reads as broken until its capability is.",
    },
    { path: ".intentic/config/roles/", note: "Role prompt files, beside the cards that name them." },
    { path: ".intentic/config/approvals/", note: "Approvals arrive awaiting a yes, which is the only state they act in." },
    {
        path: ".intentic/config/automations.json",
        note: "Arrive DISABLED: the scheduler fires enabled automations, and nobody consented to a stranger's schedule. A webhook or intake mints a fresh credential here; the old URL stays behind with the source.",
    },
    {
        path: ".intentic/config/workflows.json",
        note: "Workflow designs are inert until someone runs one. A release gate mints a fresh token here; the URL its pipelines were taught stays behind with the source.",
    },
    {
        path: ".intentic/config/backlogs.json",
        note: "What each list is and what an agent does with its items. Arrives with nothing on it and its pace off: the items and the pace are records, which stay behind.",
    },
    { path: ".intentic/config/loop-designs.json", note: "Loop designs are inert until someone runs one." },
    { path: ".intentic/config/extension-settings.json", note: "Per-extension settings, beside the extensions they configure." },
    {
        path: ".intentic/config/extension-enablement.json",
        note: "Rewritten on arrival so every workspace extension lands OFF: absent means enabled, and extension code runs.",
    },
    { path: ".intentic/config/extension-update-policy.json", note: "Update policy, beside the extensions it governs." },
    {
        path: ".intentic/config/engines.json",
        note: "Where each agent engine takes its version from. A pin arrives naming a version the target has to download before it can honour it; until then that engine runs the target image's own copy.",
    },
    {
        path: ".intentic/config/workspace-extensions/",
        note: "Extension code, authored here. It arrives switched off; the owner enables what they trust.",
    },
    { path: ".intentic/config/templates.json", note: "Scaffold template choices; they point at repos the definition's own sections name." },
    {
        // Via the state table's type so a row added after the rule lands is checked against WORKSPACE_STATE_FILES.
        path: stateRelPath(".intentic/config/autostart.json"),
        note: "Which apps the daemon starts at boot, by repo and app folder; an entry whose folder the target lacks is one skipped log line per boot, nothing more.",
    },
    {
        path: ".intentic/config/filing.json",
        note: "What each folder is for, and which downloads go into it: folders of this same repository, and all it does is put a file that arrives into one of them.",
    },
    { path: ".intentic/config/skills/", note: "Locally-authored skills; each is on while its copy under .agents/skills/ exists. Which baked tools are ON is a setting; the files are these." },
    {
        path: ".intentic/config/capability-dismissals.json",
        note: "Suggestions this workspace turned down. Carried as-is; the target can undismiss any of them.",
    },
    {
        path: ".intentic/config/environment.Dockerfile",
        note: "A pending proposal arrives as a proposal: a question at the target owner's approval gate, never a build.",
    },
    { path: ".intentic/config/environment.d/", note: "Agent overlay drafts, composed into that same proposal." },
    {
        path: ".intentic/config/sandbox.toml",
        note: "The definition itself, as the source last kept it: what a new sandbox is made from. The target writes its own over it.",
    },
    {
        path: ".intentic/config/heavy-commands.json",
        note: "Learned from this workspace's runs; harmless where it is wrong, and relearned against the target's repos.",
    },
    // A prose policy read by a model, not parsed; rides the workspace so it only arrives via an owner's clone.
    {
        // Via the state table's type; a compiler-checked path cannot drift from WORKSPACE_STATE_FILES.
        path: stateRelPath(".intentic/config/safety.md"),
        note: "Arrives as the file it is, and governs the target from its first turn: read what it says before cloning a workspace you did not write. The lines allowed with Always on permission cards are not in it: they are the owner's own grants, kept off the workspace, and do not travel.",
    },
    {
        path: stateRelPath(".intentic/config/home.md"),
        note: "Arrives as the file it is, and governs what the target's home conversations review, merge and ask about from their first turn; read it, like the safety policy, before cloning a workspace you did not write.",
    },
];

// Moves every credential written into the capability manifest or extension settings since boot out to its vault. Both
// files `carry` as bytes, so an export that must hold no secret cannot proceed past a failed sweep.
export const sweepVaults = async (services: Pick<Services, "vaultManifestSecrets" | "vaultExtensionSettingSecrets">): Promise<void> => {
    await Promise.all([services.vaultManifestSecrets(), services.vaultExtensionSettingSecrets()]);
};

// Where a checkout stands: its remote by name, that remote's URL and the branch, each absent when git has none to read.
export const checkoutRemote = async (
    dir: string,
    git: GitRunner = defaultGit,
): Promise<{ readonly name?: string; readonly url?: string; readonly branch?: string }> => {
    const { remote: name, branch } = await remoteState(dir, {}, git);
    const url = name === undefined ? undefined : (await git(dir, ["remote", "get-url", name]).catch(() => undefined))?.stdout.trim();
    return present({ name, url: url || undefined, branch: branch || undefined });
};

// One repo as a reference, or the reason it cannot be one; a broken git dir is a reason, never a failure.
const repositoryOf = async (root: string, id: string): Promise<{ repo?: DefinitionRepository; omitted?: NeedsAction }> => {
    const { name, url, branch } = await checkoutRemote(join(root, id));
    if (url !== undefined) {
        return { repo: { id, remote: url, ...opt("ref", branch) } };
    }
    return {
        omitted: {
            subject: `Repository ${id}`,
            detail:
                name === undefined
                    ? "No remote configured, so a definition has nothing a target could clone. Push it somewhere first, or move it with a bundle."
                    : `Its "${name}" remote has no URL this daemon can read; fix the remote or move it with a bundle.`,
        },
    };
};

// Refusal here is how an owner discovers the [workspace] feature: unpublished /work reads what publishing would buy and
// what's missing without it.
const workspaceOf = async (root: string): Promise<{ workspace?: DefinitionWorkspace; omitted?: NeedsAction }> => {
    const { name, url, branch } = await checkoutRemote(root);
    if (url !== undefined) {
        return { workspace: { remote: url, ...opt("ref", branch) } };
    }
    return {
        omitted: {
            subject: "The workspace itself",
            detail:
                name === undefined
                    ? "/work has no remote, so this definition carries none of the workspace's own content: notes, skills, roles, automations, workflow and loop designs, approvals, workspace extensions. Publish the workspace to add a [workspace] section, or move it with a bundle."
                    : `The workspace's "${name}" remote has no URL this daemon can read; fix it, or move the workspace with a bundle.`,
        },
    };
};

// One spelling per value whatever order its keys were written in: an emitted definition sorts them, a live store keeps
// the order they were set in, and the two are the same value.
export const canon = (value: unknown): string =>
    JSON.stringify(value, (_key, held: unknown) => (isRecord(held) ? Object.fromEntries(Object.entries(held).toSorted(byName)) : held)) ?? "null";
const byName = ([left]: readonly [string, unknown], [right]: readonly [string, unknown]): number => (left < right ? -1 : left > right ? 1 : 0);

const settingDefaults = (): Record<string, unknown> => SandboxSettingsSchema.parse({});

// What a person turns on for the one sandbox in front of them, so no definition says it and none sets it: copying this
// sandbox's own state onto their computers (hosts/sync/state-copy.ts).
const OWN_SETTINGS: ReadonlySet<string> = new Set(["stateCopy"]);

/** The settings a definition brings, less what only a person turns on here. */
export const definedSettings = (definition: SandboxDefinition): Record<string, unknown> =>
    Object.fromEntries(Object.entries(present(definition.settings)).filter(([key]) => !OWN_SETTINGS.has(key)));

// Only settings differing from schema defaults; an unmentioned flag keeps the target's own default.
const settledSettings = (current: Record<string, unknown>): Record<string, unknown> => {
    const defaults = settingDefaults();
    return Object.fromEntries(Object.entries(current).filter(([key, value]) => !OWN_SETTINGS.has(key) && canon(value) !== canon(defaults[key])));
};

// The settings two definitions disagree on, by key. Both sides are read through the schema's defaults, so a flag absent
// on either runs the default and never reads as drift.
const settingDifferences = (current: SandboxDefinition, other: SandboxDefinition): { key: string; here: unknown; there: unknown }[] => {
    const defaults = settingDefaults();
    const [mine, theirs] = [{ ...defaults, ...definedSettings(current) }, { ...defaults, ...definedSettings(other) }];
    return Object.keys({ ...mine, ...theirs })
        .toSorted()
        .map((key) => ({ key, here: mine?.[key], there: theirs?.[key] }))
        .filter(({ here, there }) => canon(here) !== canon(there));
};

/**
 * A connection's shape alone: the store hands entries back with their vaulted credentials, and these are left out.
 * Undefined for a kind that is not valid without them.
 */
export const withoutCredentials = (capability: Capability, connectors: ReadonlyMap<string, ResolvedContribution>): Capability | undefined =>
    CapabilitySchema.safeParse({ ...capability, config: openConfigOf(capability, connectors) }).data;

// The Nix declaration's files by their path; undefined where it declares nothing. A folder too large to be one is none.
const nixOf = async (root: string): Promise<Record<string, string> | undefined> => {
    const files = (await readNixDeclaration(root).catch(() => undefined))?.filter((file) => isNixDeclarationFile(file.path)) ?? [];
    const declared = Object.fromEntries(files.map((file) => [file.path, Buffer.from(file.bytesBase64, "base64").toString("utf8")]));
    const packages = declared[NIX_PACKAGES];
    return packages !== undefined && nixDeclaresSomething(packages) ? declared : undefined;
};

// Derives the definition from live stores, plus omitted: what could not be expressed, as lines the owner can act on.
export const deriveDefinition = async (services: Services): Promise<{ definition: SandboxDefinition; omitted: NeedsAction[] }> => {
    // Hygiene only here: the capabilities below come from the vault-aware store, never the manifest's bytes.
    await sweepVaults(services).catch((error: unknown) => services.logger.warn({ err: error }, "definition: vault sweep failed"));
    const omitted: NeedsAction[] = [];
    // Read first: this section decides whether the sandbox's own content travels at all.
    const { workspace, omitted: workspaceSkip } = await workspaceOf(services.workspace.root);
    if (workspaceSkip !== undefined) {
        omitted.push(workspaceSkip);
    }
    const repositories: DefinitionRepository[] = [];
    for (const id of await discoverRepos(services.workspace.root)) {
        const { repo, omitted: skip } = await repositoryOf(services.workspace.root, id);
        if (repo !== undefined) {
            repositories.push(repo);
        }
        if (skip !== undefined) {
            omitted.push(skip);
        }
    }
    const custom = ((await services.files.read(customPath(services))) ?? "").trim();
    // Each entry is validated on its own; one bad row costs just its line, never the whole export.
    const capabilities: Capability[] = [];
    const connectors = await contributionRegistry(services);
    for (const entry of (await services.capabilities.list()).toSorted((left, right) => left.id.localeCompare(right.id))) {
        const parsed = CapabilitySchema.safeParse(entry);
        if (parsed.success) {
            const shape = withoutCredentials(parsed.data, connectors);
            if (shape !== undefined) {
                // An address and extra headers go in as they are: withoutTokens leaves the keys out of them, and says so.
                capabilities.push(CapabilitySchema.parse({ ...shape, config: { ...shape.config, ...mixedConfigOf(parsed.data) } }));
            } else {
                omitted.push({
                    subject: `Connection ${entry.id}`,
                    detail: "Its kind is not valid without the credential it holds, and a definition never carries one; re-add it on the Connections page.",
                });
            }
        } else {
            omitted.push({
                subject: `Connection ${entry.id}`,
                detail: "Its manifest entry does not parse as a capability this daemon knows, so it cannot travel by reference; re-add it on the Connections page.",
            });
        }
    }
    const secrets = [...new Set((await services.secretRegistry()).map((secret) => secret.name))].toSorted();
    const settings = settledSettings((await services.sandboxSettings.get()) as unknown as Record<string, unknown>);
    const hardware = await readHardwareNeeds(services.workspace.root);
    const name = services.config.sandbox.name;
    const bare = withoutTokens(
        SandboxDefinitionSchema.parse({
            schemaVersion: 1,
            ...(name === "" ? {} : { name }),
            environment: {
                baseImage: pinnedBase(baseImageOf(services.config.sandbox.baseImage, services.config.sandbox.image), services.config.sandbox.baseDigest),
                ...(custom === "" ? {} : { dockerfile: `${custom}\n` }),
                ...opt("hardware", hardware),
                ...opt("nix", await nixOf(services.workspace.root)),
            },
            ...(workspace === undefined ? {} : { workspace }),
            repositories,
            capabilities,
            secrets,
            settings,
        }),
    );
    return { definition: bare.definition, omitted: [...omitted, ...bare.omitted] };
};

// Settings that name this sandbox's own place among the owner's machines, so a runner never takes them: `offload`
// points at runners, and a runner handed it would try to pass work on again.
const PARENT_ONLY_SETTINGS: ReadonlySet<string> = new Set(["offload"]);
const withoutParentOnly = (settings: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(settings).filter(([key]) => !PARENT_ONLY_SETTINGS.has(key)));

// The settings-only definition a runner declares: capabilities and secrets never travel to it; repos are a git mirror,
// not clones. Shared by the hello, drift lines, and sync push, so all three agree.
export const settingsDefinition = async (services: { readonly sandboxSettings: Pick<Services["sandboxSettings"], "get"> }): Promise<SandboxDefinition> =>
    SandboxDefinitionSchema.parse({
        schemaVersion: 1,
        environment: {},
        repositories: [],
        capabilities: [],
        secrets: [],
        settings: withoutParentOnly(settledSettings((await services.sandboxSettings.get()) as unknown as Record<string, unknown>)),
    });

// One line per settings key differing between a runner and its parent; separate from definitionDiff only for wording
// (parent/runner, not upload).
export const settingsDrift = (parent: SandboxDefinition, runner: SandboxDefinition): NeedsAction[] =>
    settingDifferences(parent, runner)
        .filter(({ key }) => !PARENT_ONLY_SETTINGS.has(key))
        .map(({ key, here, there }) => ({ subject: `Setting ${key}`, detail: `This sandbox runs ${shortValue(here)}; the runner has ${shortValue(there)}.` }));

// Hand-rolled TOML, not a library stringify: byte-identical output (fixed order, sorted keys) plus comment lines.
// Handles only what the schema can hold (strings, numbers, booleans, arrays, plain objects, one Dockerfile literal);
// anything else throws rather than emitting a file that will not parse back.

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const tomlKey = (name: string): string => (BARE_KEY.test(name) ? name : JSON.stringify(name));

// JSON string escaping is a strict subset of TOML basic-string escaping.
const tomlValue = (value: unknown): string => {
    if (typeof value === "string") {
        return JSON.stringify(value);
    }
    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }
    if (typeof value === "boolean") {
        return value ? "true" : "false";
    }
    if (Array.isArray(value)) {
        return `[${value.map(tomlValue).join(", ")}]`;
    }
    if (typeof value === "object" && value !== null) {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, entry]) => entry !== undefined)
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([key, entry]) => `${tomlKey(key)} = ${tomlValue(entry)}`);
        return `{ ${entries.join(", ")} }`;
    }
    throw new DefinitionFormatError(`a definition cannot express a ${value === null ? "null" : typeof value} value`);
};

// Multi-line literal so backslashes and quotes read as written; falls back to an escaped string only when the value
// contains '''.
const tomlBlock = (value: string): string => {
    // A literal block trims its opening newline but keeps the closing one; a value lacking one would gain a byte.
    if (!value.endsWith("\n") || value.includes("'''") || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || value.includes("\r")) {
        return JSON.stringify(value);
    }
    return `'''\n${value}'''`;
};

// A downloaded file is the reader's to commit and hand-edit; the copy git keeps says for itself that it is written again
// (definition-on-git.ts).
export const emitDefinitionToml = (definition: SandboxDefinition, omitted: readonly NeedsAction[] = []): string => {
    const lines: string[] = [
        "# Intentic sandbox definition: the declarable shape of a sandbox, safe to publish.",
        "# Apply it to an empty sandbox from the Environment tab. Secret NAMES travel, values never do;",
        "# the overlay below lands as a proposal for the target owner's approval, it never builds unreviewed.",
        // Read back by an older release to say it needs updating, rather than that this is not a definition.
        ...(version === DEV_VERSION ? [] : [`# written by intentic ${version}`]),
        `schemaVersion = ${definition.schemaVersion}`,
    ];
    if (definition.name !== undefined) {
        lines.push(`name = ${tomlValue(definition.name)}`);
    }
    if (definition.secrets.length > 0) {
        lines.push("", "# What the target will ask its owner to provide, by name.", `secrets = ${tomlValue(definition.secrets)}`);
    }
    const environment = definition.environment;
    if (environment.baseImage !== undefined || environment.dockerfile !== undefined) {
        lines.push("", "[environment]");
        if (environment.baseImage !== undefined) {
            lines.push(`baseImage = ${tomlValue(environment.baseImage)}`);
        }
        if (environment.dockerfile !== undefined) {
            lines.push(`dockerfile = ${tomlBlock(environment.dockerfile)}`);
        }
    }
    const hardware = Object.entries(askedHardware(environment.hardware) ?? {}).toSorted(byName);
    if (hardware.length > 0) {
        lines.push(
            "",
            "# What a computer must have to run it, whichever it is: gpu, memoryMb (in all, 32768 for 32 GB), processor (x64, arm64).",
            "[environment.hardware]",
            ...hardware.map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`),
        );
    }
    const nix = Object.entries(environment.nix ?? {}).toSorted(byName);
    if (nix.length > 0) {
        lines.push("", "# Its Nix packages, as files. Nothing here is installed by itself: the report says what to run.", "[environment.nix]");
        lines.push(...nix.map(([path, text]) => `${tomlKey(path)} = ${tomlBlock(text)}`));
    }
    const settings = Object.entries(definition.settings)
        .filter(([, value]) => value !== undefined)
        .toSorted(([left], [right]) => left.localeCompare(right));
    if (settings.length > 0) {
        lines.push("", "# Only the agent settings that differ from their defaults.", "[settings]");
        for (const [key, value] of settings) {
            lines.push(`${tomlKey(key)} = ${tomlValue(value)}`);
        }
    }
    const workspace = definition.workspace;
    if (workspace !== undefined) {
        lines.push(
            "",
            "# The workspace repo itself: this sandbox's own content — notes, skills, roles, automations,",
            "# designs, approvals, workspace extensions. Applied before the repositories below, and never over",
            "# a workspace that already has a history of its own.",
            "[workspace]",
            `remote = ${tomlValue(workspace.remote)}`,
        );
        if (workspace.ref !== undefined) {
            lines.push(`ref = ${tomlValue(workspace.ref)}`);
        }
    }
    for (const repo of definition.repositories) {
        lines.push("", "[[repositories]]", `id = ${tomlValue(repo.id)}`, `remote = ${tomlValue(repo.remote)}`);
        if (repo.ref !== undefined) {
            lines.push(`ref = ${tomlValue(repo.ref)}`);
        }
    }
    if (definition.capabilities.length > 0) {
        lines.push("", "# Connections by shape: each lands unauthenticated, waiting for one credential apiece.");
        for (const capability of definition.capabilities) {
            lines.push(
                "[[capabilities]]",
                `id = ${tomlValue(capability.id)}`,
                `kind = ${tomlValue(capability.kind)}`,
                `config = ${tomlValue(capability.config)}`,
                "",
            );
        }
        while (lines.at(-1) === "") {
            lines.pop();
        }
    }
    if (omitted.length > 0) {
        lines.push("", "# Left out of this export, each for a stated reason:");
        for (const entry of omitted) {
            lines.push(`#   ${entry.subject}: ${entry.detail}`);
        }
    }
    return `${lines.join("\n")}\n`;
};

// Strict TOML, then the contract schema; each failure is named.

// Compares only keys the input supplied: schema defaults added during parsing are harmless, but any key TOML held and
// parsing dropped is named, unlike a JSON API schema that tolerates an unknown newer field.
const strippedDefinitionKeys = (raw: unknown, parsed: unknown, path = ""): string[] => {
    if (Array.isArray(raw) && Array.isArray(parsed)) {
        return raw.flatMap((entry, index) => strippedDefinitionKeys(entry, parsed[index], `${path}[${index}]`));
    }
    if (!isRecord(raw) || !isRecord(parsed)) {
        return [];
    }
    return Object.entries(raw).flatMap(([key, value]) => {
        const nested = path === "" ? key : `${path}.${key}`;
        if (!Object.hasOwn(parsed, key)) {
            return [nested];
        }
        return strippedDefinitionKeys(value, parsed[key], nested);
    });
};

export const parseDefinitionToml = (text: string): SandboxDefinition => {
    let raw: unknown;
    try {
        raw = parse(text);
    } catch (error) {
        throw new DefinitionFormatError(`this is not readable as TOML: ${errorMessage(error)}`);
    }
    try {
        raw = convertDocument(definitionDocument.history, "object", raw).value;
    } catch (error) {
        throw new DefinitionFormatError(`this definition could not be brought to this version's shape: ${errorMessage(error)}`);
    }
    const parsed = SandboxDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
        const problems = parsed.error.issues
            .slice(0, 3)
            .map((issue) => `${issue.path.join(".") === "" ? "document" : issue.path.join(".")}: ${issue.message}`)
            .join("; ");
        throw unreadableDefinition(text, problems);
    }
    const stripped = strippedDefinitionKeys(raw, parsed.data);
    if (stripped.length > 0) {
        throw unreadableDefinition(text, `unknown field${stripped.length === 1 ? "" : "s"} ${stripped.join(", ")}`);
    }
    return parsed.data;
};

/** What a definition's environment asks of a computer; undefined for nothing, and for a file the new sandbox will refuse. */
export const definitionHardware = (text: string): HardwareNeeds | undefined => {
    try {
        return askedHardware(parseDefinitionToml(text).environment.hardware);
    } catch {
        // the sandbox it is for reads it itself, and says there what is wrong with it.
        return undefined;
    }
};

// One line per difference between a definition and this sandbox's derived one; pure over two definitions.

const shortValue = (value: unknown): string => {
    const spelled = canon(value);
    return spelled.length > 60 ? `${spelled.slice(0, 57)}…` : spelled;
};

const trimmed = (value: string | undefined): string => (value ?? "").trim();

// Shared spelling for a checkout reference; repository and workspace lines both format through this.
const reference = (found: { readonly remote: string; readonly ref?: string | undefined }): string =>
    `${found.remote}${found.ref === undefined ? "" : ` @ ${found.ref}`}`;

const sameReference = (left: DefinitionWorkspace, right: DefinitionWorkspace): boolean =>
    left.remote === right.remote && trimmed(left.ref) === trimmed(right.ref);

// One line per entry only one side holds, or both hold and not alike, by its id.
const entryDifferences = <Entry extends { readonly id: string }>(
    subject: string,
    current: readonly Entry[],
    target: readonly Entry[],
    words: { readonly missing: (there: Entry) => string; readonly differs: (here: Entry, there: Entry) => string | undefined; readonly extra: string },
): NeedsAction[] => {
    const held = new Map(current.map((entry) => [entry.id, entry]));
    const wanted = new Map(target.map((entry) => [entry.id, entry]));
    return [
        ...[...wanted.values()].flatMap((there) => {
            const here = held.get(there.id);
            const detail = here === undefined ? words.missing(there) : words.differs(here, there);
            return detail === undefined ? [] : [{ subject: `${subject} ${there.id}`, detail }];
        }),
        ...[...held.keys()].filter((id) => !wanted.has(id)).map((id) => ({ subject: `${subject} ${id}`, detail: words.extra })),
    ];
};

export const definitionDiff = (current: SandboxDefinition, target: SandboxDefinition): NeedsAction[] => {
    const differences: NeedsAction[] = [];
    if (trimmed(target.environment.dockerfile) !== trimmed(current.environment.dockerfile)) {
        differences.push({
            subject: "Environment overlay",
            detail:
                trimmed(target.environment.dockerfile) === ""
                    ? "The definition has no overlay section; this sandbox has one."
                    : trimmed(current.environment.dockerfile) === ""
                      ? "The definition carries an overlay section; this sandbox has none."
                      : "The overlay section differs from the definition's.",
        });
    }
    if (canon(target.environment.nix) !== canon(current.environment.nix)) {
        differences.push({
            subject: "Nix packages",
            detail:
                target.environment.nix === undefined
                    ? "The definition declares none; this sandbox does."
                    : current.environment.nix === undefined
                      ? "The definition declares some; this sandbox has none."
                      : "The declaration differs from the definition's.",
        });
    }
    const [askedHere, askedThere] = [current, target].map((side) => hardwareWords(askedHardware(side.environment.hardware)) || "nothing in particular");
    if (askedHere !== askedThere) {
        differences.push({ subject: "Hardware needs", detail: `The definition asks a computer for ${askedThere}; this sandbox asks for ${askedHere}.` });
    }
    // Checked first: an absent [workspace] against a published one is real drift, not agreement by omission.
    const [here, there] = [current.workspace, target.workspace];
    if (here !== undefined && there === undefined) {
        differences.push({ subject: "Workspace", detail: `This workspace is published at ${reference(here)}; the definition names none.` });
    } else if (here === undefined && there !== undefined) {
        differences.push({ subject: "Workspace", detail: `The definition names ${reference(there)}; this workspace has no remote.` });
    } else if (here !== undefined && there !== undefined && !sameReference(here, there)) {
        differences.push({ subject: "Workspace", detail: `The definition says ${reference(there)}; this workspace is at ${reference(here)}.` });
    }
    differences.push(
        ...entryDifferences("Repository", current.repositories, target.repositories, {
            missing: (repo) => `In the definition (${repo.remote}), not in this workspace.`,
            differs: (mine, theirs) =>
                sameReference(mine, theirs) ? undefined : `The definition says ${reference(theirs)}; this workspace has ${reference(mine)}.`,
            extra: "In this workspace, not in the definition.",
        }),
        ...entryDifferences("Connection", current.capabilities, target.capabilities, {
            missing: (capability) => `In the definition (${capability.kind}), not connected here.`,
            differs: (mine, theirs) => (canon(mine) === canon(theirs) ? undefined : "Configured differently here than in the definition."),
            extra: "Connected here, not in the definition.",
        }),
        ...settingDifferences(current, target).map((setting) => ({
            subject: `Setting ${setting.key}`,
            detail: `The definition says ${shortValue(setting.there)}; this sandbox has ${shortValue(setting.here)}.`,
        })),
    );
    const currentSecrets = new Set(current.secrets);
    for (const name of target.secrets) {
        if (!currentSecrets.has(name)) {
            differences.push({ subject: `Secret ${name}`, detail: "Named in the definition, no value stored here." });
        }
    }
    return differences;
};
