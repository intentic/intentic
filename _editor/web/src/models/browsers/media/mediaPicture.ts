import type { BrowserMediaClientMessage, MediaCursor } from "@intentic/sandbox-contract/browser-wire";
import { ref, type Ref, shallowRef } from "vue";
import { av1 } from "./av1Viewer";
import { type ClipboardOut, stageClipboard } from "./clipboardOut";
import { blankCursorImage, cursorCss, DOT_CURSOR, saysHidden, supportsImageSetCursor } from "./cursorCss";
import type { FrameWindow } from "./displayRate";
import type { MediaStats } from "./frameBook";
import { type MediaHello, type MediaOffer, type MediaServerMessage, type MediaStandby, readMediaText } from "./mediaMessages";
import { mediaRtc, type PeerLike } from "./mediaRtc";
import { type MediaBox, mediaSize } from "./mediaSize";
import { windowOf } from "./pixelRatio";
import { mediaSocket, type MediaSocket } from "./mediaSocket";
import { mediaSound, type MediaSound } from "./sound/mediaSound";
import { mediaTrack, type MediaTrack, type VideoLike } from "./track/mediaTrack";
import { type MediaWorker, startMediaWorker } from "./mediaWorker";
import type { FromWorker } from "./worker/workerWire";

// ONE LIVE PICTURE ON ITS MEDIA SOCKET, AS THE PAGE HOLDS IT. The window's own socket (browser view, desktop view, a
// sign-in window) names castd's address in `media`; from then on the picture, the sound, the pointer and keys, the
// clipboard and the box travel on the media socket, which a decode worker holds and draws from (decodeCore.ts). The
// page keeps what it acts on: castd's `hello` (the picture's size and scale, whether this viewer may drive), the
// cursor, a copy made in the window, the stats while shown, and the sound's controls. useScreencast composes this
// beside the window's own socket. Where castd offers one, a peer connection straight to it (mediaRtc.ts) carries the
// stream and the viewer's messages beside the socket, which stays as control and fallback; a view that can show a
// `<video>` (a connected computer's screen) asks for the pictures on the peer's video track (track/mediaTrack.ts).

interface Size {
    readonly width: number;
    readonly height: number;
}

export interface MediaPicture {
    // A hello came on the socket now open: the picture is this socket's, and input goes on it.
    readonly live: Ref<boolean>;
    readonly hello: Ref<MediaHello | undefined>;
    // The canvas's size in its own pixels, from its first frame of each size.
    readonly painted: Ref<Size | undefined>;
    // A frame has been drawn since the last hello.
    readonly pictured: Ref<boolean>;
    readonly cursor: Ref<string>;
    readonly stats: Ref<MediaStats | undefined>;
    // What carries the stream now: the media socket (through the sandbox), or a peer connection straight to its server.
    readonly carrier: Ref<`socket` | `peer`>;
    // The pictures ride the peer's video track: the view shows the `<video>` it attached, not the canvas.
    readonly tracked: Ref<boolean>;
    // Where the pointer is on the picture, in its pixels, as castd last said (`pointer`), and its look as castd sent it.
    readonly pointer: Ref<{ readonly x: number; readonly y: number } | undefined>;
    readonly cursorLook: Ref<MediaCursor | undefined>;
    // The computer's pointer is hidden (castd said `none`, or its image has nothing to see in it): `cursor` is then the
    // dot that stands in for it (cursorCss.ts), and nothing draws the computer's pointer over the picture.
    readonly cursorHidden: Ref<boolean>;
    readonly sound: MediaSound;
    // Why no picture will ever come (this browser cannot decode castd's stream).
    readonly failed: Ref<string | undefined>;
    readonly offer: (offer: MediaOffer) => void;
    readonly send: (message: BrowserMediaClientMessage) => void;
    readonly attach: (canvas: HTMLCanvasElement | null) => void;
    // The `<video>` the track's pictures are shown in, where the view asked for the track.
    readonly attachVideo: (video: VideoLike | null) => void;
    // A canvas over that `<video>`, of the same size and place: the exact pixels of what has gone still.
    readonly attachOverlay: (canvas: HTMLCanvasElement | null) => void;
    readonly requestSize: (width: number, height: number) => void;
    // Asks for the stage's size if it is to be asked and was not; gives the window another instead (mediaSize.ts).
    readonly askSize: () => void;
    readonly giveSize: (box: MediaBox) => void;
    readonly setVisible: (visible: boolean) => void;
    // The tab the picture shows (window and page); `switching` when the person picked it.
    readonly showPage: (key: string, switching: boolean) => void;
    readonly fronted: (key: string) => void;
    readonly showStats: (on: boolean) => void;
    readonly edgeColour: () => string | undefined;
    // The stage changed size: the worker reads the edge colour again.
    readonly sampleEdge: () => void;
    // A press or key in the stage: a held copy is written, and sound may start.
    readonly gesture: () => void;
    // Back to the window's own socket's picture (it sent `ready`), or another window: everything goes but the tabs'
    // last pictures.
    readonly stop: () => void;
    readonly dispose: () => void;
}

export interface MediaPictureOptions {
    readonly base: () => string | undefined;
    readonly askFresh: () => void;
    // Called as each hello lands, after this view's own state took it.
    readonly onHello?: (hello: MediaHello) => void;
    // There is no picture to send now, on a socket that stays open; the next hello ends it.
    readonly onStandby?: (standby: MediaStandby) => void;
    readonly onPicture?: () => void;
    readonly onDrop?: () => void;
    // Whether the edge in front of the sandbox declared WebTransport (the socket may ride its session), and whether a
    // peer connection could be any shorter than the socket's way (not on the loopback shortcut). Neither by default.
    readonly webTransport?: () => boolean;
    readonly peerWanted?: () => boolean;
    // The STUN servers a peer gathers with, for a server behind its own NAT (a connected computer's remoted).
    readonly iceServers?: () => readonly RTCIceServer[] | undefined;
    // A size the caller is not to ask for now: the window is at one of its own (see useScreencast's `leaveSize`).
    readonly leaveSize?: () => boolean;
    // Ask for the pictures on the peer's video track: a view that shows a `<video>` (attachVideo). Off by default.
    readonly track?: () => boolean;
    // This browser cannot decode castd's stream, in the decoder's words: no picture will come on this path.
    readonly onFailed?: (message: string) => void;
    // Seams for a test: the worker, the clipboard's, the peer connection, and the display's refresh rate.
    readonly worker?: () => MediaWorker | undefined;
    readonly clipboard?: ClipboardOut;
    readonly peer?: () => PeerLike | undefined;
    readonly displayRate?: (view: FrameWindow) => Promise<number | undefined>;
}

// What the page shows of the picture, and how it is forgotten when the picture goes.
const pictureRefs = () => {
    const refs = {
        live: ref(false),
        hello: shallowRef<MediaHello | undefined>(),
        painted: shallowRef<Size | undefined>(),
        pictured: ref(false),
        cursor: ref(`default`),
        stats: shallowRef<MediaStats | undefined>(),
        carrier: ref<`socket` | `peer`>(`socket`),
        failed: ref<string | undefined>(),
        pointer: shallowRef<{ readonly x: number; readonly y: number } | undefined>(),
        cursorLook: shallowRef<MediaCursor | undefined>(),
        cursorHidden: ref(false),
    };
    let edge: string | undefined;
    return {
        refs,
        edge: () => edge,
        setEdge: (colour: string | undefined): void => {
            edge = colour;
        },
        clear: (): void => {
            refs.live.value = false;
            refs.hello.value = undefined;
            refs.painted.value = undefined;
            refs.pictured.value = false;
            refs.cursor.value = `default`;
            refs.carrier.value = `socket`;
            refs.failed.value = undefined;
            refs.pointer.value = undefined;
            refs.cursorLook.value = undefined;
            refs.cursorHidden.value = false;
            edge = undefined;
        },
    };
};

// Where the worker's word goes besides the page's refs: anything about the socket to the socket, what it would send on
// the socket while the peer carries the viewer's messages to the peer, a stream this browser cannot decode to whoever
// falls back, and a drawn picture to the page.
interface WorkerOutlets {
    readonly socket: { readonly fromWorker: (message: FromWorker) => void };
    readonly peerSend: (message: BrowserMediaClientMessage) => void;
    // The stream cannot be decoded: true where another one was asked for instead.
    readonly retried: () => boolean;
    readonly failed: ((message: string) => void) | undefined;
    readonly picture: () => void;
    // The pictures ride the track: the worker's numbers are of a channel carrying none.
    readonly tracked: () => boolean;
}

// What the worker says about the picture itself, onto the page's refs, and the rest to its outlet.
const workerReader =
    (state: ReturnType<typeof pictureRefs>, sound: MediaSound, to: WorkerOutlets) =>
    (message: FromWorker): void => {
        const { refs } = state;
        if (message.type === `peerSend`) {
            to.peerSend(message.message);
        } else if (message.type === `painted`) {
            refs.painted.value = { width: message.width, height: message.height };
        } else if (message.type === `picture`) {
            refs.pictured.value = true;
            to.picture();
        } else if (message.type === `edge`) {
            state.setEdge(message.colour);
        } else if (message.type === `stats` && !to.tracked()) {
            refs.stats.value = { ...message.stats, audioMs: sound.report.value?.fillMs, audioTargetMs: sound.report.value?.targetMs };
        } else if (message.type === `failed`) {
            if (!to.retried()) {
                refs.failed.value = message.message;
                to.failed?.(message.message);
            }
        } else {
            to.socket.fromWorker(message);
        }
    };

// castd's JSON as the page acts on it, from either carrier: a hello is the picture's geometry and who may drive, a
// cursor the pointer's look, a copy for the person's clipboard; anything about the peer goes to the peer.
const textReader =
    (parts: {
        readonly state: ReturnType<typeof pictureRefs>;
        readonly sound: MediaSound;
        readonly size: ReturnType<typeof mediaSize>;
        readonly clipboard: ClipboardOut;
        readonly onHello: ((hello: MediaHello) => void) | undefined;
        readonly onStandby: ((standby: MediaStandby) => void) | undefined;
        readonly signalled: (message: MediaServerMessage | undefined) => void;
        readonly track: VideoTrack;
    }) =>
    (data: string): void => {
        const { refs } = parts.state;
        const message = readMediaText(data);
        parts.signalled(message);
        parts.track.heard(message);
        if (message?.type === `hello`) {
            refs.hello.value = message;
            refs.live.value = true;
            refs.pictured.value = false;
            // The track's pictures are sized by the hello; the canvas's last size is of a stream gone.
            refs.painted.value = message.track === true ? undefined : refs.painted.value;
            parts.sound.hello(message.audio, message.local);
            parts.size.fresh();
            parts.onHello?.(message);
        } else if (message?.type === `standby`) {
            refs.pictured.value = false;
            parts.onStandby?.(message);
        } else if (message?.type === `pointer`) {
            refs.pointer.value = { x: message.x, y: message.y };
        } else if (message?.type === `cursor`) {
            const look = message.cursor;
            refs.cursorLook.value = look;
            refs.cursorHidden.value = saysHidden(look);
            refs.cursor.value = cursorCss(look, refs.hello.value?.scale ?? 1, supportsImageSetCursor());
            // An image with nothing in it hides the pointer as `none` does (a castd that predates saying so, QEMU's
            // blank cursor): once decoded, unless another look came meanwhile.
            if (look.png !== undefined && look.png !== `` && !refs.cursorHidden.value) {
                void blankCursorImage(look.png).then((blank) => {
                    if (blank && refs.cursorLook.value === look) {
                        refs.cursorHidden.value = true;
                        refs.cursor.value = DOT_CURSOR;
                    }
                });
            }
        } else if (message?.type === `clipboard` && refs.hello.value?.readOnly === false) {
            // A read-only viewer watches: nothing the window copies is written over its clipboard.
            parts.clipboard.remote(message.content);
        }
    };

// The pictures on the peer's video track (track/mediaTrack.ts), as the page holds them: castd's own word on the stream (its
// `stats`) for the overlay, the overlay's numbers read off the browser's own while it is shown, and the hello that says
// whether the track carries the pictures.
const TRACK_STATS_MS = 500;
type VideoTrack = ReturnType<typeof videoTrack>;
const videoTrack = (io: {
    readonly shown: () => void;
    readonly report: () => Promise<RTCStatsReport | undefined>;
    readonly stats: (stats: MediaStats) => void;
}) => {
    const track: MediaTrack = mediaTrack({ shown: io.shown, report: io.report });
    let castd: Parameters<MediaTrack[`stats`]>[0] = { scale: 1 };
    let timer: ReturnType<typeof setInterval> | undefined;
    const showStats = (on: boolean): void => {
        clearInterval(timer);
        // allow(product-polling): WebRTC's getStats has no event; only while the stats overlay is shown
        timer = on ? setInterval(() => void track.stats(castd).then((stats) => stats !== undefined && io.stats(stats)), TRACK_STATS_MS) : undefined;
    };
    return {
        track,
        heard: (message: MediaServerMessage | undefined): void => {
            if (message?.type === `hello`) {
                castd = { ...castd, scale: message.scale };
                track.carrying(message.track === true);
            } else if (message?.type === `stats`) {
                castd = { ...castd, targetKbps: message.targetKbps, queueMs: message.queueMs, sentFps: message.fps };
            }
        },
        showStats,
        dispose: (): void => showStats(false),
    };
};

// The stage changes size every frame of a drag, and each read of the edge copies the picture back off the GPU in the
// worker: one is asked at most every EDGE_SAMPLE_MS. A new size's first frame is read in the worker anyway.
const EDGE_SAMPLE_MS = 250;
const edgeSampler = (ask: () => void, now: () => number = Date.now) => {
    let askedAt = Number.NEGATIVE_INFINITY;
    return (): void => {
        if (now() - askedAt >= EDGE_SAMPLE_MS) {
            askedAt = now();
            ask();
        }
    };
};

// Whether anyone can see the picture, said to castd only as it changes, since castd restarts this viewer's video with a
// keyframe at every `resume`; and said whole on every fresh socket.
const visibility = (send: (message: BrowserMediaClientMessage) => void) => {
    let visible = true;
    return {
        visible: () => visible,
        set: (on: boolean): void => {
            if (on !== visible) {
                send({ type: on ? `resume` : `pause` });
            }
            visible = on;
        },
        opened: (): void => send({ type: visible ? `resume` : `pause` }),
    };
};

export const mediaPicture = (options: MediaPictureOptions): MediaPicture => {
    const state = pictureRefs();
    const { live, hello } = state.refs;
    const seen = visibility((message) => send(message));
    // The stage's own document, which a popped-out window's press focuses rather than this one.
    let stage: HTMLCanvasElement | undefined;
    const clipboard = options.clipboard ?? stageClipboard(() => stage);
    const parts = workerParts(options.worker ?? startMediaWorker, (message) => reader(message));

    const send = (message: BrowserMediaClientMessage): void => {
        if (!peer.send(message)) {
            socket.live.send(message);
        }
    };
    const sound = mediaSound({
        ask: (on) => send({ type: `audio`, on }),
        feed: (port) => parts.post({ type: `audio`, port }, port === undefined ? [] : [port]),
    });
    const drives = (): boolean => live.value && hello.value?.readOnly === false;
    const stageWindow = (): Window => windowOf(stage);
    const mayResize = (): boolean => drives() && options.leaveSize?.() !== true;
    const size = mediaSize((box) => send({ type: `resize`, ...box }), mayResize, stageWindow, options.displayRate);

    const video = videoTrack({
        shown: () => reader({ type: `picture` }),
        report: () => peer.stats(),
        stats: (stats) => (state.refs.stats.value = stats),
    });
    const onText = textReader({
        state,
        sound,
        size,
        clipboard,
        onHello: options.onHello,
        onStandby: options.onStandby,
        signalled: (message) => peer.signalled(message),
        track: video,
    });

    const socket = socketPath(options, parts, onText, {
        opened: () => {
            size.opened();
            seen.opened();
        },
        dropped: () => {
            peer.stop();
            live.value = false;
            sound.shown(false);
            options.onDrop?.();
        },
    });
    const peer = peerPath(options, parts, socket, onText, {
        carried: (open) => (state.refs.carrier.value = open ? `peer` : `socket`),
        took: video.track.took,
    });
    const reader = workerReader(state, sound, {
        socket,
        peerSend: peer.peerSend,
        // AV1 this browser said it takes and cannot decode after all: castd is dialled again as one that takes H.264.
        retried: () => {
            const again = hello.value?.codec.startsWith(`av01.`) === true;
            if (again) {
                av1.refuse();
                socket.live.connect();
            }
            return again;
        },
        failed: options.onFailed,
        tracked: () => video.track.live.value,
        picture: () => {
            sound.shown(seen.visible());
            options.onPicture?.();
        },
    });

    const stop = (): void => {
        peer.stop();
        socket.stop();
        state.clear();
        sound.close();
        clipboard.forget();
        parts.post({ type: `reset` });
    };

    return {
        ...state.refs,
        ...parts.view,
        tracked: video.track.live,
        attachVideo: video.track.attach,
        sound,
        offer: (offer) => {
            parts.worker();
            socket.offer(offer);
        },
        send,
        attach: (canvas) => {
            stage = canvas ?? stage;
            size.moved();
            parts.attach(`canvas`, canvas);
        },
        requestSize: size.measured,
        askSize: size.fresh,
        giveSize: size.give,
        setVisible: (on) => {
            seen.set(on);
            sound.shown(on && state.refs.pictured.value);
        },
        showStats: (on) => {
            parts.post({ type: `stats`, on });
            video.showStats(on);
        },
        edgeColour: state.edge,
        gesture: () => {
            clipboard.gesture();
            sound.gesture();
        },
        stop,
        dispose: () => {
            stop();
            video.dispose();
            size.dispose();
            socket.live.dispose();
            parts.terminate();
        },
    };
};

// The media socket (mediaSocket.ts), dialled by the worker, its JSON to the page's reader.
const socketPath = (
    options: MediaPictureOptions,
    parts: ReturnType<typeof workerParts>,
    onText: (data: string) => void,
    on: { readonly opened: () => void; readonly dropped: () => void },
): MediaSocket =>
    mediaSocket({
        worker: parts.worker,
        base: options.base,
        askFresh: options.askFresh,
        onText,
        webTransport: options.webTransport,
        onOpen: on.opened,
        onDrop: on.dropped,
    });

// The peer connection beside the socket (mediaRtc.ts), wired to the page and the worker: what arrives on it reaches both
// as the socket's own messages do, the viewer's messages go on it while it is open, and castd's word about it (from
// either carrier) goes to it.
const peerPath = (
    options: MediaPictureOptions,
    parts: ReturnType<typeof workerParts>,
    socket: MediaSocket,
    onText: (data: string) => void,
    track: { readonly carried: (open: boolean) => void; readonly took: (track: MediaStreamTrack | undefined) => void },
) => {
    const rtc = mediaRtc({
        signal: (message) => socket.live.send(message),
        arrived: (data) => {
            socket.heard();
            if (data instanceof ArrayBuffer) {
                parts.post({ type: `peerData`, data }, [data]);
            } else {
                onText(data);
                parts.post({ type: `peerData`, data });
            }
        },
        carrying: (open) => {
            track.carried(open);
            parts.post({ type: `peer`, open });
        },
        wanted: options.peerWanted ?? (() => false),
        iceServers: options.iceServers,
        track: options.track,
        onTrack: track.took,
        peer: options.peer,
    });
    return {
        send: rtc.send,
        stop: rtc.stop,
        stats: rtc.stats,
        signalled: (message: MediaServerMessage | undefined): void => {
            if (message?.type === `hello`) {
                rtc.hello(message.rtc === true);
            } else if (message?.type === `rtcAnswer`) {
                rtc.answer(message.sdp);
            } else if (message?.type === `rtcClosed`) {
                rtc.closed(message.reason);
            }
        },
        // What the worker would have sent on the socket while the peer carried the viewer's messages. A peer that closed
        // since leaves it to the socket, once the worker has heard so.
        peerSend: (message: BrowserMediaClientMessage): void => {
            if (!rtc.send(message)) {
                parts.post({ type: `peer`, open: false });
                parts.post({ type: `send`, message });
            }
        },
    };
};

const NO_WORKER = `This browser cannot decode the picture off its main thread (no OffscreenCanvas or VideoDecoder).`;

// The decode worker, started at the first offer, and the canvases handed to it, the picture's and the one over a track's
// `<video>`: an element's drawing can be handed to a worker once, so each canvas element is transferred the first time it
// comes and let go of when it goes.
const workerParts = (start: () => MediaWorker | undefined, listen: (message: FromWorker) => void) => {
    let worker: MediaWorker | undefined;
    const canvases = new Map<`canvas` | `overlay`, HTMLCanvasElement>();
    const transferred = new WeakSet<HTMLCanvasElement>();
    // Messages for a worker that could not start go nowhere, and it says it failed, so the window's own socket's picture
    // takes over at once rather than once no hello came in GIVE_UP_MS.
    const fallback: MediaWorker = {
        post: () => undefined,
        listen: (handler) => queueMicrotask(() => handler({ type: `failed`, message: NO_WORKER })),
        terminate: () => undefined,
    };
    const handOver = (at: MediaWorker): void => {
        for (const [type, canvas] of canvases) {
            if (!transferred.has(canvas) && at !== fallback) {
                transferred.add(canvas);
                const offscreen = canvas.transferControlToOffscreen();
                at.post({ type, canvas: offscreen }, [offscreen]);
            }
        }
    };
    const get = (): MediaWorker => {
        if (worker === undefined) {
            worker = start() ?? fallback;
            worker.listen(listen);
            handOver(worker);
        }
        return worker;
    };
    const post = (message: Parameters<MediaWorker[`post`]>[0], transfer?: Transferable[]): void => worker?.post(message, transfer);
    const attach = (type: `canvas` | `overlay`, element: HTMLCanvasElement | null): void => {
        if (element === null) {
            canvases.delete(type);
            post({ type, canvas: undefined });
            return;
        }
        canvases.set(type, element);
        if (worker !== undefined) {
            handOver(worker);
        }
    };
    return {
        worker: get,
        post,
        attach,
        // What the view says that is the worker's alone to act on.
        view: {
            attachOverlay: (canvas: HTMLCanvasElement | null): void => attach(`overlay`, canvas),
            showPage: (key: string, switching: boolean): void => post({ type: `page`, key, switching }),
            fronted: (key: string): void => post({ type: `fronted`, key }),
            sampleEdge: edgeSampler(() => post({ type: `edge` })),
        },
        terminate: (): void => worker?.terminate(),
    };
};
