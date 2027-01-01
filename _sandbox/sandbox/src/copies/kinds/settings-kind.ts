import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { returned } from "@intentic/sandbox-contract/schemas/when-away";
import { z } from "zod";
import { type JobsHost, servedModelRoles } from "../../capabilities/extension-inventory/declared-roles.js";
import { canon } from "../../definition/definition.js";
import { opt, present } from "../../opt.js";
import { saveSettings, type SettingsSaver } from "../../compliance/save-settings.js";
import type { CopyKind, ListedItem } from "../kind.js";
import { type KeptDeps, keptAs } from "./kept.js";
import { modelSectionOf, ModelSectionSchema, withModelSection, withoutPinnedAccounts } from "./model-section.js";

// HOW THIS SANDBOX IS SET UP, a section at a time as its settings pages have them, and only the sections somebody changed.
// A section arrives whole: what the other sandbox left alone in it is left alone here too.

export type SettingsKindDeps = KeptDeps & SettingsSaver & JobsHost;

type Key = keyof SandboxSettings;

interface Section {
    readonly label: string;
    readonly detail: string;
    readonly keys: readonly Key[];
}

const MODELS = "models";

export const SETTINGS_SECTIONS: Readonly<Record<string, Section>> = {
    [MODELS]: {
        label: "Models for each job",
        detail: "Which models chats, titles, reviews and the other jobs run on",
        keys: ["modelSetups", "roleSetups", "autoModelGuidance", "roleRouting", "limitHandoff"],
    },
    instructions: {
        label: "What agents start with",
        detail: "The system prompt, the built-in tools and what a new chat is told",
        keys: ["systemPromptMode", "systemPrompt", "workspaceMap", "skills", "outputCleaners", "chatPages"],
    },
    work: {
        label: "How work is reviewed and saved",
        detail: "Hands-on or hands-off, landing, versions, backup and commits",
        keys: ["mode", "rules", "followOrigin", "backupDestination", "commitAttribution", "changelogRepos"],
    },
    interruptions: {
        label: "When a run stops or you are away",
        detail: "Carrying on after a limit, a restart, low memory or a question",
        keys: [
            "turnBreaks",
            "memoryPolicy",
            "memoryKillPolicy",
            "contextContinues",
            "continueWhenNeedMet",
            "autoResumeOnRestart",
            "whenAway",
            "automationFailureLimit",
            "sleepWhenUnused",
        ],
    },
    search: { label: "Search", detail: "Searching the web and inside documents", keys: ["searchEngine", "documentSearch"] },
    voice: { label: "Voice", detail: "Dictation, and how replies are read aloud", keys: ["audio", "voice"] },
    records: {
        label: "What is recorded and how long it is kept",
        detail: "History, recordings, the activity record and usage reports",
        keys: ["retention", "audit", "agentRetentionDays", "heldCheckoutDays", "recordAgentBrowsing", "aiNotice", "productAnalytics", "problemReports"],
    },
    clock: { label: "Time zone", detail: "The clock schedules go by", keys: ["timezone"] },
};

// About this sandbox and the machines it has: whether its own files are backed up as a copy, which paired machine heavy work
// goes to, the graphics card it may borrow. And which repository's own checks were agreed to, which is asked again where the
// repository arrives. And which skills are being tested, by conversations only this sandbox has.
export const SETTINGS_LEFT_OUT: readonly Key[] = ["stateCopy", "offload", "gpu", "adoptedChecks", "skillTrials"];

const DEFAULTS = SandboxSettingsSchema.parse({});

const pick = (settings: SandboxSettings, keys: readonly Key[]): Partial<SandboxSettings> =>
    Object.fromEntries(keys.flatMap((key) => (settings[key] === undefined ? [] : [[key, settings[key]]])));

// `models` beside the plain values, for the one section that is not only values.
const SectionSchema = z.object({ values: SandboxSettingsSchema.partial(), models: ModelSectionSchema.optional() });
type SectionValue = z.infer<typeof SectionSchema>;

// `partial` still fills a default in for a key that is missing, so only what was written is read back.
const readSection = (raw: unknown, { keys }: Section): SectionValue => {
    const named = z
        .object({ values: z.record(z.string(), z.unknown()), models: z.unknown() })
        .partial({ models: true })
        .parse(raw);
    const { values, models } = SectionSchema.parse({ values: named.values, ...opt("models", named.models) });
    return {
        values: Object.fromEntries(Object.entries(values).filter(([key]) => key in named.values && keys.some((own) => own === key))),
        ...opt("models", models),
    };
};

const sectionOf = (id: string): { readonly name: string; readonly section: Section } => {
    const name = id.slice("settings:".length);
    const section = SETTINGS_SECTIONS[name];
    if (section === undefined) {
        throw new Error("This sandbox does not know these settings; update it first.");
    }
    return { name, section };
};

export const settingsKind = (deps: SettingsKindDeps): CopyKind => {
    const kept = keptAs(deps, z.unknown());
    // As it stands, and as it travels: that somebody left a minute ago, and which account a model runs on, are this sandbox's.
    const here = async (settings: SandboxSettings, name: string, { keys }: Section): Promise<SectionValue> => {
        if (name !== MODELS) {
            return { values: pick(settings, keys) };
        }
        const plain = keys.filter((key) => key !== "modelSetups" && key !== "roleSetups");
        return { values: pick(settings, plain), models: modelSectionOf(settings, await servedModelRoles(deps)) };
    };
    const travelling = ({ values, models }: SectionValue): SectionValue => ({
        values: { ...values, ...opt("whenAway", values.whenAway === undefined ? undefined : returned(values.whenAway)) },
        ...opt("models", models === undefined ? undefined : withoutPinnedAccounts(models)),
    });
    const write = async ({ values, models }: SectionValue): Promise<void> => {
        const known = models === undefined ? [] : await servedModelRoles(deps);
        await saveSettings(deps, (current) => ({
            ...present(values),
            ...(values.whenAway === undefined ? {} : { whenAway: { ...returned(values.whenAway), ...opt("leftAt", current.whenAway.leftAt) } }),
            ...(models === undefined ? {} : { roleSetups: undefined, ...withModelSection(current, models, known) }),
        }));
    };
    return {
        kind: "settings",
        // One file.
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const settings = await deps.sandboxSettings.get();
            const listed = await Promise.all(
                Object.entries(SETTINGS_SECTIONS).map(async ([name, section]): Promise<ListedItem[]> => {
                    const [value, untouched] = await Promise.all([here(settings, name, section), here(DEFAULTS, name, section)]);
                    const [now, before] = [canon(travelling(value)), canon(travelling(untouched))];
                    return now === before
                        ? []
                        : [
                              {
                                  id: `settings:${name}`,
                                  label: section.label,
                                  detail: name === "clock" ? settings.timezone : section.detail,
                                  credentials: false,
                                  fingerprint: fingerprint(now),
                              },
                          ];
                }),
            );
            return listed.flat();
        },
        pack: async (id) => {
            const { name, section } = sectionOf(id);
            return { document: travelling(await here(await deps.sandboxSettings.get(), name, section)), trees: [] };
        },
        place: async (placing) => {
            const { name, section } = sectionOf(placing.id);
            const theirs = readSection(placing.document, section);
            const { undo } = await kept.before(placing, async () => await here(await deps.sandboxSettings.get(), name, section));
            await write(theirs);
            return { undo };
        },
        undo: async (id, undo) => {
            const { section } = sectionOf(id);
            await write(readSection(await kept.open(id, undo), section));
        },
    };
};
