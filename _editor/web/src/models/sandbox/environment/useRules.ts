import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { computed } from "vue";
import { useSandboxSettings } from "../useSandboxSettings";

// One place that turns a toggle into a rule, so no surface hand-assembles one. Each toggle is an ordinary rule with a
// well-known id (the contract's MANAGED_RULE_IDS), riding useSandboxSettings' read and write.

export function useRules() {
    const { settings, patch, refusal } = useSandboxSettings();

    const rules = computed<Rule[]>(() => settings.value?.rules ?? []);

    const byId = (id: string): Rule | undefined => rules.value.find((rule) => rule.id === id);

    // Replaces an existing rule in place and appends a new one, since list order is the decision priority.
    const upsert = (rule: Rule): void => {
        const at = rules.value.findIndex((existing) => existing.id === rule.id);
        patch({ rules: at === -1 ? [...rules.value, rule] : rules.value.map((existing, index) => (index === at ? rule : existing)) });
    };

    // Several ids in one save, since two saves in a row would each write the list as it stood before either.
    const remove = (...ids: string[]): void => patch({ rules: rules.value.filter((rule) => !ids.includes(rule.id)) });

    const setEnabled = (id: string, enabled: boolean): void => {
        const rule = byId(id);
        if (rule !== undefined) {
            upsert({ ...rule, enabled });
        }
    };

    // Rule writes ride their own save, so what a refused one said is this caller's to show (useSandboxSettings).
    return { settings, byId, upsert, remove, setEnabled, refusal };
}
