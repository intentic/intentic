// The view forwards input only while the user has taken control. What each key, wheel turn and finger means is its own
// module's suite (keyIntent, inputWire, wheelSteps, touchGestures); here is what reaches the wire, and when.
import "@intentic/testing/dom";
import { waitFor, stubGlobal } from "@intentic/testing/bun";
import type { BrowserMediaClientMessage } from "@intentic/sandbox-contract/browser-wire";
import { effectScope, ref } from "vue";
import type { FromWorker, ToWorker } from "../../models/browsers/media/worker/workerWire";

// The ticket mint is an HTTP round trip; only the socket's URL matters to this suite.
const socketUrl = jest.fn(async (): Promise<string | undefined> => `wss://sandbox.test/system/browser-view`);
jest.doMock(`../../client/sandbox/streams/wsTicket`, () => ({ socketUrl }));

const { useBrowserView } = await import(`./useBrowserView`);
const { signalConnection } = await import(`../../client/sandbox/useSandbox`);
const { classifyFailure } = await import(`../../client/sandbox/connection`);

// Records what the view puts on the wire and can answer back; open from the start, since this suite is about the
// handlers, not the connect dance.
class FakeSocket {
    static readonly OPEN = 1;
    readonly readyState = FakeSocket.OPEN;
    readonly sent: string[] = [];
    binaryType = `blob`;
    private readonly listeners = new Map<string, (event: { data: string | ArrayBuffer }) => void>();
    send(data: string): void {
        this.sent.push(data);
    }
    close(): void {}
    addEventListener(type: string, handler: (event: { data: string | ArrayBuffer }) => void): void {
        this.listeners.set(type, handler);
    }
    // A message from the daemon, delivered the way the real socket delivers one.
    deliver(message: object): void {
        this.listeners.get(`message`)?.({ data: JSON.stringify(message) });
    }
    // A picture from the daemon, binary: one format byte then the image (the daemon's encodeFrame).
    deliverFrame(bytes: readonly number[]): void {
        this.listeners.get(`message`)?.({ data: new Uint8Array(bytes).buffer });
    }
}

// Sized so the remote viewport maps 1:1 onto it, so a click's coordinates are exactly what's asserted, not
// letterbox arithmetic (viewportCoords has its own suite).
const stage = (): HTMLElement => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }) }) as unknown as HTMLElement;

// A pointer event as the host reports it: only the fields the view reads, defaulted to nothing held/no
// modifier/no repeat, so each test states just its own part.
const mouse = (over: Partial<MouseEvent> = {}): MouseEvent =>
    ({
        clientX: 100,
        clientY: 200,
        button: 0,
        buttons: 0,
        detail: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault: jest.fn(),
        ...over,
    }) as unknown as MouseEvent;

// A keydown as the host reports it: only the fields the view reads.
const press = (key: string, held: { ctrl?: boolean; shift?: boolean } = {}): KeyboardEvent =>
    ({
        key,
        code: ``,
        ctrlKey: held.ctrl === true,
        metaKey: false,
        shiftKey: held.shift === true,
        altKey: false,
        isComposing: false,
        keyCode: 0,
        getModifierState: () => false,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
    }) as unknown as KeyboardEvent;

// Images that decode at once, 640 by 400, and the types they were given: jsdom decodes none.
const decodingImages = (): string[] => {
    const types: string[] = [];
    stubGlobal(`URL`, {
        createObjectURL: (blob: Blob) => {
            types.push(blob.type);
            return `blob:frame-${types.length}`;
        },
        revokeObjectURL: () => {},
    });
    stubGlobal(
        `Image`,
        class {
            src = ``;
            naturalWidth = 640;
            naturalHeight = 400;
            decode = (): Promise<void> => Promise.resolve();
        },
    );
    return types;
};

// Every socket the view opens, open from the start; `urls` is where each was dialled.
const sockets: FakeSocket[] = [];
const urls: string[] = [];
beforeEach(() => {
    sockets.length = 0;
    urls.length = 0;
    stubGlobal(
        `WebSocket`,
        class extends FakeSocket {
            constructor(url: string) {
                super();
                urls.push(url);
                sockets.push(this);
            }
        },
    );
});

const connected = async (options: Parameters<typeof useBrowserView>[1] = {}) => {
    const view = effectScope().run(() => useBrowserView(ref(`browser-abc12345`), options))!;
    // connect() awaits the ticket before it constructs anything.
    await waitFor(() => expect(sockets).toHaveLength(1));
    // Geometry comes off the wire, so a test needing readable coordinates must say what the picture is, as the daemon
    // does. `stage()` matches this size, so the letterbox arithmetic is the identity and a click lands where aimed.
    sockets[0]!.deliver({ type: `ready`, kind: `frames`, width: 1280, height: 800 });
    const socket = sockets[0]!;
    return { view, wire: () => socket.sent.map((message) => JSON.parse(message) as unknown), socket: () => socket };
};

// The ladder climbs to half a minute; a view still waiting out a rung when the sandbox's event stream answers again
// must not stay dark for the rest of it.
test("a view waiting to retry dials again the moment the sandbox is reachable, not when its rung runs out", async () => {
    socketUrl.mockRejectedValueOnce(new Error(`The sandbox is restarting.`));
    const warn = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    signalConnection({ kind: `failed`, failure: classifyFailure({ message: `tunnel down` }), at: Date.now() });
    const view = effectScope().run(() => useBrowserView(ref(`browser-abc12345`)))!;
    await waitFor(() => expect(view.status.value).toBe(`Couldn't authorize the browser view (The sandbox is restarting.); retrying.`));

    signalConnection({ kind: `frame`, at: Date.now() });

    // The ladder's floor is a second, so a socket inside half of one came from the sandbox coming back.
    await waitFor(() => expect(sockets).toHaveLength(1), { timeout: 500 });
    warn.mockRestore();
});

// A runner's window (another machine a conversation runs on) is dialled through `runners.openView`, never this
// sandbox's own browser-view route; this sandbox's own windows still dial theirs.
test("a runner's window dials the view runners.openView answers, asked afresh, and this sandbox's own window its own route", async () => {
    socketUrl.mockClear();
    const asked: unknown[] = [];
    const runnerView = (name: string) =>
        name === `rog~browser-1` ? { conversationId: `conv-1`, kind: `browser-view` as const, session: `browser-1` } : undefined;
    const runnerUrl = async (input: unknown) => {
        asked.push(input);
        return `wss://sandbox.test/system/runner-view/rog/system/browser-view?ticket=t1&session=browser-1`;
    };
    effectScope().run(() => useBrowserView(ref(`rog~browser-1`), { runnerView, runnerUrl }));
    await waitFor(() => expect(urls).toHaveLength(1));
    expect(urls[0]).toBe(`wss://sandbox.test/system/runner-view/rog/system/browser-view?ticket=t1&session=browser-1&media=1`);
    expect(asked).toEqual([{ conversationId: `conv-1`, kind: `browser-view`, session: `browser-1` }]);
    expect(socketUrl).not.toHaveBeenCalled();
    effectScope().run(() => useBrowserView(ref(`browser-abc12345`), { runnerView, runnerUrl }));
    await waitFor(() => expect(urls).toHaveLength(2));
    expect(socketUrl).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(1);
});

test("a browser the user is only watching hears no key, paste, pointer, wheel or tap, and the host keeps them", async () => {
    let told = 0;
    const { view, wire } = await connected({ onWatchTap: () => (told += 1) });
    const chord = press(`a`, { ctrl: true });
    view.onKeyDown(chord);
    // SAFETY: the view reads a paste's clipboard and refuses its default, nothing else.
    view.onPaste({ clipboardData: { getData: () => `not mine to type` }, preventDefault: () => {} } as unknown as ClipboardEvent);
    view.onMouseDown(mouse({ buttons: 1, detail: 1 }), stage());
    view.onMouseMove(mouse({ buttons: 1 }), stage());
    view.onMouseUp(mouse(), stage());
    const wheel = new WheelEvent(`wheel`, { clientX: 300, clientY: 400, deltaY: 100, cancelable: true });
    view.onWheel(wheel, stage());
    const touch = (type: string) => new PointerEvent(type, { pointerId: 7, pointerType: `touch`, clientX: 640, clientY: 400, cancelable: true });
    jest.useFakeTimers();
    view.onTouch(`down`, touch(`pointerdown`), stage(), stage());
    view.onTouch(`up`, touch(`pointerup`), stage(), stage());
    // Past the wait for a second tap, which is when a single one is told.
    jest.advanceTimersByTime(1000);
    jest.useRealTimers();
    expect(told).toBe(1);
    expect(wire()).toEqual([]);
    expect(chord.preventDefault).not.toHaveBeenCalled();
    expect(wheel.defaultPrevented).toBe(false);
});

// The remote clipboard lives in the sandbox, so copy has to cross to the user's own. Order matters: the selection
// is read back before the chord is let through, since the same path also carries Ctrl+X, which would delete the
// text first.
test("copying puts the remote page's selection on the user's own clipboard, then lets the chord through", async () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, `clipboard`, { value: { writeText }, configurable: true });
    const { view, wire, socket } = await connected();
    view.driving.value = true;

    view.onKeyDown(press(`x`, { ctrl: true }));
    expect(wire()).toContainEqual({ type: `selection` });
    // Nothing cut yet: the page still holds the text this is about to read.
    expect(wire()).not.toContainEqual({ type: `key`, key: `x`, ctrl: true });

    socket().deliver({ type: `selection`, text: `one-time 314159` });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`one-time 314159`));
    await waitFor(() => expect(wire()).toContainEqual({ type: `key`, key: `x`, ctrl: true }));
});

// Chromium decides a drag from the buttons currently held, not the last press; a move reporting none is a move
// with the mouse up, so press-move-release selected and dragged nothing.
test("a move made with the button down says so, which is what makes it a drag", async () => {
    const { view, wire } = await connected();
    view.driving.value = true;
    const surface = stage();

    view.onMouseDown(mouse({ buttons: 1, detail: 1 }), surface);
    view.onMouseMove(mouse({ clientX: 900, buttons: 1 }), surface);

    expect(wire()).toContainEqual({ type: `mouse`, action: `move`, x: 900, y: 200, buttons: 1 });
});

// An older daemon's windows, and the demo's: a picture is binary, one format byte then the image, and is a picture once it
// has decoded and been drawn.
test("a whole image is the picture, read by its tag byte and drawn on the pane's canvas", async () => {
    const images = decodingImages();
    const { view, socket } = await connected();
    const drawn: unknown[] = [];
    const canvas = document.createElement(`canvas`);
    // SAFETY: the sink draws and clears; nothing else of a 2d context is read here.
    canvas.getContext = (() => ({ drawImage: (...given: unknown[]) => drawn.push(given.slice(1)), clearRect: () => undefined })) as never;
    view.attachCanvases(canvas, null);
    expect(view.kind.value).toBe(`frames`);

    socket().deliverFrame([1, 0x52, 0x49]);
    await waitFor(() => expect(drawn).toEqual([[0, 0, 640, 400]]));
    expect(view.status.value).toBeUndefined();

    // A drawn page is painted at twice its size, since it has no pixels of its own.
    socket().deliverFrame([2, 0x3c, 0x73]);
    await waitFor(() => expect(drawn).toHaveLength(2));
    expect(drawn[1]).toEqual([0, 0, 1280, 800]);
    expect(images).toEqual([`image/webp`, `image/svg+xml`]);
});

// Chromium's find bar is browser chrome, so its keystrokes have to land on the display rather than the page; the
// view marks them raw from the chord that opened the bar until the Escape that closes it, or a click.
test("keystrokes go raw to the display while the find bar is open", async () => {
    const { view, wire } = await connected();
    view.driving.value = true;

    view.find();
    view.onKeyDown(press(`a`));
    view.onKeyDown(press(`Enter`));
    view.onKeyDown(press(`Escape`));
    view.onKeyDown(press(`b`));

    expect(wire()).toEqual([
        { type: `key`, key: `f`, ctrl: true, raw: true },
        { type: `text`, text: `a`, raw: true },
        { type: `key`, key: `Enter`, raw: true },
        { type: `key`, key: `Escape`, raw: true },
        { type: `text`, text: `b` },
    ]);
});

// The box the picture gets is what the daemon sizes the page to; asked once it holds still, and not again for the
// same box, since every ask restarts the encoder.
test("the picture box's size is asked of the daemon once it settles, and only when it changes", async () => {
    const { view, wire, socket } = await connected();
    socket().deliver({ type: `ready`, kind: `video`, width: 1280, height: 880, scale: 1, codec: `avc1.42C028` });

    view.requestSize(900.4, 600.2);
    view.requestSize(900.4, 600.2);
    await waitFor(() => expect(wire()).toContainEqual({ type: `resize`, width: 900, height: 600 }));
    expect(wire().filter((message) => (message as { type?: string }).type === `resize`)).toHaveLength(1);

    // A fresh `ready` for a stream the daemon restarted is not a new box; nothing is asked again.
    socket().deliver({ type: `ready`, kind: `video`, width: 900, height: 600, scale: 1, codec: `avc1.42C028` });
    expect(wire().filter((message) => (message as { type?: string }).type === `resize`)).toHaveLength(1);
});

test("a page framed as a phone is sized by the phone, and back to itself is sized by the box again", async () => {
    const { view, wire, socket } = await connected();
    socket().deliver({ type: `ready`, kind: `video`, width: 1280, height: 800, scale: 1, codec: `avc1.42C028` });
    const resizes = (): unknown[] => wire().filter((message) => (message as { type?: string }).type === `resize`);
    const phone = { width: 393, height: 852, mobile: true, userAgent: `iPhone` };

    view.emulate(phone);
    view.emulate({ ...phone });
    expect(wire().filter((message) => (message as { type?: string }).type === `emulate`)).toEqual([{ type: `emulate`, device: phone }]);

    // The box moving under a phone asks nothing: the device decides the picture's size.
    jest.useFakeTimers();
    view.requestSize(900, 600);
    jest.advanceTimersByTime(1000);
    jest.useRealTimers();
    expect(resizes()).toHaveLength(0);

    view.emulate(undefined);
    expect(wire()).toContainEqual({ type: `emulate` });
    expect(resizes()).toEqual([{ type: `resize`, width: 900, height: 600 }]);
});

// An agent's window at a desktop's size, looked at from a phone: watching must not lay its page out 384 px wide under it.
test("a borrowed window keeps its size while watched, takes the stage's while driven, and gets its own back", async () => {
    const { view, wire, socket } = await connected({ borrowed: ref(true) });
    socket().deliver({ type: `ready`, kind: `video`, width: 1280, height: 880, scale: 1, codec: `avc1.42C028` });
    const resizes = (): unknown[] => wire().filter((message) => (message as { type?: string }).type === `resize`);

    // Past the wait a stage still changing is given.
    jest.useFakeTimers();
    view.requestSize(384, 640);
    jest.advanceTimersByTime(1000);
    jest.useRealTimers();
    expect(resizes()).toEqual([]);

    view.driving.value = true;
    expect(resizes()).toEqual([{ type: `resize`, width: 384, height: 640 }]);
    socket().deliver({ type: `ready`, kind: `video`, width: 384, height: 640, scale: 1, codec: `avc1.42C028` });

    view.driving.value = false;
    expect(resizes().at(-1)).toEqual({ type: `resize`, width: 1280, height: 880 });
    expect(resizes()).toHaveLength(2);

    // Stepped in again, the stage's is asked again.
    view.driving.value = true;
    expect(resizes().at(-1)).toEqual({ type: `resize`, width: 384, height: 640 });
});

// The window whole, as its socket sends it on every change: what the strip and the address bar draw from once it comes,
// since the browsers list it otherwise reads trails it by up to a second.
const windowState = (name: string, front: string, seq: number) => ({
    type: `state`,
    session: {
        name,
        seq,
        label: `x`,
        server: `web`,
        running: true,
        activityAt: 0,
        pages: [{ id: front, url: `https://example.com/`, active: true }],
    },
});

test("the window's own state is held as it arrives, and a copy of any other window is not taken for it", async () => {
    const { view, socket } = await connected();
    expect(view.session.value).toBeUndefined();
    socket().deliver(windowState(`browser-abc12345`, `p2`, 7));
    await waitFor(() => expect(view.session.value?.pages[0]?.id).toBe(`p2`));
    socket().deliver(windowState(`browser-other111`, `p9`, 8));
    socket().deliver({ type: `state`, session: { name: `browser-abc12345` } });
    socket().deliver(windowState(`browser-abc12345`, `p3`, 9));
    await waitFor(() => expect(view.session.value?.pages[0]?.id).toBe(`p3`));
    expect(view.session.value?.seq).toBe(9);
});

// Focus leaving mid-drag (a click on the address bar, another window) used to leave the remote button down, so the next
// move dragged.
test("the picture losing the keyboard lets go of a held button", async () => {
    const { view, wire } = await connected();
    view.driving.value = true;
    view.onMouseDown(mouse({ button: 0, buttons: 1, detail: 1 }), stage());
    view.releaseInput();
    expect(wire().at(-1)).toEqual({ type: `mouse`, action: `up`, x: 100, y: 200, button: 0, buttons: 0 });
});

// The real URL, before a test above stands in for its object URLs: the media path resolves its worker's script with it.
const RealUrl = URL;

// The decode worker the media path starts, as the page sees one: what it was told, and a way to answer.
class FakeWorker {
    static made: FakeWorker[] = [];
    readonly posted: ToWorker[] = [];
    private listener: ((event: { data: FromWorker }) => void) | undefined;
    constructor() {
        FakeWorker.made.push(this);
    }
    postMessage(message: ToWorker): void {
        this.posted.push(message);
    }
    addEventListener(_type: string, listener: (event: { data: FromWorker }) => void): void {
        this.listener = listener;
    }
    terminate(): void {}
    say(message: FromWorker): void {
        this.listener?.({ data: message });
    }
    sent(): BrowserMediaClientMessage[] {
        return this.posted.flatMap((message) => (message.type === `send` ? [message.message] : []));
    }
}

test("where castd serves the window, its picture and the person's input move to the media socket", async () => {
    FakeWorker.made = [];
    stubGlobal(`URL`, RealUrl);
    stubGlobal(`Worker`, FakeWorker);
    // What the page asks of the browser before it starts a decode worker: that one could draw and decode there.
    stubGlobal(`OffscreenCanvas`, function OffscreenCanvas() {});
    stubGlobal(`VideoDecoder`, function VideoDecoder() {});
    const { view, wire, socket } = await connected();
    socket().deliver({ type: `media`, path: `/system/browser-media/cast-1`, token: `t.m`, expiresAt: Date.now() + 60_000 });
    await waitFor(() => expect(FakeWorker.made[0]?.posted.some((message) => message.type === `dial`)).toBe(true));
    const worker = FakeWorker.made[0]!;
    const dial = worker.posted.find((message) => message.type === `dial`);
    expect(dial).toMatchObject({ url: `wss://sandbox.test/system/browser-media/cast-1?token=t.m&lossless=1&packed=1` });
    const id = dial?.type === `dial` ? dial.socket : 0;
    worker.say({ type: `open`, socket: id });
    worker.say({
        type: `text`,
        socket: id,
        data: JSON.stringify({ type: `hello`, width: 1280, height: 800, scale: 1, codec: `avc1.42c033`, readOnly: false }),
    });
    expect(view.kind.value).toBe(`media`);

    view.driving.value = true;
    const before = wire().length;
    view.onMouseDown(mouse({ buttons: 1 }), stage());
    view.find();
    expect(worker.sent().slice(-2)).toEqual([
        { type: `mouse`, action: `down`, x: 100, y: 200, button: 0, buttons: 1 },
        { type: `key`, key: `f`, ctrl: true },
    ]);
    // Every move goes too, however soon after the last: the window's own socket lets one through a display frame.
    view.onMouseMove(mouse({ clientX: 101 }), stage());
    view.onMouseMove(mouse({ clientX: 102 }), stage());
    expect(worker.sent().slice(-2)).toMatchObject([
        { type: `mouse`, action: `move`, x: 101 },
        { type: `mouse`, action: `move`, x: 102 },
    ]);
    // Nothing of it went on the window's own socket.
    expect(wire().slice(before)).toEqual([]);
});
