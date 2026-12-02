import type { GroupSamples } from "./context.ts";

// The fixture's paired computer's cameras (src/daemon/camera/camera.handler.ts). Its webcam's controls are read and its
// zoom set; a session is started on it; the events read and the stop are the front-door session the demo opens on
// already watching, so stopping it is the run's last change and nothing it started is left but the fresh session.
export const cameraSamples: GroupSamples<`camera`> = ({ host }) => ({
    cameras: undefined,
    controls: { camera: `${host}:asus-fhd-webcam-3f2a1c` },
    setControls: { camera: `${host}:asus-fhd-webcam-3f2a1c`, set: { zoom: 200 } },
    sessions: undefined,
    start: { camera: `${host}:default`, everySeconds: 10 },
    events: { id: `watch-front-door`, limit: `50` },
    stop: { id: `watch-front-door` },
    watch: undefined,
});
