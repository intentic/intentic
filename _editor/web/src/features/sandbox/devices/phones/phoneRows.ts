import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { IconName, Tip } from "@intentic/ui";
import { formatPercent, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { phoneRelease } from "../../../../models/capabilities/connections";

// One phone as the Devices board draws it: whether the agent can reach it now, what it wants, and its battery. A phone is
// asleep most of the time, so asleep is a calm state when the sandbox can wake it, and a warning only when it cannot.

export type PhoneTone = `success` | `neutral` | `warning`;

export interface PhoneBattery {
    /** 0 to 100, whole. */
    readonly level: number;
    readonly charging: boolean;
}

export interface PhoneRow {
    readonly id: string;
    readonly platform: string;
    readonly state: `connected` | `paused` | `asleep` | `unreachable` | `never paired`;
    readonly tone: PhoneTone;
    /** The state's own glyph, in place of the mark's dot. */
    readonly glyph: IconName | undefined;
    /** Why it cannot be reached, as the line under its name; nothing on a phone that answers or can be woken. */
    readonly wants: string | undefined;
    /** What it wants is done on its card in Connections, so that is where it opens. */
    readonly fixedOnCard: boolean;
    /** As it last said; a phone that is not answering may have moved on since. */
    readonly battery: PhoneBattery | undefined;
    readonly mark: { readonly icon: IconName; readonly tint: string | undefined };
    /** Everything it says of itself, for the hover. */
    readonly tip: Tip;
}

/** The state in a word, for the hover and for a reader who does not see the mark; the state itself stays a code. */
export const phoneStateWord = (state: PhoneRow[`state`]): string =>
    ({
        connected: t(`sandbox.phoneRows.connected`),
        paused: t(`sandbox.phoneRows.paused`),
        asleep: t(`sandbox.phoneRows.asleep`),
        unreachable: t(`sandbox.phoneRows.unreachable`),
        "never paired": t(`sandbox.phoneRows.neverPaired`),
    })[state];

export const batteryWords = ({ level, charging }: PhoneBattery): string =>
    charging ? t(`sandbox.phoneRows.charging`, { level: formatPercent(level, 0) }) : formatPercent(level, 0);

// A phone whose battery is this low is about to stop answering, whatever its dot says.
const LOW = 15;
export const batteryLow = ({ level, charging }: PhoneBattery): boolean => !charging && level <= LOW;

const MARKS: Readonly<Record<string, PhoneRow[`mark`]>> = {
    android: { icon: `android`, tint: `#3DDC84` },
    ios: { icon: `apple`, tint: `#000000` },
};
const GLYPHS: Partial<Record<PhoneRow[`state`], IconName>> = { paused: `pause`, asleep: `moon` };

const stateOf = (phone: PhoneSummary): PhoneRow[`state`] => {
    // What the hub remembers is empty after a restart, so only the sandbox's own record of a pairing says "never paired";
    // a daemon too old to send it leaves the old reading, from what the phone has said.
    const unpaired = phone.paired === undefined ? phone.lastSeen === undefined && phone.facts === undefined : !phone.paired;
    if (phone.facts?.paused === true) {
        return `paused`;
    }
    if (phone.online) {
        return `connected`;
    }
    return unpaired ? `never paired` : phone.wake === `ready` ? `asleep` : `unreachable`;
};

const wantsOf = (state: PhoneRow[`state`], wake: PhoneSummary[`wake`]): string | undefined => {
    switch (state) {
        case `paused`:
            return t(`sandbox.phoneRows.pausedThere`);
        case `never paired`:
            return t(`sandbox.phoneRows.scanCode`);
        case `unreachable`:
            return wake === `register` ? t(`sandbox.phoneRows.finishWaking`) : t(`sandbox.phoneRows.answersWhileOpen`);
        default:
            return undefined;
    }
};

export const phoneRowOf = (phone: PhoneSummary, now: number = Date.now()): PhoneRow => {
    const { facts } = phone;
    const state = stateOf(phone);
    const tone: PhoneTone = state === `connected` ? `success` : state === `asleep` ? `neutral` : `warning`;
    const battery = facts?.battery === undefined ? undefined : { level: Math.round(facts.battery.level), charging: facts.battery.charging };
    const seen =
        phone.online || phone.lastSeen === undefined ? undefined : t(`sandbox.deviceFacts.lastSeen`, { ago: timeAgo(phone.lastSeen, { now }) });
    return {
        id: phone.id,
        platform: phone.platform,
        state,
        tone,
        glyph: GLYPHS[state],
        wants: wantsOf(state, phone.wake),
        fixedOnCard: state === `never paired` || (state === `unreachable` && phone.wake === `register`),
        battery,
        mark: MARKS[phone.platform] ?? { icon: `mobile`, tint: undefined },
        tip: {
            title: facts?.device ?? phone.id,
            tone: tone === `neutral` ? undefined : tone,
            rows: [
                { label: t(`sandbox.deviceBoardCard.state`), value: [phoneStateWord(state), seen].filter((part) => part !== undefined).join(` · `) },
                { label: t(`sandbox.words.os`), value: facts === undefined ? `` : phoneRelease(facts) },
                { label: t(`sandbox.phoneRows.battery`), value: battery === undefined ? `` : batteryWords(battery) },
            ],
        },
    };
};
