import { join } from "node:path";
import { parseJsonOr, parseJsonWith } from "@intentic/base/json";
import { isJsonObject } from "@intentic/sandbox-contract/documents";
import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { type AdmissionRule, AdmissionRuleSchema, OWN_WAKE_SOURCES } from "@intentic/sandbox-contract/schemas/command-admission";
import { GUARDRAIL_ITEM_MAX, type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { z } from "zod";
import { stateRelPath } from "../state-paths.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { ruleOfAdmission, tightenItem, tightenUseCase } from "./guardrail-floors.js";
import { guardrailsDocument } from "./guardrails-store.js";

// What settings.json still held back beside the guardrails until 2026-12-24 (an outward action, work the owner's own setup
// starts, a question asked while they are away), carried into the guardrails as answers at least as strict, over whatever
// the owner set there. Only what held something back: settings.json is the workspace's, which an agent writes, so an allow
// in it, or `contacts.agentMayAccept`, says nothing about the owner and is dropped.
//
// Taken once. settings.json is tracked, so the step leaves it alone (its next save drops the keys, SETTINGS_HISTORY), and a
// key of its own in guardrails.json, which every later write carries along, says it ran: an answer the owner loosens
// afterwards is not taken back from the old file.
const TAKEN = "settingsTaken";

const RulesSchema = z.record(z.string(), AdmissionRuleSchema.catch("allow")).catch({});
const QuestionsSchema = z.object({ questions: z.string().optional().catch(undefined) }).catch({});
const HeldSettingsSchema = z.object({ actionRules: RulesSchema, admission: RulesSchema, whenAway: QuestionsSchema, nightHours: QuestionsSchema });

const holding = (rules: Readonly<Record<string, AdmissionRule>>): readonly (readonly [string, AdmissionRule])[] =>
    Object.entries(rules).filter(([, rule]) => rule !== "allow");

// Every hold as a change to the guardrails, with the words the boot's record gives it.
const holdsIn = ({ actionRules, admission, whenAway, nightHours }: z.infer<typeof HeldSettingsSchema>): readonly (readonly [string, (current: Guardrails) => Guardrails])[] => [
    // Starting a subagent (`agents.spawn`) stood in the same book until 2026-12-02, when `agents.spawnAfterOutside` took it over.
    ...holding(actionRules)
        .filter(([key]) => key.length > 0 && key.length <= GUARDRAIL_ITEM_MAX && !key.startsWith("agents."))
        .flatMap(([key, rule]) =>
            // A whole service's rule held the requests no declaration names too, which only an item of their own holds now.
            (key.endsWith(".*") ? [key, key.replace(/\*$/, "api.call")] : [key]).map(
                (item) => [`${item}: ${rule}`, (current: Guardrails) => tightenItem(current, "outward.actions", item, ruleOfAdmission("outward.actions", rule))] as const,
            ),
        ),
    ...holding(admission)
        .filter(([key]) => (OWN_WAKE_SOURCES as readonly string[]).includes(key))
        .map(([key, rule]) => [`${key}: ${rule}`, (current: Guardrails) => tightenItem(current, "work.starts", key, ruleOfAdmission("work.starts", rule, key))] as const),
    ...([whenAway.questions, nightHours.questions].includes("defer")
        ? [["questions while away: defer", (current: Guardrails) => tightenUseCase(current, "agents.nightQuestions", "queue")] as const]
        : []),
];

export const guardrailsFromSettingsStep = defineStep({
    id: "guardrails-from-settings-2026-12",
    describe: "carries what settings.json held back into the owner's guardrails",
    plan: async ({ roots, read }) => {
        const settings = parseJsonWith((await read(join(roots.workspace, stateRelPath(".intentic/config/settings.json")))) ?? "", HeldSettingsSchema);
        const holds = settings === undefined ? [] : holdsIn(settings);
        const path = join(roots[guardrailsDocument.root], guardrailsDocument.path);
        const text = await read(path);
        const raw = text === undefined ? {} : parseJsonOr(text, undefined);
        const stored = GuardrailsSchema.safeParse(raw);
        // A document that does not read answers as Secure until the owner saves one, and is theirs to replace.
        if (holds.length === 0 || !isJsonObject(raw) || !stored.success || raw[TAKEN] === true) {
            return undefined;
        }
        const next = holds.reduce<Guardrails>((current, [, hold]) => hold(current), text === undefined ? GUARDRAILS_DEFAULT : stored.data);
        return {
            changes: holds.map(([words]) => `carries ${words}`),
            writes: new Map([[path, `${JSON.stringify({ ...raw, ...GuardrailsSchema.parse(next), [TAKEN]: true }, undefined, 2)}\n`]]),
        };
    },
});
