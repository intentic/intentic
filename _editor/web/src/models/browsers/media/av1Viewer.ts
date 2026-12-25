// WHETHER THIS BROWSER IS SENT AV1. castd encodes a window in AV1 with full colour (4:4:4, `av01.1`) while every viewer of
// it says it decodes that as fast as pictures come (MEDIA_AV1_QUERY on the media socket), and in H.264 otherwise. No
// graphics card decodes AV1 in full colour, so it is the processor that does (dav1d in Chromium and Firefox: 2 ms a
// picture at 1920x1080): a computer with cores to spare says yes, a phone never, since its battery would pay for it. A
// browser that said yes and then cannot decode the stream is not asked again (`refuse`), and dials for H.264.

/** What is asked of the browser, handed in for the tests. */
export interface Av1World {
    readonly touch: () => boolean;
    readonly cores: () => number;
    // Whether WebCodecs decodes `config` at all, and whether the browser expects to keep up with it.
    readonly supported: (config: VideoDecoderConfig) => Promise<boolean>;
    readonly smooth: (video: VideoConfiguration) => Promise<boolean>;
}

export interface Av1Viewer {
    readonly takes: () => Promise<boolean>;
    readonly refuse: () => void;
}

// castd's own: high profile, level 4.0, 8 bits. A larger screen's level is higher, but the decoder is the same.
const CODEC = `av01.1.08M.08`;
const WIDTH = 1920;
const HEIGHT = 1080;
const MIN_CORES = 4;

const browser: Av1World = {
    touch: () => globalThis.matchMedia?.(`(hover: none) and (pointer: coarse)`).matches === true,
    cores: () => navigator.hardwareConcurrency ?? 0,
    supported: async (config) => `VideoDecoder` in globalThis && (await VideoDecoder.isConfigSupported(config)).supported === true,
    smooth: async (video) => {
        const said = await navigator.mediaCapabilities?.decodingInfo({ type: `file`, video });
        return said === undefined || (said.supported && said.smooth);
    },
};

export const av1Viewer = (world: Av1World = browser): Av1Viewer => {
    let asked: Promise<boolean> | undefined;
    let refused = false;
    const ask = async (): Promise<boolean> => {
        try {
            return (
                !world.touch() &&
                world.cores() >= MIN_CORES &&
                (await world.supported({ codec: CODEC, codedWidth: WIDTH, codedHeight: HEIGHT, optimizeForLatency: true })) &&
                (await world.smooth({
                    contentType: `video/mp4; codecs="${CODEC}"`,
                    width: WIDTH,
                    height: HEIGHT,
                    bitrate: 10_000_000,
                    framerate: 60,
                }))
            );
        } catch {
            // allow(silent-catch): a browser that cannot be asked is sent H.264, which every one of them decodes.
            return false;
        }
    };
    return {
        takes: async () => !refused && (await (asked ??= ask())),
        refuse: () => {
            refused = true;
        },
    };
};

/** This page's own: what one window finds out holds for all of them. */
export const av1 = av1Viewer();
