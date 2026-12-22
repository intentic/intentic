import { minutesGiven, sameRules, tightensRules } from "@intentic/sandbox-contract/policy/devices/phone-bounds";
import { OWN_PHONE_SWITCHES } from "@intentic/sandbox-contract/schemas/phone";
import type { PhoneClosure, PhoneRule, PhoneRulesConfig, PhoneRulesState, PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { opt } from "../../opt.js";
import { createPhoneClosing, type PhoneClosing, standingClosures } from "./phone-closures.js";
import { createPhoneHearing, createSilenceWatch, type PhoneHearing } from "./phone-hearing.js";
import { createPhoneHeeding } from "./phone-heeding.js";
import { createPhoneLine } from "./phone-line.js";
import { mintRecovery, organisationRules } from "./phone-policy.js";
import { createPhoneRecords, type PhoneRecords } from "./phone-records.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import { freshRecord, type PhoneRecord } from "./phone-rules-store.js";
import type { PhoneHeard } from "./phone-signals-store.js";
import { createPhoneTime, holds, type PhoneTime } from "./phone-time.js";

/* PHONE RULES (docs/architecture/phone-rules.md): what each paired phone is held to, kept here and held by the phone
 * itself; what it reports back, handed to the automations that listen; apps closed for a while; and more time, given or
 * asked for.
 *
 * Whose word counts is decided here, in phone-time.ts and in phone-closures.ts, and nowhere else. A person who manages the sandbox changes
 * anything. The person who carries a managed phone, their agent and the phone's own "ask for more time" get what the
 * manager's bounds allow in a day (`config.agent`) and otherwise leave a request. An unmanaged phone's rules are its
 * user's own. The organisation's rules are nobody's here: not changed, and not lifted for a while either. */

// Who is asking. `manages`: the sandbox's owner or Full access. Otherwise only a phone whose user is `email` exists for them.
export interface PhoneReader {
    readonly manages: boolean;
    readonly email?: string | undefined;
}

export interface PhoneRules extends PhoneHearing, Pick<PhoneTime, "time"> {
    readonly list: (reader: PhoneReader) => Promise<PhoneRulesState[]>;
    readonly get: (id: string, reader: PhoneReader) => Promise<PhoneRulesState>;
    readonly signalsOf: (id: string, reader: PhoneReader, query: { readonly before?: number | undefined; readonly limit: number }) => Promise<{ readonly signals: PhoneSignalRow[]; readonly next?: number }>;
    // `by` names the manager to the phone's user, should this switch management on.
    readonly save: (id: string, config: PhoneRulesConfig, by: string, from?: number) => Promise<PhoneRulesState>;
    readonly answer: (...asked: Parameters<PhoneTime["answer"]>) => Promise<PhoneRulesState>;
    readonly endTime: (...ended: Parameters<PhoneTime["endTime"]>) => Promise<PhoneRulesState>;
    readonly close: (...asked: Parameters<PhoneClosing["close"]>) => Promise<{ readonly state: PhoneRulesState; readonly closure: PhoneClosure }>;
    readonly open: (...asked: Parameters<PhoneClosing["open"]>) => Promise<PhoneRulesState>;
    readonly recovery: (id: string) => Promise<string>;
    // An agent's change of the phone's own rules: made when the manager lets it tighten and this only tightens, else
    // `ask` with the rules it would replace.
    readonly propose: (id: string, rules: readonly PhoneRule[]) => Promise<{ readonly outcome: "same" | "made" } | { readonly outcome: "ask"; readonly before: PhoneRule[]; readonly device?: string }>;
    // A manager's yes to such a change; refused when the rules moved since `before`.
    readonly replaceRules: (id: string, before: readonly PhoneRule[], rules: readonly PhoneRule[]) => Promise<void>;
    // The organisation's rules changed: every phone that knows rules is told.
    readonly reissue: () => Promise<void>;
    // Calls a managed phone silent when it is, reporting to `due` when the next one could be.
    readonly watchSilent: (due: (at: number) => void) => Promise<void>;
    // Why the phone's card cannot go yet, said to whoever is removing it: what is kept here is all that releases it.
    readonly staysFor: (id: string) => Promise<string | undefined>;
    readonly rekey: (from: string, to: string) => Promise<void>;
    readonly forget: (id: string) => Promise<void>;
}

const MANAGER: PhoneReader = { manages: true };

const sameEmail = (left: string | undefined, right: string | undefined): boolean => left !== undefined && right !== undefined && left.toLowerCase() === right.toLowerCase();

const carries = (record: PhoneRecord | undefined, reader: PhoneReader): boolean => record !== undefined && sameEmail(record.config.user, reader.email);

const stateOf = async (deps: PhoneRulesDeps, id: string, record: PhoneRecord, reader: PhoneReader): Promise<PhoneRulesState> => {
    const at = deps.now();
    const { managed, user } = record.config;
    const [heard, organisation, midnight, exposed] = await Promise.all([
        deps.signals.heard(id),
        organisationRules(deps),
        deps.dayStart(at),
        managed && user !== undefined && deps.runsCommands(user),
    ]);
    return {
        phone: id,
        config: record.config,
        organisation,
        exceptions: record.exceptions.filter((exception) => exception.until > at),
        closures: standingClosures(record, at),
        asks: record.asks,
        revision: record.revision,
        ...opt("manager", managed ? record.manager : undefined),
        givenToday: minutesGiven(record.exceptions, midnight),
        ...opt("held", heard.held),
        ...opt("supported", heard.supported),
        ...opt("heardAt", deps.client(id) === undefined ? heard.heardAt : at),
        ...opt("exposed", exposed ? (true as const) : undefined),
        manages: reader.manages,
    };
};

// Who may carry a phone, and what managing one takes: a phone nobody can hold to its rules is refused rather than shown as held.
const refuseSave = async (deps: PhoneRulesDeps, config: PhoneRulesConfig, record: PhoneRecord | undefined, heard: PhoneHeard): Promise<void> => {
    if (config.user !== undefined && !sameEmail(config.user, record?.config.user) && !(await deps.hasAccess(config.user))) {
        throw new PhoneRulesRefused("invalid", `${config.user} has no access to this sandbox yet: give it on Access first.`);
    }
    if (config.managed && config.user !== undefined && (await deps.runsCommands(config.user))) {
        throw new PhoneRulesRefused("invalid", `${config.user}'s agents here run commands, and an agent that does can rewrite any rule. Take commands and scripts away first: on their access, or on that of the role their assistant wears.`);
    }
    if (config.managed && record?.config.managed !== true && heard.supported === false) {
        throw new PhoneRulesRefused("invalid", "The Intentic Device app on that phone cannot hold rules: install the one from intentic.dev on it.");
    }
};

// A person's save over what is kept now. `starting`: the code of a phone this save begins to manage, under `by`'s name.
const saved = (
    { recovery, manager, ...rest }: PhoneRecord,
    config: PhoneRulesConfig,
    { by, starting, held, now }: { readonly by: string; readonly starting: PhoneRecord["recovery"]; readonly held: boolean; readonly now: number },
): PhoneRecord => {
    const next = {
        ...rest,
        config: { ...config, ...opt("user", config.user?.toLowerCase()) },
        asks: rest.asks.filter((ask) => holds({ config, closures: rest.closures }, ask.rule, now)),
    };
    if (!config.managed) {
        // A phone that is away is still managed until it hears of this: the code that frees it by hand is kept until then.
        // One that never took a policy holds nothing to be freed of.
        return held ? { ...next, ...opt("recovery", recovery) } : next;
    }
    return { ...next, ...opt("recovery", starting ?? recovery), ...opt("manager", starting === undefined ? manager : by) };
};

// A person's save and an agent's proposal: the two ways the phone's own rules change.
const createPhoneEdits = (deps: PhoneRulesDeps, { known, change, refuseRules, replace }: PhoneRecords): Pick<PhoneRules, "save" | "propose" | "replaceRules"> => ({
    save: async (id, config, by, from) => {
        const record = await known(id);
        const heard = await deps.signals.heard(id);
        await refuseRules(config.rules);
        await refuseSave(deps, config, record, heard);
        const starting = config.managed && record?.config.managed !== true ? await mintRecovery() : undefined;
        const over = (before: PhoneRecord): PhoneRecord => {
            if (from !== undefined && from < before.configAt) {
                throw new PhoneRulesRefused("stale", "Somebody changed this phone's rules since you opened them. Look at what they are now, then save again.");
            }
            return saved(before, config, { by, starting, held: heard.held !== undefined, now: deps.now() });
        };
        const after = await change(id, over, true);
        // Its user's own again, so its card is what a phone's card starts as: nobody agreed to more than that.
        if (heard.held?.management === "accepted" && record?.config.managed === true && !after.config.managed) {
            await deps.switches(id, OWN_PHONE_SWITCHES);
        }
        return stateOf(deps, id, after, MANAGER);
    },
    propose: async (id, rules) => {
        const record = (await known(id)) ?? freshRecord();
        await refuseRules(rules);
        const before = record.config.rules;
        if (sameRules(before, rules)) {
            return { outcome: "same" };
        }
        const mayMake = (current: PhoneRecord): boolean => current.config.agent.tighten && tightensRules(current.config.rules, rules);
        if (!mayMake(record)) {
            return { outcome: "ask", before, ...opt("device", (await deps.signals.heard(id)).device) };
        }
        await replace(id, before, rules, mayMake);
        return { outcome: "made" };
    },
    replaceRules: async (id, before, rules) => {
        await known(id);
        await refuseRules(rules);
        await replace(id, before, rules, () => true);
    },
});

export const createPhoneRules = (deps: PhoneRulesDeps): PhoneRules => {
    const line = createPhoneLine(deps);
    const records = createPhoneRecords(deps, line);
    const time = createPhoneTime(deps, records);
    const closing = createPhoneClosing(deps, records);
    const heeding = createPhoneHeeding(deps, records, time);
    const managed = (id: string, record: PhoneRecord): Promise<PhoneRulesState> => stateOf(deps, id, record, MANAGER);

    // The phone as this reader may see it. One they neither manage nor carry is answered as none at all.
    const seen = async (id: string, reader: PhoneReader): Promise<PhoneRecord> => {
        const record = await records.known(id);
        if (!reader.manages && !carries(record, reader)) {
            throw new PhoneRulesRefused("missing", `No phone here is called "${id}".`);
        }
        return record ?? freshRecord();
    };

    return {
        ...createPhoneEdits(deps, records),
        ...createPhoneHearing(deps, line, records, heeding),
        watchSilent: createSilenceWatch(deps, heeding),
        time: time.time,
        answer: async (id, ask, answer) => managed(id, await time.answer(id, ask, answer)),
        endTime: async (id, exception) => managed(id, await time.endTime(id, exception)),
        close: async (...asked) => {
            const { record, closure } = await closing.close(...asked);
            return { state: await managed(asked[0], record), closure };
        },
        open: async (...asked) => managed(asked[0], await closing.open(...asked)),
        list: async (reader) => {
            const [phones, kept] = await Promise.all([deps.phones(), deps.store.all()]);
            const ids = [...new Set([...phones, ...Object.keys(kept)])].filter((id) => reader.manages || carries(kept[id], reader));
            return Promise.all(ids.map((id) => stateOf(deps, id, kept[id] ?? freshRecord(), reader)));
        },
        get: async (id, reader) => stateOf(deps, id, await seen(id, reader), reader),
        signalsOf: async (id, reader, query) => {
            await seen(id, reader);
            return deps.signals.page(id, query);
        },
        recovery: async (id) => {
            const code = (await records.known(id))?.recovery?.code;
            if (code === undefined) {
                throw new PhoneRulesRefused("missing", "That phone is not managed, so there is nothing to release.");
            }
            return code;
        },
        reissue: async () => {
            for (const id of await deps.phones()) {
                const [record, heard] = await Promise.all([deps.store.get(id), deps.signals.heard(id)]);
                if (record !== undefined || heard.supported === true) {
                    await records.change(id, (current) => current);
                }
            }
        },
        staysFor: async (id) =>
            (await deps.store.get(id))?.config.managed === true
                ? `"${id}" is managed from here, and without its card nobody could release it. Switch Managed off on the phone's page first, then remove it.`
                : undefined,
        rekey: async (from, to) => {
            await deps.store.rekey(from, to);
            await deps.signals.rekey(from, to);
        },
        forget: async (id) => {
            await deps.store.update(id, () => undefined);
            await deps.signals.forget(id);
        },
    };
};
