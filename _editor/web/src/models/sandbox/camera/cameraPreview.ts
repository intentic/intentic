import { errorMessage } from "@intentic/base/errors";
import { t } from "@intentic/ui/i18n";
import { type MaybeRefOrGetter, onScopeDispose, readonly, shallowRef, type ShallowRef, toValue, watch } from "vue";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { acquireStreamSlot } from "../../../lib/streamBudget";
import { cameraApiOf, type FrameAsk } from "./cameraApi";
import { boundaryOf, type MjpegFrame, mjpegFrames } from "./mjpeg";
import type { OwnPreview } from "./seeing";

// A CAMERA'S LIVE PREVIEW IN THIS WINDOW (2026-12-02): started and stopped by the person, never by itself, since it opens
// the camera on the computer, which then shows that it is watching and lights the camera for as long as the preview runs.
// The daemon's MJPEG route is read with the bearer (an `<img>` cannot carry one), each frame drawn from an object URL, the
// one before it let go. It holds one of the window's long-lived stream permits while it runs (streamBudget.ts), and every
// preview open in this window is listed for the rail's sensing tile, whose Stop ends it from there.

// What the preview asks for: a picture sharp enough to judge focus by on a wide screen, at a rate that keeps the link
// light; the camera answers its nearest native format at or above it.
const PREVIEW_ASK: FrameAsk = { width: 960, fps: 15 };

export type PreviewView =
    | { readonly kind: `off` }
    | { readonly kind: `opening` }
    // `url` is undefined until the first frame; `receivedAt` is this window's clock, which a frame gone stale is told by.
    | { readonly kind: `live`; readonly url: string | undefined; readonly receivedAt: number; readonly seq: number | undefined }
    // The stream ended from the far side (the switch turned off, the camera gone, the sandbox restarting).
    | { readonly kind: `ended` }
    | { readonly kind: `failed`; readonly error: string };

export interface PreviewSeams {
    readonly open: (signal: AbortSignal) => Promise<Response>;
    readonly permit: (signal: AbortSignal) => Promise<(() => void) | undefined>;
}

/**
 * Runs one preview until `signal` ends it or the stream does: every frame to `onFrame`. Resolves `ended` when the far side
 * closed the stream, `aborted` when the signal did; throws the daemon's refusal, or a stream that is not one.
 */
const runPreview = async (seams: PreviewSeams, signal: AbortSignal, onFrame: (frame: MjpegFrame) => void): Promise<`ended` | `aborted`> => {
    const release = await seams.permit(signal);
    if (release === undefined || signal.aborted) {
        release?.();
        return `aborted`;
    }
    try {
        const response = await seams.open(signal);
        const boundary = boundaryOf(response.headers.get(`content-type`));
        if (boundary === undefined || response.body === null) {
            throw new Error(t(`sandbox.deviceCamera.notFrames`));
        }
        for await (const frame of mjpegFrames(response.body, boundary)) {
            if (signal.aborted) {
                return `aborted`;
            }
            onFrame(frame);
        }
        return signal.aborted ? `aborted` : `ended`;
    } catch (error) {
        if (signal.aborted) {
            return `aborted`;
        }
        throw error;
    } finally {
        release();
    }
};

// Every preview open in this window, with the stop that ends it: what the sensing tile lists as the person's own.
interface Running extends OwnPreview {
    readonly stop: () => void;
}
const running = shallowRef<readonly Running[]>([]);

/** This window's open previews, for the sensing tile. */
export const ownPreviews: Readonly<ShallowRef<readonly Running[]>> = readonly(running);

/** Camera `ref`'s preview, held by the calling component: off until `start`, and stopped when the component goes. */
export const useCameraPreview = (ref: MaybeRefOrGetter<string>, label: MaybeRefOrGetter<string>) => {
    const scope = useSandboxScope();
    const api = cameraApiOf(scope);
    const view = shallowRef<PreviewView>({ kind: `off` });
    let run: { readonly controller: AbortController; readonly entry: Running } | undefined;
    // The frame on screen and the one before it, which an `<img>` may still be decoding when the next arrives.
    let shown: string | undefined;
    let previous: string | undefined;
    const letGo = (): void => {
        for (const url of [shown, previous]) {
            if (url !== undefined) {
                URL.revokeObjectURL(url);
            }
        }
        shown = undefined;
        previous = undefined;
    };
    const show = (frame: MjpegFrame): void => {
        if (previous !== undefined) {
            URL.revokeObjectURL(previous);
        }
        previous = shown;
        shown = URL.createObjectURL(new Blob([frame.jpeg], { type: `image/jpeg` }));
        view.value = { kind: `live`, url: shown, receivedAt: Date.now(), seq: frame.seq };
    };
    const forget = (entry: Running): void => {
        running.value = running.value.filter((held) => held !== entry);
    };
    const stop = (): void => {
        const ending = run;
        run = undefined;
        if (ending !== undefined) {
            ending.controller.abort();
            forget(ending.entry);
        }
        letGo();
        if (view.value.kind === `opening` || view.value.kind === `live`) {
            view.value = { kind: `off` };
        }
    };
    const start = (): void => {
        if (run !== undefined) {
            return;
        }
        const controller = new AbortController();
        const camera = toValue(ref);
        const entry: Running = { ref: camera, label: toValue(label), since: Date.now(), stop };
        run = { controller, entry };
        running.value = [...running.value, entry];
        view.value = { kind: `opening` };
        const seams: PreviewSeams = {
            open: (signal) => api.stream(camera, PREVIEW_ASK, signal),
            // Somebody is looking at it for as long as it runs: a full pool serves it before a stream nobody watches.
            permit: (signal) => acquireStreamSlot(`attach`, signal, { wanted: () => true, giveUp: stop }),
        };
        const finish = (next: PreviewView): void => {
            if (run?.controller !== controller) {
                return;
            }
            run = undefined;
            forget(entry);
            letGo();
            view.value = next;
        };
        void (async () => {
            try {
                const how = await runPreview(seams, controller.signal, (frame) => {
                    if (run?.controller === controller) {
                        show(frame);
                    }
                });
                finish(how === `ended` ? { kind: `ended` } : { kind: `off` });
            } catch (error) {
                finish({ kind: `failed`, error: errorMessage(error) });
            }
        })();
    };
    // Another camera is another preview: the one running stops rather than following the new ref.
    watch(
        () => toValue(ref),
        () => stop(),
    );
    onScopeDispose(stop);
    return { view, start, stop };
};
