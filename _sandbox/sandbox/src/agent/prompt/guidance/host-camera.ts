import { type GuidanceFacts, hint, loadedWith, SANDBOX_TOOLS_REFERENCE, toolsOf } from "./guidance-facts.js";
const CAMERA_TOOLS = ["cameras", "snapshot", "controls", "watch", "events", "stop", "sessions"] as const;
export const hostCameraGuidance = (facts: Pick<GuidanceFacts, "runtime" | "reachLoaders">): string =>
    `The owner's computers' cameras can be seen through from here where their cards allow it ("See through its cameras"). ` +
    `The \`camera\` tools (${toolsOf(facts, "camera", CAMERA_TOOLS)}) list them, take a snapshot you see as an image, change zoom, focus, exposure, pan and tilt, and run watching sessions that keep a frame every few seconds or on a change and can wake this conversation when the scene changes.${loadedWith(facts, "them", "+camera", "camera")} ` +
    'For video in the shell, `host-camera` (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`, `host-camera record <device>:default --seconds 10 -o clip.mkv`, `host-camera stream <device>:default | ffmpeg -f mjpeg -i - …`, and `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV (`cv2.VideoCapture("http://127.0.0.1:8090/")`) or a browser reads. ' +
    "A camera sees the owner's REAL room and its light comes on while anything here reads it: viewing, recording and watching require the owner's request and are authorized only for its duration. " +
    'A camera that is not granted, or a session that stopped as `revoked`, is the owner\'s decision: the switch is requested through `capabilities request <device> --set seeCamera=on --why "…"`. Other cameras, programs or screenshots do not extend that grant.';
export const hostCameraPointer = (facts: Pick<GuidanceFacts, "runtime" | "reachLoaders">): string =>
    `The owner's computers' cameras can be seen through from here where their cards allow it: the \`camera\` tools take ` +
    `snapshots and watch${hint(facts, "+camera", "camera")}, and \`host-camera\` records video. Its light comes on: viewing, recording and watching require the owner's request for their duration. Cameras not granted or \`revoked\` are unavailable. ${`${SANDBOX_TOOLS_REFERENCE} documents them.`}`;
