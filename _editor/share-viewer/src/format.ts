import { activeLocale } from "@intentic/ui/i18n";

// A wait the platform names in seconds, in the reader's language and the largest unit that reads naturally.
export const formatWait = (seconds: number): string => {
    const [value, unit] = seconds >= 5400 ? [Math.round(seconds / 3600), `hour`] : seconds >= 90 ? [Math.round(seconds / 60), `minute`] : [Math.max(1, Math.round(seconds)), `second`];
    // allow(format-tiers): the kit spells no unit out in full, and this one is built per call in the reader's language
    return new Intl.NumberFormat(activeLocale.value, { style: `unit`, unit, unitDisplay: `long` }).format(value);
};
