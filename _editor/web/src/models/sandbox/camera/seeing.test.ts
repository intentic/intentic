// What the sensing indicator and a device page say of a computer's cameras out of the watch's frame: each running session
// by name, this window's own preview apart from the programs reading a camera, a `default` session counted on the camera
// it opens, a session's frames under the workspace path the file routes read, and a control's value in words.
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { Camera, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { readersOn, seeingName, seeingsOf } from "./seeing";

const session = (id: string, camera: string, extra: Partial<WatchingSession> = {}): WatchingSession => ({
    id,
    camera,
    label: `ASUS FHD webcam`,
    state: `watching`,
    startedAt: `2026-12-02T09:00:00.000Z`,
    wakeOnChange: false,
    framesDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/camera/watching/${id}/frames`,
    eventsPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/camera/watching/${id}/events.jsonl`,
    frames: 0,
    changes: 0,
    endsAt: `2026-12-02T13:00:00.000Z`,
    ...extra,
});

const camera = (id: string, extra: Partial<Camera> = {}): Camera => ({
    ref: `rog:${id}`,
    device: `rog`,
    camera: id,
    label: id,
    kind: `color`,
    facing: `front`,
    available: true,
    granted: true,
    live: false,
    readers: 0,
    ...extra,
});

it("lists running sessions, this window's previews and the programs reading a camera, each once", () => {
    const frame = {
        sessions: [session(`a`, `rog:asus-fhd-webcam-3f2a1c`), session(`b`, `rog:asus-fhd-webcam-3f2a1c`, { state: `stopped` })],
        live: [
            { ref: `rog:asus-fhd-webcam-3f2a1c`, readers: 3 },
            { ref: `omen:default`, readers: 1 },
        ],
    };
    const seeings = seeingsOf(frame, [{ ref: `rog:asus-fhd-webcam-3f2a1c`, label: `ASUS FHD webcam`, since: 0 }]);
    expect(seeings.map((seeing) => [seeing.kind, seeing.ref, seeing.kind === `stream` ? seeing.readers : 1])).toEqual([
        [`session`, `rog:asus-fhd-webcam-3f2a1c`, 1],
        [`preview`, `rog:asus-fhd-webcam-3f2a1c`, 1],
        [`stream`, `rog:asus-fhd-webcam-3f2a1c`, 1],
        [`stream`, `omen:default`, 1],
    ]);
    expect(seeings.map((seeing) => seeingName(seeing))).toEqual([`rog — ASUS FHD webcam`, `rog — ASUS FHD webcam`, `rog — ASUS FHD webcam`, `omen — Default camera`]);
});

it("counts a session on a computer's default camera on the camera it opens", () => {
    const cameras = [camera(`asus-ir-camera-0b7e11`, { kind: `infrared` }), camera(`asus-fhd-webcam-3f2a1c`)];
    const frame = { sessions: [], live: [{ ref: `rog:default`, readers: 2 }] };
    expect(cameras.map((each) => readersOn(each, cameras, frame))).toEqual([0, 2]);
});
