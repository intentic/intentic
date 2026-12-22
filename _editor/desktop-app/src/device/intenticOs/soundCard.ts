import type { IconName } from "@intentic/ui";

// THE SOUND, READ (src-tauri/src/os_settings.rs runs `ic os sound`, settings.ts holds it, LevelControls.vue draws it in
// System settings and in the bar's sound panel): the glyph beside the slider, the change a slider move or a turn of the
// wheel makes, and the status drawn before ic has answered. The speaker's and the microphone's read alike. Pure, so each
// case is tested by value (soundCard.test.ts).

/** How loud something is, and whether it is off: the speaker's status and the microphone's both say it. */
export interface Level {
    readonly volume: number;
    readonly muted: boolean;
}

/** How long the slider rests before its volume is sent: a drag sends one change, not one per pixel. */
export const SOUND_SETTLE_MS = 250;

/** A change of the sound, as `ic os sound set` takes it. */
export interface SoundChange {
    readonly volume?: number;
    readonly muted?: boolean;
}

export const volumeIconOf = (status: Level): IconName => (status.muted || status.volume === 0 ? `volume-off` : `volume-up`);

/** A whole volume from 0 to 100, from wherever a slider left it. */
export const volumeOf = (value: number): number => (Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0);

/** Moving the slider while the sound is off turns it back on, as every system's volume does. */
export const volumeChange = (status: Level, value: number): SoundChange =>
    status.muted ? { volume: volumeOf(value), muted: false } : { volume: volumeOf(value) };

/** How far one notch of the wheel over the slider moves it. */
const WHEEL_STEP = 2;

/** The volume a turn of the wheel leaves: up (a negative `deltaY`) is louder, one step a notch however far it scrolled. */
export const wheelVolumeOf = (volume: number, deltaY: number): number => volumeOf(volume + (deltaY < 0 ? WHEEL_STEP : deltaY > 0 ? -WHEEL_STEP : 0));

/** Two changes made before the first was sent, as one: the later wins each field it names. */
export const mergeChange = (earlier: SoundChange | undefined, later: SoundChange): SoundChange => ({ ...earlier, ...later });

/** The status once a change lands, drawn at once so the slider does not jump back while ic answers. */
export const soundAfter = <T extends Level>(status: T, change: SoundChange): T => ({
    ...status,
    volume: change.volume === undefined ? status.volume : volumeOf(change.volume),
    muted: change.muted ?? status.muted,
});
