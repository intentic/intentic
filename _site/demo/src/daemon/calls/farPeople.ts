import type { OpenMedia } from "@intentic/web/call-media";
import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";

// THE PEOPLE A DEMO CALL IS WITH, as their own browsers would show them: a face in a room, drawn in this page and sent through
// a real connection to the editor in the same page. Nobody speaks aloud on a page a visitor opened: what they send is silence,
// and the ring round each face follows the turns they would take (`talks`).

const FPS = 15;
const SILENCE_HZ = 0;

/** How loud somebody is at a moment, by their place in the talk: a few seconds each, in syllables, then somebody else's turn. */
const loudAt = (place: number, of: number, at: number): number => {
    const turn = 4.2;
    if (Math.floor(at / turn) % Math.max(2, of) !== place) {
        return 0;
    }
    const syllables = Math.sin(at * 17) * 0.5 + Math.sin(at * 7.3 + place) * 0.35 + 0.35;
    return Math.max(0, syllables) * 0.18;
};

const receivers = new WeakMap<RTCRtpReceiver, () => number>();
let patched = false;
/** Has what is heard from `receivers` read as somebody talking, where the sound itself is silence. */
export const talks = (connection: RTCPeerConnection, place: number, of: () => number): void => {
    if (!patched) {
        patched = true;
        const real = RTCRtpReceiver.prototype.getSynchronizationSources;
        RTCRtpReceiver.prototype.getSynchronizationSources = function (this: RTCRtpReceiver): RTCRtpSynchronizationSource[] {
            const level = receivers.get(this);
            return level === undefined ? real.call(this) : [{ audioLevel: level(), rtpTimestamp: 0, source: 0, timestamp: performance.now() }];
        };
    }
    for (const receiver of connection.getReceivers()) {
        receivers.set(receiver, () => loudAt(place, of(), performance.now() / 1_000));
    }
};

const silence = (): MediaStream => {
    const context = new AudioContext();
    const tone = context.createOscillator();
    tone.frequency.value = SILENCE_HZ;
    const out = context.createMediaStreamDestination();
    tone.connect(out);
    tone.start();
    return out.stream;
};

const drawn = (width: number, height: number, draw: (canvas: CanvasRenderingContext2D, at: number) => void): MediaStream => {
    const canvas = document.createElement(`canvas`);
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext(`2d`);
    if (context === null) {
        throw new Error(`this browser cannot draw the demo's people`);
    }
    const stream = canvas.captureStream(FPS);
    const [track] = stream.getVideoTracks();
    const drawing = setInterval(() => {
        if (track?.readyState === `ended`) {
            clearInterval(drawing);
            return;
        }
        draw(context, performance.now() / 1_000);
    }, 1_000 / FPS);
    draw(context, performance.now() / 1_000);
    return stream;
};

// A wall with the light falling on it from one side, a shelf, and whoever it is before it, never quite still.
const room = (face: HTMLImageElement, hue: number) => (context: CanvasRenderingContext2D, at: number): void => {
    const { width, height } = context.canvas;
    const wall = context.createLinearGradient(0, 0, width, height);
    wall.addColorStop(0, `hsl(${hue} 32% 74%)`);
    wall.addColorStop(1, `hsl(${hue + 24} 26% 42%)`);
    context.fillStyle = wall;
    context.fillRect(0, 0, width, height);
    context.fillStyle = `hsl(${hue + 200} 18% 30% / 0.35)`;
    context.fillRect(width * 0.66, height * 0.3, width * 0.3, height * 0.025);
    for (const [index, tall] of [0.16, 0.2, 0.13, 0.18].entries()) {
        context.fillStyle = `hsl(${hue + index * 50} 30% ${40 + index * 7}% / 0.8)`;
        context.fillRect(width * (0.69 + index * 0.05), height * (0.3 - tall), width * 0.035, height * tall);
    }
    if (face.complete && face.naturalWidth > 0) {
        const size = height * 0.98;
        const sway = Math.sin(at * 0.9) * height * 0.008;
        const nod = Math.sin(at * 2.1) * height * 0.006;
        context.save();
        context.beginPath();
        context.arc(width * 0.46 + sway, height * 0.56 + nod, size / 2, 0, Math.PI * 2);
        context.clip();
        context.drawImage(face, width * 0.46 - size / 2 + sway, height * 0.56 - size / 2 + nod, size, size);
        context.restore();
    }
};

// What one of them shares: the figures the conversation with the research sandbox is about.
const TIERS = [
    [`Starter`, 6.1, 6.6],
    [`Pro`, 5.8, 9.5],
    [`Team`, 3, 2.9],
] as const;
const figures = (context: CanvasRenderingContext2D, at: number): void => {
    const { width, height } = context.canvas;
    context.fillStyle = `#fbfaf8`;
    context.fillRect(0, 0, width, height);
    context.fillStyle = `#26221e`;
    context.font = `600 44px system-ui, sans-serif`;
    context.fillText(`Churn by plan, October`, 72, 108);
    const floor = height - 120;
    for (const [index, [name, before, after]] of TIERS.entries()) {
        const left = 120 + index * 380;
        for (const [side, value] of [before, after].entries()) {
            const tall = value * 52;
            context.fillStyle = side === 0 ? `#d8d2c8` : `#b4531a`;
            context.fillRect(left + side * 118, floor - tall, 104, tall);
            context.fillStyle = `#26221e`;
            context.font = `500 26px system-ui, sans-serif`;
            context.fillText(`${value.toFixed(1)}%`, left + side * 118 + 18, floor - tall - 16);
        }
        context.fillStyle = `#6b645b`;
        context.font = `400 28px system-ui, sans-serif`;
        context.fillText(name, left + 60, floor + 48);
    }
    // Whoever shares it is pointing at the bar they talk about.
    const x = 630 + Math.sin(at * 0.8) * 40;
    const y = 300 + Math.cos(at * 0.6) * 30;
    context.fillStyle = `#26221e`;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + 8, y + 30);
    context.lineTo(x + 24, y + 22);
    context.closePath();
    context.fill();
};

/** What somebody's browser opens when the call asks it to, drawn from the fingerprint their contact wears. */
export const farMedia = (fingerprint: string, hue: number): OpenMedia => {
    const face = new Image();
    face.src = faceOfHash(identityHash(fingerprint));
    return {
        mic: async () => silence(),
        camera: async () => {
            const [track] = drawn(960, 540, room(face, hue)).getVideoTracks();
            if (track === undefined) {
                throw new Error(`no picture was drawn`);
            }
            return track;
        },
        screen: async () => drawn(1_280, 800, figures),
    };
};

/**
 * The visitor's own devices, for a call in the demo: a camera is drawn, never opened, and a computer with no microphone, or
 * one whose visitor keeps it to themselves, sends silence.
 */
export const visitorMedia = (fingerprint: string): void => {
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    if (devices === undefined) {
        return;
    }
    const real = devices.getUserMedia.bind(devices);
    const own = farMedia(fingerprint, 28);
    devices.getUserMedia = async (constraints) => {
        if (constraints?.video) {
            return new MediaStream([await own.camera(undefined)]);
        }
        try {
            return await real(constraints);
        } catch {
            return silence();
        }
    };
};
