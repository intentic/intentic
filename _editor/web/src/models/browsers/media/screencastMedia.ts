import { type ReportFields, reportClient } from "../../../app/clientDiagnostics";
import { webTransportDeclared } from "../../../client/transport/declared";
import { useEndpoint } from "../../../client/endpoint/useEndpoint";
import { type MediaHello, MediaOfferSchema } from "./mediaMessages";
import { mediaPicture, type MediaPicture, type MediaPictureOptions } from "./mediaPicture";

// THE MEDIA PATH AS A SCREENCAST SEES IT (useScreencast.ts). A window's own socket, opened with `media=1`, answers with
// `media`: where castd serves the window's picture, and a token for it. The one thing to guard is a media socket that
// never comes up (a netd that cannot route it, a castd that refuses this browser): with no `hello` within GIVE_UP_MS of
// the offer, or a stream this browser's decoder cannot read, the window's socket is dialled again without `media=1`, and
// the daemon answers that with why there is no picture. The reason is reported to the sandbox's browser diagnostics with
// the stream castd described, since the pane's words do not carry it.
//
// compat(daemon<1.468.0): one from before castd, or a window castd did not serve, ignores the query and sends `ready` and
// pictures of its own (videoSink.ts), and so does one dialled again without it, until the view moves to another window.

export const GIVE_UP_MS = 15_000;

export interface ScreencastMediaOptions {
    // Asks the window's own socket for a fresh token (`{type: "media"}`).
    readonly askFresh: () => void;
    // Dials the window's own socket again: it will now be asked without `media=1`.
    readonly redial: () => void;
    readonly onHello: (hello: MediaHello) => void;
    readonly onPicture: () => void;
    readonly onDrop: () => void;
    readonly leaveSize?: (() => boolean) | undefined;
    // Seams for a test.
    readonly picture?: (options: MediaPictureOptions) => MediaPicture;
    readonly later?: (run: () => void, ms: number) => () => void;
    readonly report?: typeof reportClient;
}

export interface ScreencastMedia {
    readonly picture: MediaPicture;
    // The window socket's address, with `media=1` unless this window fell back.
    readonly address: (url: string | undefined) => string | undefined;
    // A message on the window's socket: true when it was the media path's (`media`).
    readonly take: (message: { readonly type: string }) => boolean;
    // The window's socket sent `ready`: its own pictures are back, and the media socket goes.
    readonly ready: () => void;
    // Another window, or none: the media path is tried afresh.
    readonly reset: () => void;
    readonly dispose: () => void;
}

const withMedia = (url: string): string => `${url}${url.includes(`?`) ? `&` : `?`}media=1`;

// The sandbox's base as the window's socket was dialled on it, everything before its last `/system/` route: the media
// socket opens on the same sandbox, by the same way in, as the socket that named it. A runner's window is dialled under
// `/system/runner-view/<runner>/system/browser-view`, so its media goes `…/system/runner-view/<runner>/system/browser-media`.
const baseOf = (url: string): string | undefined => {
    const at = url.lastIndexOf(`/system/`);
    return at < 0 ? undefined : url.slice(0, at);
};

const timeout = (run: () => void, ms: number): (() => void) => {
    const timer = window.setTimeout(run, ms);
    return () => window.clearTimeout(timer);
};

export const screencastMedia = (options: ScreencastMediaOptions): ScreencastMedia => {
    const later = options.later ?? timeout;
    const report = options.report ?? reportClient;
    let fellBack = false;
    // A window socket can outlive its view (a save it waits on): the fresh tokens it is sent then are nobody's.
    let disposed = false;
    let base: string | undefined;
    let giveUp: (() => void) | undefined;
    const settle = (): void => {
        giveUp?.();
        giveUp = undefined;
    };
    const fallBack = (reason: string): void => {
        const hello = picture.hello.value;
        const stream: ReportFields = hello === undefined ? {} : { codec: hello.codec, width: hello.width, height: hello.height, scale: hello.scale };
        report(`browsers.media-fallback`, reason, {
            level: `warn`,
            fields: { ...stream, carrier: picture.carrier.value, pictured: picture.pictured.value },
        });
        settle();
        fellBack = true;
        picture.stop();
        options.redial();
    };
    const picture = (options.picture ?? mediaPicture)({
        base: () => base,
        askFresh: options.askFresh,
        onHello: (hello) => {
            settle();
            options.onHello(hello);
        },
        onPicture: options.onPicture,
        onDrop: options.onDrop,
        leaveSize: () => options.leaveSize?.() === true,
        // The media socket rides the edge's WebTransport where terminals would, and a peer straight to castd is tried
        // wherever the socket is not already on the loopback shortcut, which is as short as a way gets.
        webTransport: webTransportDeclared,
        peerWanted: () => !useEndpoint().usingLocal.value,
        onFailed: fallBack,
    });
    return {
        picture,
        address: (url) => {
            base = url === undefined ? base : baseOf(url);
            return url === undefined || fellBack ? url : withMedia(url);
        },
        take: (message) => {
            if (message.type !== `media`) {
                return false;
            }
            const offer = MediaOfferSchema.safeParse(message);
            if (offer.success && !fellBack && !disposed) {
                if (picture.hello.value === undefined && giveUp === undefined) {
                    giveUp = later(() => fallBack(`no hello from castd within ${GIVE_UP_MS / 1000} s`), GIVE_UP_MS);
                }
                picture.offer(offer.data);
            }
            return true;
        },
        ready: () => {
            settle();
            picture.stop();
        },
        reset: () => {
            settle();
            fellBack = false;
            picture.stop();
        },
        dispose: () => {
            disposed = true;
            settle();
            picture.dispose();
        },
    };
};
