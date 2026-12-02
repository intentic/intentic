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

// A connected computer's grant: presets over the switches. No sentence restates them: the switches sit right below.

// Switch keys a preset sets (a subset of HOST_SCOPE_FIELDS).
const HOST_SWITCHES = [`shell`, `write`, `screen`, `control`, `sandboxes`, `destructive`, `programs`] as const;
type HostSwitch = (typeof HOST_SWITCHES)[number];

export interface HostPreset {
    readonly key: string;
    readonly label: string;
    readonly grants: Readonly<Record<HostSwitch, `on` | `off`>>;
}

// Even "Full control" leaves destructive and programs off: no preset hands over the machine's own files, only the
// sandboxes on it, which `sandboxes` covers to the point of deleting them; nor runs a program the sandbox built.
export const hostPresets = (): readonly HostPreset[] => [
    {
        key: `observe`,
        label: t(`capabilities.previews.observe`),
        grants: { shell: `off`, write: `off`, screen: `on`, control: `off`, sandboxes: `off`, destructive: `off`, programs: `off` },
    },
    {
        key: `operate`,
        label: t(`capabilities.previews.operate`),
        grants: { shell: `on`, write: `off`, screen: `on`, control: `off`, sandboxes: `off`, destructive: `off`, programs: `off` },
    },
    {
        key: `full`,
        label: t(`capabilities.previews.fullControl`),
        grants: { shell: `on`, write: `on`, screen: `on`, control: `on`, sandboxes: `on`, destructive: `off`, programs: `off` },
    },
];

// (2026-12-02) The switches a NEW computer's form opens ticked while the guardrails' `capabilities.deviceDefaults` allows
// it (Comfort): what a person would otherwise tick by hand before an agent can do the work. Only the form's opening
// answers: the card's schema keeps its defaults off, so a computer connected before, which never set one, does not widen.
const NEW_DEVICE_GRANTS = [`write`, `control`, `destructive`, `programs`] as const satisfies readonly HostSwitch[];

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
