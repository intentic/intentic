// THE RAIL'S DOT INKS, one vocabulary for every dot laid on a rail tile: a tool's standing state at the rail's foot
// (shell/rail/tools/ToolTile.vue) and a sandbox's presence on its logo (SandboxPresenceDot.vue), on the app's rail and
// on Intentic OS's bar alike. Pulsing is work going on; it stands still where the reader asked for less motion, so
// each kind keeps an ink of its own to be told apart by.
// - live: something live, grey
// - busy: work going on that the reader was not shown, pulsing
// - warning: waiting on the reader
// - success: a good standing state (a sandbox awake)
// - active: that good state with work going on in it (a sandbox whose agents work), the same green, pulsing; not the
//   link ink, which some skins make the warm brown of a count's plate and of the warning
// - fault: should answer and does not, red, so it is never read as something waiting for the reader
// - recording: a computer of the owner's being heard, the light a camera or a microphone wears while it is on
// - heard: the reader being heard by the agent now (its wake word caught), the accent the window's edge lights in, pulsing
export const RAIL_DOT = {
    live: `bg-subtle`,
    busy: `bg-link motion-safe:animate-pulse`,
    warning: `bg-warning`,
    success: `bg-success`,
    active: `bg-success motion-safe:animate-pulse`,
    fault: `bg-danger`,
    recording: `bg-danger`,
    heard: `bg-primary-500 motion-safe:animate-pulse`,
} as const;

export type RailDot = keyof typeof RAIL_DOT;
