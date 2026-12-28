import { MEDIA_AV1_QUERY, MEDIA_AV1_SLOW, MEDIA_H264_QUERY } from "@intentic/sandbox-contract/browser-wire";

// WHICH CODECS THIS BROWSER IS SENT, said on every dial of a media socket. The picture goes out in AV1 with full colour
// (4:4:4, `av01.1`) while every viewer of it says it decodes that as fast as pictures come, and in H.264 otherwise. No
// graphics card decodes AV1 in full colour, so it is the processor that does (dav1d in Chromium and Firefox: 2 ms a picture
// at 1920x1080): a computer with cores to spare says yes, a phone that it would rather not, since its battery would pay for
// it. Intentic's own browser goes out without H.264, which takes a licence, and plays AV1 alone: whoever watches beside it
// is then sent AV1 too, slow at it or not.
//
// A browser that said yes and then cannot decode the stream is not asked again (`refuse`), and dials for H.264.

/** What is asked of the browser, handed in for the tests. */
export interface CodecWorld {
    readonly touch: () => boolean;
    readonly cores: () => number;
    // Whether WebCodecs decodes `config` at all; undefined in a browser without it.
    readonly supported: (config: VideoDecoderConfig) => Promise<boolean | undefined>;
    // Whether the browser expects to keep up with it.
    readonly smooth: (video: VideoConfiguration) => Promise<boolean>;
}

type Takes = `h264` | `eitherButH264` | `either` | `av1`;

export interface CodecViewer {
    // The part of a dial's query that says it.
    readonly query: () => Promise<string>;
    // AV1 came, and did not decode. True where the next dial asks for something else.
    readonly refuse: () => boolean;
}

// castd's own: high profile, level 4.0, 8 bits. A larger screen's level is higher, but the decoder is the same.
const AV1 = `av01.1.08M.08`;
const H264 = `avc1.640028`;
const WIDTH = 1920;
const HEIGHT = 1080;
const MIN_CORES = 4;

const QUERY: Record<Takes, string> = {
    h264: ``,
    eitherButH264: `&${MEDIA_AV1_QUERY}=${MEDIA_AV1_SLOW}`,
    either: `&${MEDIA_AV1_QUERY}=1`,
    av1: `&${MEDIA_AV1_QUERY}=1&${MEDIA_H264_QUERY}=0`,
};

const browser: CodecWorld = {
    touch: () => globalThis.matchMedia?.(`(hover: none) and (pointer: coarse)`).matches === true,
    cores: () => navigator.hardwareConcurrency ?? 0,
    supported: async (config) => (`VideoDecoder` in globalThis ? (await VideoDecoder.isConfigSupported(config)).supported === true : undefined),
    smooth: async (video) => {
        const said = await navigator.mediaCapabilities?.decodingInfo({ type: `file`, video });
        return said === undefined || (said.supported && said.smooth);
    },
};

export const codecViewer = (world: CodecWorld = browser): CodecViewer => {
    const plays = (codec: string) => world.supported({ codec, codedWidth: WIDTH, codedHeight: HEIGHT, optimizeForLatency: true });
    const keepsUp = async (): Promise<boolean> =>
        !world.touch() &&
        world.cores() >= MIN_CORES &&
        (await world.smooth({
            contentType: `video/mp4; codecs="${AV1}"`,
            width: WIDTH,
            height: HEIGHT,
            bitrate: 10_000_000,
            framerate: 60,
        }));
    const ask = async (): Promise<Takes> => {
        try {
            if ((await plays(AV1)) !== true) {
                return `h264`;
            }
            return (await plays(H264)) === false ? `av1` : (await keepsUp()) ? `either` : `eitherButH264`;
        } catch {
            // a browser that cannot be asked is sent H.264, which every other one decodes.
            return `h264`;
        }
    };
    let asked: Promise<Takes> | undefined;
    let takes: Takes | undefined;
    let refused = false;
    return {
        query: async () => {
            takes = await (asked ??= ask());
            return QUERY[refused ? `h264` : takes];
        },
        refuse: () => {
            const other = !refused && takes !== `av1`;
            refused ||= other;
            return other;
        },
    };
};

/** This page's own: what one window finds out holds for all of them. */
export const codecs = codecViewer();
