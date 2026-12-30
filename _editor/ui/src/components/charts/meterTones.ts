// A meter's colours, one set a tone, and the swatches of a legend that reads its bar out: kept together so the two
// cannot drift apart.

export type MeterTone = `accent` | `muted` | `success` | `warning` | `danger`;

/** A stretch of a meter: what stays, what is given back when something needs the room, and the room left. */
export type MeterStretch = `held` | `soft` | `free`;

export const METER_TONES: Record<MeterTone, { readonly track: string; readonly fill: string; readonly soft: string }> = {
    accent: { track: `bg-primary-600/15`, fill: `bg-primary-600`, soft: `bg-primary-600/45` },
    muted: { track: `bg-content/10`, fill: `bg-content/35`, soft: `bg-content/20` },
    // allow(tones): a meter's track, as `warning` below.
    success: { track: `bg-success/15`, fill: `bg-success`, soft: `bg-success/45` },
    // allow(tones): A METER'S TRACK, not a tint: the room left under a fill, a lighter step of the fill's own colour.
    // Every tone of meter steps its track down the same way (`bg-primary-600/15` beside it), so the number is the
    // meter's geometry of light, read against its fill, and a box's tint strength would be the wrong one.
    warning: { track: `bg-warning/15`, fill: `bg-warning`, soft: `bg-warning/45` },
    // allow(tones): a meter's track, as `warning` above.
    danger: { track: `bg-danger/15`, fill: `bg-danger`, soft: `bg-danger/45` },
};

// The room left is outlined: its track alone is too faint to find at a swatch's size.
const OUTLINE: Record<MeterTone, string> = {
    accent: `inset-ring inset-ring-primary-600/50`,
    muted: `inset-ring inset-ring-content/35`,
    success: `inset-ring inset-ring-success/50`,
    warning: `inset-ring inset-ring-warning/50`,
    danger: `inset-ring inset-ring-danger/50`,
};

/** The swatch standing for one stretch of a meter in the legend beside it. */
export const meterSwatch = (tone: MeterTone, stretch: MeterStretch): string =>
    stretch === `free` ? OUTLINE[tone] : stretch === `soft` ? METER_TONES[tone].soft : METER_TONES[tone].fill;
