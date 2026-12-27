// WHAT A CALL SENDS TO WHOM. Everybody in a call sends straight to everybody else, so each picture is encoded and uploaded
// once per person who watches it. What keeps that affordable is never sending more than is looked at: each browser says how
// large it draws each picture (callLink.ts `want`), and gets that size and no larger, or none at all while it draws none.
// Pure, so each rule is tested by value (quality.test.ts).

/** One picture as it goes to one person. */
export interface PicturePlan {
    readonly active: boolean;
    /** Lines tall, at most: the camera's own height scaled down to this. */
    readonly height: number;
    readonly kbps: number;
    readonly fps: number;
}

const NOTHING: PicturePlan = { active: false, height: 0, kbps: 0, fps: 0 };

// The sizes a camera goes out in, and what each takes to look clean at 30 pictures a second.
const CAMERA_STEPS = [
    { height: 720, kbps: 1_700 },
    { height: 540, kbps: 1_000 },
    { height: 360, kbps: 600 },
    { height: 270, kbps: 350 },
    { height: 180, kbps: 200 },
] as const;
/** What a camera is opened at: more than this is encoded for nobody, every tile being smaller. */
export const CAMERA_HEIGHT = 720;
// An encoder for each person: how tall a camera may go out to so many at once before a laptop's fan or a phone's battery
// is what everybody hears about.
const cameraCeiling = (peers: number): number => (peers <= 2 ? 720 : peers <= 3 ? 540 : peers <= 5 ? 360 : 270);
// What one browser sends in all, cameras and screen together.
const UPLINK_KBPS = 5_000;

/** The camera to one of `peers` people, who draws it `wanted` lines tall. */
export const cameraPlan = (wanted: number, peers: number): PicturePlan => {
    if (wanted <= 0) {
        return NOTHING;
    }
    const ceiling = Math.min(cameraCeiling(peers), CAMERA_HEIGHT);
    const allowed = CAMERA_STEPS.filter((step) => step.height <= ceiling);
    // The smallest that is no smaller than what is drawn: scaling up is seen, scaling down is only paid for.
    const step = allowed.findLast((each) => each.height >= wanted) ?? allowed[0] ?? CAMERA_STEPS[4];
    return { active: true, height: step.height, kbps: Math.min(step.kbps, Math.floor(UPLINK_KBPS / 2 / peers)), fps: 30 };
};

// A browser that knows nothing of the way yet guesses 300 kbps, and at that sends a camera at a third of its lines, and for
// seconds after it knows better. An ordinary line takes this much at once, and is backed off from within a second if not.
const START_KBPS = 600;
const PICTURES = /^a=rtpmap:(\d+) (?:VP8|VP9|H264|H265|AV1)\//i;

/** Where the guess at the way to each of `peers` people begins. */
export const startKbps = (peers: number): number => Math.min(START_KBPS, Math.floor(UPLINK_KBPS / 2 / peers));

/** Their description as this browser reads it: the camera, its second line, begins at `kbps`. Chrome's and Safari's word for it, which others pass over. */
export const beginningAt = (sdp: string, kbps: number): string => {
    const parts = sdp.split(/^(?=m=)/m);
    const camera = parts[2];
    if (camera === undefined) {
        return sdp;
    }
    const lines = camera.split(`\r\n`);
    const said = `x-google-start-bitrate=${kbps}`;
    parts[2] = lines
        .flatMap((line) => {
            const shape = /^a=fmtp:(\d+) /.exec(line)?.[1];
            if (shape !== undefined) {
                return lines.some((other) => PICTURES.exec(other)?.[1] === shape) ? [`${line};${said}`] : [line];
            }
            const codec = PICTURES.exec(line)?.[1];
            return codec === undefined || lines.some((other) => other.startsWith(`a=fmtp:${codec} `)) ? [line] : [line, `a=fmtp:${codec} ${said}`];
        })
        .join(`\r\n`);
    return parts.join(``);
};

// A shared screen is read, so its lines are kept and its pictures a second are what gives.
const SCREEN_KBPS = 2_500;
const SCREEN_KBPS_LEAST = 500;
export const SCREEN_FPS = 15;
/** How a screen is taken. Its pictures a second are kept to here, as a browser sends every one it is given of a screen. */
export const screenShape = (fps: number): MediaTrackConstraints => ({ width: { max: 2_560 }, height: { max: 1_600 }, frameRate: { max: fps } });

export const screenFps = (peers: number): number => (peers > 4 ? 8 : SCREEN_FPS);

/** A shared screen to one of `peers` people: whole, however small they draw it, since words scaled twice are not words. */
export const screenPlan = (wanted: number, peers: number, height: number): PicturePlan =>
    wanted <= 0 ? NOTHING : { active: true, height, kbps: Math.max(SCREEN_KBPS_LEAST, Math.min(SCREEN_KBPS, Math.floor(UPLINK_KBPS / peers))), fps: screenFps(peers) };

/** The voice. Opus sounds whole at this; twice over at a table for two or three, where a lost packet is heard. */
export const VOICE_KBPS = 40;

/* CODECS. A description lists them in the order its writer would like to be sent them. */

export type PictureUse = `camera` | `screen`;
type Named = Pick<RTCRtpCodec, `mimeType` | `sdpFmtpLine`>;

const nameOf = (codec: Named): string => codec.mimeType.toLowerCase();
// Not pictures themselves but what repairs them: kept, after everything that is.
const REPAIRS: ReadonlySet<string> = new Set([`video/rtx`, `video/red`, `video/ulpfec`, `video/flexfec-03`]);
// By what the encoder costs when nothing in the machine helps with it: the camera's, thirty times a second and once a
// person. A screen barely moves, so there the one that draws words sharpest in the fewest bits comes first.
const ORDER: Record<PictureUse, readonly string[]> = {
    camera: [`video/vp8`, `video/vp9`, `video/h264`, `video/av1`],
    screen: [`video/av1`, `video/vp9`, `video/h264`, `video/vp8`],
};
// Among those the machine has a chip for, the ones that look best come first.
const HELPED = [`video/av1`, `video/vp9`, `video/h264`, `video/h265`, `video/vp8`];

/**
 * The codecs of a picture in the order to ask for them: those this machine has a chip for (`helped`, by mime type), then
 * the rest by what they cost it. Every one is kept, since the other side may have only the last.
 */
export const orderCodecs = <Codec extends Named>(codecs: readonly Codec[], use: PictureUse, helped: ReadonlySet<string>): Codec[] => {
    const rank = (codec: Codec): number => {
        const name = nameOf(codec);
        if (REPAIRS.has(name)) {
            return 1_000;
        }
        if (use === `camera` && helped.has(name)) {
            return HELPED.indexOf(name);
        }
        const at = ORDER[use].indexOf(name);
        return 100 + (at === -1 ? 50 : at);
    };
    // H.264 comes in several shapes; packetization mode 1 is the one every encoder and phone speaks.
    const mode = (codec: Codec): number => (nameOf(codec) === `video/h264` && !/packetization-mode=1/.test(codec.sdpFmtpLine ?? ``) ? 1 : 0);
    return codecs.toSorted((a, b) => rank(a) - rank(b) || mode(a) - mode(b));
};

/** The voice's codecs: each packet carrying the one before it again (RED) first while so few talk that it costs little. */
export const orderVoice = <Codec extends Named>(codecs: readonly Codec[], twice: boolean): Codec[] => {
    const rank = (codec: Codec): number => {
        const name = nameOf(codec);
        return name === `audio/red` ? (twice ? 0 : 2) : name === `audio/opus` ? 1 : 3;
    };
    return codecs.toSorted((a, b) => rank(a) - rank(b));
};

/* HOW IT GOES, from what the connection counts. */

export interface LinkFigures {
    /** There and back, in ms. */
    readonly rtt: number | undefined;
    /** Packets of theirs that never came, 0 to 1, since the last reading. */
    readonly loss: number;
    readonly jitter: number;
    /** Over a relay rather than straight. */
    readonly relayed: boolean;
}
export type LinkHealth = `good` | `fair` | `poor`;

/** What a person would say of it: a voice survives a few lost packets and a third of a second; past that they talk over each other. */
export const healthOf = ({ rtt, loss, jitter }: Pick<LinkFigures, `rtt` | `loss` | `jitter`>): LinkHealth => {
    if (loss > 0.1 || (rtt ?? 0) > 600 || jitter > 120) {
        return `poor`;
    }
    return loss > 0.03 || (rtt ?? 0) > 300 || jitter > 50 ? `fair` : `good`;
};
