// A finger on the picture: a phone's screen is touched over there too, so it goes there as it is; a computer's is not, so
// it stays a gesture made here.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { effectScope, ref, shallowRef } from "vue";
import type { MediaPicture } from "../../models/browsers/media/mediaPicture";
import { useScreenInput } from "./screenInput";

const stage = (touched: boolean, watching = false) => {
    const sent: Parameters<MediaPicture[`send`]>[0][] = [];
    const picture = unstubbed<MediaPicture>(`picture`, {
        hello: shallowRef<MediaPicture[`hello`][`value`]>({ type: `hello`, width: 400, height: 800, scale: 1, codec: `avc1`, readOnly: false }),
        send: (message: Parameters<MediaPicture[`send`]>[0]) => void sent.push(message),
        gesture: () => undefined,
    });
    const canvas = document.createElement(`canvas`);
    // The picture is drawn at half its size.
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
    const box = document.createElement(`div`);
    box.setPointerCapture = () => undefined;
    const scope = effectScope();
    const input = scope.run(() =>
        useScreenInput({
            picture,
            driving: ref(!watching),
            stage: ref(box),
            canvas: ref(canvas),
            zoomBox: ref(document.createElement(`div`)),
            isMac: false,
            touched,
            onWatchTap: () => undefined,
        }),
    )!;
    const finger = (type: `pointerdown` | `pointermove` | `pointerup`, x: number, y: number, more: PointerEventInit = {}): void =>
        input.stageListeners[type](
            new PointerEvent(type, { pointerType: `touch`, isPrimary: true, clientX: x, clientY: y, buttons: type === `pointerup` ? 0 : 1, ...more }),
        );
    return { sent, finger, stop: () => scope.stop() };
};

it("sends one finger as it moves to a screen that is touched, and nothing of a second one", () => {
    const { sent, finger, stop } = stage(true);
    finger(`pointerdown`, 50, 100);
    finger(`pointerdown`, 150, 300, { isPrimary: false, pointerId: 2 });
    finger(`pointermove`, 60, 120);
    finger(`pointerup`, 60, 120);
    expect(sent).toMatchObject([
        { type: `mouse`, action: `down`, x: 100, y: 200, button: 0, buttons: 1 },
        { type: `mouse`, action: `move`, x: 120, y: 240, buttons: 1 },
        { type: `mouse`, action: `up`, x: 120, y: 240, button: 0, buttons: 0 },
    ]);
    stop();
});

it("sends no press at the first touch of a computer's screen, nor of a phone's that is only watched", () => {
    for (const { sent, finger, stop } of [stage(false), stage(true, true)]) {
        finger(`pointerdown`, 50, 100);
        expect(sent).toEqual([]);
        stop();
    }
});
