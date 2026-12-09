import { localModelMemory } from "@intentic/capability-catalog";
import { t } from "@intentic/ui/i18n";
import { formatMoney } from "@intentic/ui/format";

// Computes a live summary sentence for form values whose consequences aren't obvious: wallet numbers
// into its ceilings (which payments ask is the owner's guardrails', not the card's), local model choices into a RAM
// bill; and a computer's switches as presets.
// Pure functions over the form's values.

const usd = (value: string | undefined): number | undefined => {
    const amount = Number((value ?? ``).replace(/[$,\s]/gu, ``));
    return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
};

/** The wallet's ceilings as one sentence, undefined while a number is unparseable. */
export const walletPolicySummary = (values: Readonly<Record<string, string>>): string | undefined => {
    const perPayment = usd(values[`perPaymentMaxUsd`]);
    const daily = usd(values[`dailyCapUsd`]);
    if (perPayment === undefined || daily === undefined) {
        return undefined;
    }
    return t(`capabilities.previews.walletSummary`, { perPayment: formatMoney(perPayment), daily: formatMoney(daily) });
};

// A connected computer's grant: presets over its agents' switches.

// Switch keys a preset sets: every agent switch (HOST_SCOPE_FIELDS), none of the room's or the people's, which are
// questions of their own (model/hostAccess.ts).
const HOST_SWITCHES = [`shell`, `write`, `screen`, `control`, `sandboxes`, `destructive`, `admin`, `programs`] as const;
type HostSwitch = (typeof HOST_SWITCHES)[number];

export interface HostPreset {
    readonly key: string;
    readonly label: string;
    readonly grants: Readonly<Record<HostSwitch, `on` | `off`>>;
}

const every = (answer: `on` | `off`) =>
    ({
        shell: answer,
        write: answer,
        screen: answer,
        control: answer,
        sandboxes: answer,
        destructive: answer,
        admin: answer,
        programs: answer,
    }) satisfies HostPreset[`grants`];

// Two postures, opinionated (2026-12-09): a computer connected here is most often one the sandbox works on as its own,
// where deleting, running as administrator and starting what the sandbox built are the everyday job, so Full control is
// all of it; Observe is for a computer the agent should only look at. Anything between is Advanced's.
export const hostPresets = (): readonly HostPreset[] => [
    { key: `observe`, label: t(`capabilities.previews.observe`), grants: { ...every(`off`), screen: `on` } },
    { key: `full`, label: t(`capabilities.previews.fullControl`), grants: every(`on`) },
];

// (2026-12-02) The switches a NEW computer's form opens ticked while the guardrails' `capabilities.deviceDefaults` allows
// it (Comfort): Full control, the rest of what the tile's defaults leave off. Only the form's opening answers: the card's
// schema keeps its defaults off, so a computer connected before, which never set one, does not widen.
const NEW_DEVICE_GRANTS = HOST_SWITCHES.filter((key) => key !== `shell` && key !== `screen`);

/** A new computer's opening answers with the switches Comfort ticks, leaving any a link named (`kept`) as it said. */
export const withNewDeviceGrants = (values: Readonly<Record<string, string>>, kept: Readonly<Record<string, string>>) => ({
    ...values,
    ...Object.fromEntries(NEW_DEVICE_GRANTS.filter((key) => !Object.hasOwn(kept, key)).map((key) => [key, `on`])),
});

/** The preset the switches currently spell, or undefined when they are a hand-tuned mix. */
export const matchHostPreset = (values: Readonly<Record<string, string>>): string | undefined =>
    hostPresets().find((preset) => HOST_SWITCHES.every((key) => (values[key] ?? `off`) === preset.grants[key]))?.key;

/** The local model's RAM bill: weights plus context window. */
export const localModelMemorySummary = (values: Readonly<Record<string, string>>): string | undefined => {
    const { weightsGb, windowGb, totalGb } = localModelMemory(values);
    if (totalGb === undefined || weightsGb === undefined || windowGb === undefined) {
        return undefined;
    }
    return t(`capabilities.previews.localModelMemory`, { weights: weightsGb, window: windowGb, total: totalGb });
};
