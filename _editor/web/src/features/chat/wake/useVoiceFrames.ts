import { useMotion } from "@intentic/ui";
import { onBeforeUnmount, onMounted, watch } from "vue";
import type { WakeListener } from "../../../models/voice/useWakeListener";
import { meterShare } from "../../../models/voice/voiceAudio";

// THE VOICE AS MOVEMENT: the level the microphone hears, eased into something an eye can follow, handed to whoever draws it
// once a frame. The level itself moves in steps a few hundredths of a second apart and drops to nothing between syllables,
// which drawn as it comes is a flicker. Runs only while there is a voice to draw and the page is seen, and not at all where
// the reader asked for less motion: they get one still picture.

/** How long the picture takes to follow a voice up, and down again. */
const RISE_MS = 45;
const FALL_MS = 190;
/** The past is kept in steps this long, whatever the display's own rate. */
const STEP_MS = 16;
const KEPT_STEPS = 48;
/** Below this the voice has died away, and the frames may stop. */
const STILL = 0.004;

export interface VoiceFrame {
    /** How loud the voice is now, 0…1, eased. */
    readonly loud: number;
    /** How loud it was `ms` ago. */
    readonly ago: (ms: number) => number;
    readonly time: number;
}

const SILENT: VoiceFrame = { loud: 0, ago: () => 0, time: 0 };

/**
 * How loud the reader's voice is, 0…1, over what it takes to be heard as speech at all: a room's hum draws nothing, so what
 * moves on screen is what is heard.
 */
export const voiceOf =
    ({ level, opensAt }: Pick<WakeListener, `level` | `opensAt`>) =>
    (): number => {
        const floor = meterShare(opensAt.value * 0.6);
        return Math.max(0, (meterShare(level.value) - floor) / (1 - floor)) ** 0.6;
    };

/** Calls `draw` for every frame while `alive`, and once more when the voice has died away. */
export const useVoiceFrames = (voice: () => number, alive: () => boolean, draw: (frame: VoiceFrame) => void): void => {
    const { reduced } = useMotion();
    let asked: number | undefined;
    let at = 0;
    let loud = 0;
    let owed = 0;
    let past: number[] = [];

    // Between two kept steps, on the line from one to the other: a drawing that reads the past point by point shows no stairs.
    const ago = (ms: number): number => {
        const back = ms / STEP_MS;
        const newer = past[Math.floor(back)] ?? 0;
        return newer + ((past[Math.ceil(back)] ?? 0) - newer) * (back % 1);
    };

    const step = (time: number): void => {
        const passed = Math.min(100, time - at);
        at = time;
        const target = alive() ? voice() : 0;
        loud += (target - loud) * (1 - Math.exp(-passed / (target > loud ? RISE_MS : FALL_MS)));
        for (owed += passed; owed >= STEP_MS; owed -= STEP_MS) {
            past.unshift(loud);
        }
        past.length = Math.min(past.length, KEPT_STEPS);
        if (!alive() && loud < STILL) {
            asked = undefined;
            loud = 0;
            past = [];
            draw(SILENT);
            return;
        }
        draw({ loud, ago, time });
        asked = requestAnimationFrame(step);
    };

    const start = (): void => {
        if (asked === undefined) {
            at = performance.now();
            asked = requestAnimationFrame(step);
        }
    };
    const stop = (): void => {
        if (asked !== undefined) {
            cancelAnimationFrame(asked);
            asked = undefined;
        }
    };

    onMounted(() => {
        draw(SILENT);
        watch(
            () => alive() && !reduced.value,
            (moving) => {
                if (moving) {
                    start();
                }
            },
            { immediate: true },
        );
    });
    watch(reduced, (less) => {
        if (less) {
            stop();
            draw(SILENT);
        }
    });
    onBeforeUnmount(stop);
};
