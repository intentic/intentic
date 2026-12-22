import type { PhoneRule, PhoneRulesConfig } from "@intentic/sandbox-contract/schemas/phone-rules";
import { t } from "@intentic/ui/i18n";
import type { AppName } from "./phoneApps";
import { minutesWords, noticesWords, ruleLine, ruleOf, ruleTitle } from "./phoneRuleWords";

// WHAT CHANGED ON A PHONE between two readings of it, one line a change: what somebody else did while this page was editing
// it, for the save that ran into it, and what an agent asks to change, for the card that is answered.

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

const onOff = (on: boolean): string => (on ? t(`phoneRules.changes.on`) : t(`phoneRules.changes.off`));

// Every app of a rule is named here, and a rule switched off says so whatever else moved in it: a yes is given on these lines.
const titled = (rule: PhoneRule, nameOf: AppName): string => ruleTitle(rule, nameOf, true);
const words = (rule: PhoneRule, nameOf: AppName): string =>
    t(`phoneRules.changes.rule`, { rule: titled(rule, nameOf), line: ruleLine(rule, nameOf, true) });
const switched = (rule: PhoneRule, nameOf: AppName): string =>
    t(`phoneRules.changes.ruleSwitched`, { rule: titled(rule, nameOf), state: onOff(rule.enabled) });

const ruleChange = (was: PhoneRule | undefined, rule: PhoneRule, nameOf: AppName): string[] => {
    if (was === undefined) {
        return [t(`phoneRules.changes.ruleAdded`, { rule: words(rule, nameOf) }), ...(rule.enabled ? [] : [switched(rule, nameOf)])];
    }
    const moved = !same({ ...was, enabled: true }, { ...rule, enabled: true });
    // A rule that kept its name is called by it once, in what it was.
    const now = titled(was, nameOf) === titled(rule, nameOf) ? ruleLine(rule, nameOf, true) : words(rule, nameOf);
    return [
        ...(moved ? [t(`phoneRules.changes.ruleChanged`, { was: words(was, nameOf), now })] : []),
        ...(was.enabled === rule.enabled ? [] : [switched(rule, nameOf)]),
    ];
};

export const ruleChanges = (before: readonly PhoneRule[], now: readonly PhoneRule[], nameOf: AppName): string[] => [
    ...now.flatMap((rule) => ruleChange(ruleOf(before, rule.id), rule, nameOf)),
    ...before.filter((rule) => ruleOf(now, rule.id) === undefined).map((rule) => t(`phoneRules.changes.ruleRemoved`, { rule: words(rule, nameOf) })),
];

export const configChanges = (before: PhoneRulesConfig, now: PhoneRulesConfig, nameOf: AppName): string[] => {
    const lines = ruleChanges(before.rules, now.rules, nameOf);
    if (before.report.usage !== now.report.usage) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.report.usage`), state: onOff(now.report.usage) }));
    }
    if (before.report.apps !== now.report.apps) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.report.apps`), state: onOff(now.report.apps) }));
    }
    if (!same(before.report.notices, now.report.notices)) {
        const state = now.report.notices === undefined ? onOff(false) : noticesWords(now.report.notices, nameOf);
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.report.notices`), state }));
    }
    if (before.agent.minutesPerDay !== now.agent.minutesPerDay) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.agent.minutes`), state: minutesWords(now.agent.minutesPerDay) }));
    }
    if (before.agent.tighten !== now.agent.tighten) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.agent.tighten`), state: onOff(now.agent.tighten) }));
    }
    if (before.user !== now.user) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.manage.user`), state: now.user ?? t(`phoneRules.manage.owner`) }));
    }
    if (before.managed !== now.managed) {
        lines.push(t(`phoneRules.changes.setting`, { setting: t(`phoneRules.manage.managed`), state: onOff(now.managed) }));
    }
    return lines;
};
