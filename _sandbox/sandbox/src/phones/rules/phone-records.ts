import { sameRules } from "@intentic/sandbox-contract/policy/devices/phone-bounds";
import { PHONE_RULES_MAX, type PhoneRule } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { PhoneLine } from "./phone-line.js";
import { isOrgRule, numbered, organisationRules } from "./phone-policy.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import { freshRecord, type PhoneRecord } from "./phone-rules-store.js";

/* What is kept of each phone, and the one road by which any of it changes. */

export interface PhoneRecords {
    // What is kept of a phone, undefined for one nothing was set on yet. An id no card here has is refused.
    readonly known: (id: string) => Promise<PhoneRecord | undefined>;
    // One change of a phone's record and the number its policy goes by now, told to the phone when that moved.
    readonly change: (id: string, apply: (record: PhoneRecord) => PhoneRecord, edited?: boolean) => Promise<PhoneRecord>;
    // The policy's number brought up to date without telling anyone: whoever calls sends it next.
    readonly renumber: (id: string) => Promise<void>;
    readonly refuseRules: (rules: readonly PhoneRule[]) => Promise<void>;
    // The phone's own rules as a whole, over the ones the change was made against and no others.
    readonly replace: (id: string, before: readonly PhoneRule[], rules: readonly PhoneRule[], may: (current: PhoneRecord) => boolean) => Promise<void>;
}

export const createPhoneRecords = (deps: PhoneRulesDeps, line: Pick<PhoneLine, "tell">): PhoneRecords => {
    const known: PhoneRecords["known"] = async (id) => {
        const [phones, record] = await Promise.all([deps.phones(), deps.store.get(id)]);
        if (record === undefined && !phones.includes(id)) {
            throw new PhoneRulesRefused("missing", `No phone here is called "${id}".`);
        }
        return record;
    };

    const change: PhoneRecords["change"] = async (id, apply, edited = false) => {
        const [organisation, heard] = await Promise.all([organisationRules(deps), deps.signals.heard(id)]);
        const now = deps.now();
        let moved = false;
        const written = await deps.store.update(id, (current) => {
            const before = current ?? freshRecord();
            const after = numbered(apply(before), { organisation, now, held: heard.held?.revision ?? 0, edited });
            moved = after.revision !== before.revision;
            return after === before && current !== undefined ? current : after;
        });
        deps.changed();
        if (moved) {
            line.tell(id);
        }
        return written ?? freshRecord();
    };

    const renumber: PhoneRecords["renumber"] = async (id) => {
        const [organisation, heard] = await Promise.all([organisationRules(deps), deps.signals.heard(id)]);
        const now = deps.now();
        await deps.store.update(id, (current) => numbered(current ?? freshRecord(), { organisation, now, held: heard.held?.revision ?? 0, edited: false }));
    };

    const refuseRules: PhoneRecords["refuseRules"] = async (rules) => {
        if (rules.some((rule) => isOrgRule(rule.id))) {
            throw new PhoneRulesRefused("invalid", "A phone's own rule cannot take an organisation rule's name.");
        }
        if (rules.length + (await organisationRules(deps)).length > PHONE_RULES_MAX) {
            throw new PhoneRulesRefused("invalid", `A phone holds ${String(PHONE_RULES_MAX)} rules at most, the organisation's among them.`);
        }
    };

    const replace: PhoneRecords["replace"] = async (id, before, rules, may) => {
        const over = (current: PhoneRecord): PhoneRecord => {
            if (!sameRules(current.config.rules, before) || !may(current)) {
                throw new PhoneRulesRefused("stale", "The phone's rules were changed since this was asked: look at them again.");
            }
            return { ...current, config: { ...current.config, rules: [...rules] } };
        };
        await change(id, over, true);
    };

    return { known, change, renumber, refuseRules, replace };
};
