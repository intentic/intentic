import { PHONE_SILENT_AFTER_MS, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { t } from "@intentic/ui/i18n";
import { closuresNow } from "./closureWords";

// WHETHER A PHONE IS HOLDING ITS RULES, the first thing its page answers, as one state out of what the phone last said and
// when. The first that is true is the one said, from what makes the rest moot (an app that cannot hold rules at all) down to
// what is only worth knowing (rules that hold, and can be switched off in Android's settings).

export type HoldingState =
    /** The app on the phone cannot hold rules: the store build, or one from before rules. */
    | `unsupported`
    /** It never connected, so it holds nothing yet. */
    | `unheard`
    /** Not heard from for half a day: it holds what it was last sent, and nothing here says it still does. */
    | `silent`
    /** Let go from here, and still managed until the phone hears of it. */
    | `releasing`
    /** Management was asked for and nobody has answered on the phone. */
    | `pending`
    | `declined`
    /** Nothing to hold. */
    | `idle`
    /** The phone's service is off, so no rule holds. */
    | `off`
    /** Holding, by an app the phone's settings can switch off. */
    | `basic`
    | `held`;

export type HoldingTone = `success` | `warning` | `neutral`;

export interface Holding {
    readonly state: HoldingState;
    readonly tone: HoldingTone;
    /** The last change made here has not reached the phone. */
    readonly unsent: boolean;
}

const TONES: Readonly<Record<HoldingState, HoldingTone>> = {
    unsupported: `warning`,
    unheard: `neutral`,
    silent: `warning`,
    releasing: `neutral`,
    pending: `warning`,
    declined: `warning`,
    idle: `neutral`,
    off: `warning`,
    basic: `success`,
    held: `success`,
};

/** Whether a phone was let go from here and has not heard of it, so it holds its rules and its recovery code still counts. */
export const releasing = ({ config, held }: Pick<PhoneRulesState, "config" | "held">): boolean => !config.managed && held?.management === `accepted`;

const stateOf = (phone: PhoneRulesState, now: number): HoldingState => {
    const { held, heardAt, supported, config } = phone;
    if (supported === false) {
        return `unsupported`;
    }
    if (heardAt === undefined || held === undefined) {
        return `unheard`;
    }
    if (now - heardAt > PHONE_SILENT_AFTER_MS) {
        return `silent`;
    }
    if (releasing(phone)) {
        return `releasing`;
    }
    if (config.managed && held.management !== `accepted`) {
        return held.management === `declined` ? `declined` : `pending`;
    }
    if (![...config.rules, ...phone.organisation].some((rule) => rule.enabled) && closuresNow(phone.closures, now).length === 0) {
        return `idle`;
    }
    if (!held.watching || held.enforcement === `none`) {
        return `off`;
    }
    return held.enforcement === `managed` ? `held` : `basic`;
};

export const holdingOf = (phone: PhoneRulesState, now: number): Holding => {
    const state = stateOf(phone, now);
    // A phone that cannot hold rules, or never connected, was sent nothing at all, and one not released yet is waiting to hear
    // just that: their states already say so.
    const unsent =
        state !== `unsupported` && state !== `unheard` && state !== `releasing` && phone.held !== undefined && phone.held.revision < phone.revision;
    return { state, tone: TONES[state], unsent };
};

/** The state in a few words, for the head of the phone's page and its row in a list. */
export const holdingWords = (state: HoldingState): string =>
    ({
        unsupported: t(`phoneRules.holding.unsupported`),
        unheard: t(`phoneRules.holding.unheard`),
        silent: t(`phoneRules.holding.silent`),
        releasing: t(`phoneRules.holding.releasing`),
        pending: t(`phoneRules.holding.pending`),
        declined: t(`phoneRules.holding.declined`),
        idle: t(`phoneRules.holding.idle`),
        off: t(`phoneRules.holding.off`),
        basic: t(`phoneRules.holding.basic`),
        held: t(`phoneRules.holding.held`),
    })[state];

/**
 * What to do about it, or what it means, where the words alone leave that open. `store`: the app on the phone came from
 * Google Play. `inApp`: this page is in the Android app, which may not send its reader to an app Google Play does not carry.
 */
export const holdingDetail = (state: HoldingState, store: boolean, inApp: boolean): string | undefined => {
    switch (state) {
        case `unsupported`:
            if (inApp) {
                return undefined;
            }
            return store ? t(`phoneRules.holding.unsupportedStore`) : t(`phoneRules.holding.unsupportedOld`);
        case `unheard`:
            return t(`phoneRules.holding.unheardDetail`);
        case `silent`:
            return t(`phoneRules.holding.silentDetail`);
        case `releasing`:
            return t(`phoneRules.holding.releasingDetail`);
        case `pending`:
            return t(`phoneRules.holding.pendingDetail`);
        case `declined`:
            return t(`phoneRules.holding.declinedDetail`);
        case `off`:
            return t(`phoneRules.holding.offDetail`);
        case `basic`:
            return t(`phoneRules.holding.basicDetail`);
        case `idle`:
        case `held`:
            return undefined;
    }
};
