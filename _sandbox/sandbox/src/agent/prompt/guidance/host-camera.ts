import { type GuidanceFacts, hint, loadedWith, SANDBOX_TOOLS_REFERENCE, toolsOf } from "./guidance-facts.js";

/* THE OWNER'S COMPUTERS' CAMERAS, AS A TURN IS TOLD OF THEM (2026-12-02; hosts/camera/). Said only where the `camera`
   server is mounted, which is where a computer this turn may reach has an agent that can lend its cameras
   (harness-servers.ts cameraServerFor, from facts already held): on any other turn it is a paragraph about nothing. A
   camera sees the owner's real room, so the paragraph is mostly about when not to look. */

const CAMERA_TOOLS = ["cameras", "snapshot", "controls", "watch", "events", "stop", "sessions"] as const;

export const hostCameraGuidance = (facts: Pick<GuidanceFacts, "runtime">): string =>
    `The owner's computers' cameras can be seen through from here where their cards allow it ("See through its cameras"). ` +
    `The \`camera\` tools (${toolsOf(facts, "camera", CAMERA_TOOLS)}) list them, take a snapshot you see as an image, change zoom, focus, exposure, pan and tilt, and run watching sessions that keep a frame every few seconds or on a change and can wake this conversation when the scene changes.${loadedWith(facts, "them", "+camera")} ` +
    "For video in the shell, `host-camera` (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`, `host-camera record <device>:default --seconds 10 -o clip.mkv`, `host-camera stream <device>:default | ffmpeg -f mjpeg -i - …`, and `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV (`cv2.VideoCapture(\"http://127.0.0.1:8090/\")`) or a browser reads. " +
    'A camera sees the owner\'s REAL room and its light comes on while anything here reads it: never look, record or watch unasked, only for what the person asked for, set back any control you changed, and stop every session and stream once that is done. ' +
    'A camera that is not granted, or a session that stopped as `revoked`, is the owner\'s decision: ask for the switch with `capabilities request <device> --set seeCamera=on --why "…"`, and never route around it through another camera, a program or a screenshot.';

// The same in one line for the on-demand arm (guidance-reach.ts says why), with the one rule a turn must hold before it
// reads anything else. 2026-12-04: no turn of the 917 since 11-15 called a `camera` tool; 2 ran `host-camera`.
export const hostCameraPointer = (facts: Pick<GuidanceFacts, "runtime" | "lean">): string =>
    `The owner's computers' cameras can be seen through from here where their cards allow it: the \`camera\` tools take ` +
    `snapshots and watch${hint(facts, "+camera")}, and \`host-camera\` records video. Its light comes on: never look, ` +
    `record or watch unasked, set back any control you changed, stop every session once done, and treat a camera not ` +
    `granted or \`revoked\` as the owner's decision. ${ 
    // Under the lean form (guidance.ts) where the rest is, not a rule to read it first; the boundaries above stay whole.
    facts.lean === true ? `${SANDBOX_TOOLS_REFERENCE} documents them.` : `Read ${SANDBOX_TOOLS_REFERENCE} first.`}`;
