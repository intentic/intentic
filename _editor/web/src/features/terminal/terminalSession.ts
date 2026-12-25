import { errorMessage } from "@intentic/base/errors";
import { t } from "@intentic/ui/i18n";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { TERMINAL_PATH, type TerminalClientMessage, type TerminalServerMessage } from "@intentic/sandbox-contract/browser-wire";
import { afterResize, clipboardOf, parseLoopbackLink, useDevice } from "@intentic/ui";
import { boundCommand } from "../../workbench/commands/useCommands";
import { isApplePlatform } from "../../workbench/commands/keybindings";
import { toScreenPx } from "../../workbench/window/uiScale";
import { nativePastes, tellNative } from "../../app/environments/nativeApp";
import { acquireStreamSlot } from "../../lib/streamBudget";
import { webTransportDeclared } from "../../client/transport/declared";
import { transportFor } from "../../client/transport/webTransport";
import { liveSocket, type LiveSocket } from "../../client/session/liveSocket";
import { socketAddress } from "../../client/sandbox/streams/wsTicket";
import { type ChannelEvents, readsDeflate, socketChannel, type TerminalChannel } from "./channel/terminalChannel";
import { type TerminalAddress, type TerminalDoor, TerminalGone, type TerminalParams, type TerminalRoute } from "../../models/terminal/terminalDoor";
import { StreamSocket } from "../../client/transport/streamSocket";
import { editKeyBytes, optionIsMeta } from "./terminalEditKeys";
import { swallowAnsweredQueries } from "./terminalQueryReplies";
import { registerFilePathLinks } from "./links/terminalFileLinks";
import { registerUrlLinks } from "./links/terminalUrlLinks";
import { applyTerminalGrid, requestTerminalGrid, resetTerminalGrid, type TerminalSizing } from "./terminalSizing";
import { presenceChange, presenceReport, showsPane } from "./terminalPresence";
import { terminalPaint } from "./terminalTheme";
import { bindTerminalTouch } from "./touch/bindTouch";
import { TERMINAL_FONT_PX, terminalFontPx } from "./touch/terminalFont";
import { withArmedCtrl } from "./touch/useTouchKeys";
import { openLoopbackPreview } from "../../models/terminal/portPreview";
import { parseRunnerTab } from "../../models/terminal/runnerTabNames";
import "@xterm/xterm/css/xterm.css";

// One xterm bound to one tmux session over /system/terminal, always a WebSocket: spoken on a stream of the edge's
// WebTransport session where the edge declares one and it is ready, else the browser's own. Raw frames from tmux control-mode give xterm real scrollback and search locally; every attach replays the
// pane's history and screen. Each session owns a persistent host and a live socket (liveSocket.ts), which reconnects
// with backoff and pings to catch a half-open channel.

// Debounces viewport size requests during a panel drag.
const RESIZE_SETTLE_MS = 120;

export type TerminalSession = TerminalSizing & {
    // Single-member on purpose: the agent's browser view is a separate, simpler kind of cache entry.
    readonly kind: `terminal`;
    readonly name: string;
    // Workspace-relative directory the shell starts in; the daemon honors it only when it creates the session.
    readonly cwd?: string;
    readonly term: Terminal;
    // Search addon; the panel's Ctrl+F bar searches the buffer through this.
    readonly search: SearchAddon;
    // Persistent xterm mount; moves between containers as the surface shows or hides it.
    readonly host: HTMLElement;
    // GPU renderer, present only while the session is on screen (attachRenderer).
    webgl?: WebglAddon;
    // Ends a flick still coasting under a finger's scroll (touch/bindTouch.ts).
    readonly stopTouch: () => void;
    // Tears down the host's fit observers for its current window; rebuilt on every mount into a new one.
    unobserve?: () => void;
    // Document of the last mount; a change signals mountTerminalSession to rebuild window-scoped fit machinery.
    mountedDocument: Document;
    // Session-over handoff (exit frame or dispose), called once; rebound per tabs instance on cache hit.
    onExit: (name: string) => void;
    // What the person types, on its way to the pane, for the panel's Ctrl+C watch (panel/terminalStops.ts); rebound
    // with onExit.
    onTyped?: (name: string, data: string) => void;
    // The channel to the daemon, redialled on drops until dispose or the exit frame ends it.
    readonly live: LiveSocket<TerminalClientMessage>;
    // Pending resize-settle timer id (scheduleResizeFrame).
    resizeSettle?: number;
    // Set by dispose or the exit frame; nothing more is read off the channel.
    closing: boolean;
    // True while the connection is known down; gates the disconnect banner to once per outage.
    down: boolean;
    // Whether the daemon was last told this viewport is out of sight (terminalPresence.ts); unset until first told.
    away?: boolean;
    // The queries the current socket's tmux answers itself, which xterm must not answer again (terminalQueryReplies.ts);
    // none until the socket names them, and none on one that never does.
    answered: ReadonlySet<string>;
    // Where the socket dials; undefined is the sandbox's own terminal route.
    readonly door: TerminalDoor | undefined;
};

// Ctrl/Cmd+click (or any tap on a coarse pointer) opens a link, from the linkifier's trusted mouseup. A sandbox
// loopback URL opens as a port preview instead of a dead tab (a runner tab's, the runner's port); anything else opens
// with no opener. A door that opens links itself is handed every one.
const openLink = (runner: string | undefined, door: TerminalDoor | undefined) => (event: MouseEvent, uri: string): void => {
    if (!event.ctrlKey && !event.metaKey && !useDevice().coarse.value) {
        return;
    }
    if (door?.openLink !== undefined) {
        door.openLink(uri);
        return;
    }
    const loopback = parseLoopbackLink(uri);
    if (loopback !== undefined) {
        openLoopbackPreview(loopback, runner);
        return;
    }
    window.open(uri, `_blank`, `noopener`);
};

const send = (s: TerminalSession, message: TerminalClientMessage): void => {
    s.live.send(message);
};

// The part of the WebGL addon its own dispose leaves running (0.19.0): the blinking cursor's clock, which the renderer
// holds without registering it. A focused terminal's went on ticking every 600 ms for good, once per time it was shown,
// each holding its dead renderer. Read through a cast, since the addon keeps it private; absent, nothing is stopped.
interface BlinkingRenderer {
    readonly _renderer?: { readonly _cursorBlinkStateManager?: { readonly clear: () => void } };
}
// oxlint-disable-next-line no-underscore-dangle -- the addon's own names
const stopBlinking = (webgl: WebglAddon): void => (webgl as unknown as BlinkingRenderer)._renderer?._cursorBlinkStateManager?.clear();

// Releases the GPU context; xterm's DOM renderer takes back over, so a detached session keeps painting. The addon only
// drops its canvas, whose context then lives on until a garbage collection the GPU's memory does nothing to hurry: every
// tab switch left one more, up to the page's limit, where the browser takes one away by itself. So it is given up here.
const detachRenderer = (s: TerminalSession): void => {
    if (s.webgl === undefined) {
        return;
    }
    const drawn = [...(s.term.element?.querySelectorAll(`canvas`) ?? [])];
    stopBlinking(s.webgl);
    s.webgl.dispose();
    s.webgl = undefined;
    for (const canvas of drawn) {
        // Null for the addon's other canvases, which draw in 2D.
        canvas.getContext(`webgl2`)?.getExtension(`WEBGL_lose_context`)?.loseContext();
    }
};

// Swaps xterm's DOM renderer for WebGL so heavy output doesn't peg the main thread. Held only while on screen, since a
// page gets a small, fixed budget of WebGL2 contexts; falls back to DOM on context loss or a missing WebGL2.
const attachRenderer = (s: TerminalSession): void => {
    if (s.webgl !== undefined) {
        return;
    }
    try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => detachRenderer(s));
        s.term.loadAddon(webgl);
        s.webgl = webgl;
    } catch {
        // No WebGL2 available; xterm keeps its default DOM renderer.
    }
};

// What the daemon plans the attach from: the session, its grid and its directory; whether the viewport is out of sight,
// so a hidden tab's attach never shrinks the pane under the window being read (terminalPresence.ts); and, where this
// browser can read them, deflated pane bytes (channel/terminalChannel.ts). An older netd ignores both asks.
const terminalParams = (s: Omit<TerminalSession, "live">): TerminalParams => {
    const params: TerminalParams = { session: s.name, cols: String(s.requestedGrid.cols), rows: String(s.requestedGrid.rows) };
    if (s.cwd !== undefined) {
        params.cwd = s.cwd;
    }
    if (!showsPane(s.host)) {
        params.away = `1`;
    }
    if (readsDeflate()) {
        params.deflate = `1`;
    }
    return params;
};

// A WebSocket on a stream of the edge's WebTransport session where it is declared and ready, else the browser's own; or
// the socket the door opens itself.
const openChannel = (address: TerminalAddress, events: ChannelEvents): TerminalChannel => {
    if (`dial` in address) {
        return socketChannel(address.dial(), events);
    }
    const { base, path, query } = address;
    const transport = transportFor(base, webTransportDeclared());
    if (transport === undefined) {
        return socketChannel(new WebSocket(`${base.replace(/^http/, `ws`)}${path}?${query}`), events);
    }
    return socketChannel(new StreamSocket(transport.createBidirectionalStream(), { host: new URL(base).host, path, query }), events);
};

// The sandbox's own terminal route, with the one-shot ticket its upgrade presents.
const sandboxAddress = async (params: TerminalParams): Promise<TerminalRoute | undefined> => {
    const address = await socketAddress(params);
    return address === undefined ? undefined : { ...address, path: TERMINAL_PATH };
};

// The session's live channel: minted, leased against the shared `attach` stream budget (over budget it still connects,
// via a multiplexed transport), pinged, and redialled on the shared ladder. The daemon's replay repaints the pane on
// reconnect, so a reset never touches running processes. Runs regardless of whether the host is mounted. A one-shot
// ticket keeps the bearer off the query.
const sessionSocket = (s: Omit<TerminalSession, "live">): LiveSocket<TerminalClientMessage> => {
    // Disconnect banner once per outage; retries stay silent, and a reattach replays over it.
    const down = (line: string): void => {
        if (!s.down) {
            s.down = true;
            s.term.writeln(line);
        }
    };
    // Session over: never reconnects, since `-A` would recreate it and a missing session would fail-loop.
    const ended = (): void => {
        s.closing = true;
        live.end();
        s.onExit(s.name);
    };
    const live = liveSocket<TerminalAddress, TerminalClientMessage>({
        mint: () => (s.door ?? { address: sandboxAddress }).address(terminalParams(s)),
        lease: () => acquireStreamSlot(`attach`),
        open: (address, link) =>
            openChannel(address, {
                open: link.opened,
                // Any bytes from the server prove liveness, parseable or not.
                heard: link.heard,
                // Raw pane bytes; xterm decodes them, keeping a UTF-8 char split across frames whole.
                pane: (bytes) => {
                    if (link.current()) {
                        s.term.write(bytes);
                    }
                },
                message: (message: TerminalServerMessage) => {
                    if (!link.current() || s.closing) {
                        return;
                    }
                    if (message.type === `grid`) {
                        applyTerminalGrid(s, message);
                    }
                    if (message.type === `answers`) {
                        s.answered = new Set(message.queries);
                    }
                    if (message.type === `exit`) {
                        ended();
                        return;
                    }
                    s.door?.heard?.(message);
                },
                closed: link.closed,
            }),
        onMintFailed: (error) => {
            if (error instanceof TerminalGone) {
                ended();
                return;
            }
            // A session that couldn't be minted (sandbox restarting, network down) retries like a drop; nothing else would.
            console.warn(`terminal ${s.name}: authorizing the socket failed`, error);
            down(`\r\n\x1b[31m${t(`terminal.terminalSession.authFailed`, { reason: errorMessage(error) })}\x1b[0m`);
        },
        // Usually a transient startup state; retries on the normal backoff instead of parking the session forever.
        onUnreachable: () => down(`\x1b[31m${t(`terminal.terminalSession.unreachable`)}\x1b[0m`),
        onOpen: () => {
            resetTerminalGrid(s);
            s.down = false;
            // Whatever answers queries is this socket's to say, before its first pane byte.
            s.answered = new Set();
            s.door?.opened?.((message) => live.send(message));
            // Messages are dropped until open; report the viewport now so a mid-handshake resize or hide is not lost.
            live.send(presenceReport(s));
        },
        onDrop: (code, reason) => {
            if (!s.down) {
                s.down = true;
                const why = reason === `` ? String(code) : `${code}: ${reason}`;
                s.term.writeln(`\r\n\x1b[90m[${t(`terminal.terminalSession.disconnected`, { why })}]\x1b[0m`);
                s.term.writeln(`\x1b[90m[${t(`terminal.terminalSession.reconnecting`)}]\x1b[0m`);
            }
        },
    });
    return live;
};

// Private cell metrics the fit reads, since xterm exposes no public API for them, nor for taking them again.
type XtermCore = {
    _renderService: { dimensions: { css: { cell: { width: number; height: number } } } };
    _charSizeService?: { measure: () => void };
};
const coreOf = (term: Terminal): XtermCore => (term as unknown as { _core: XtermCore })._core;

// The width xterm's scrollbar stands in. Under a finger it is a thin mark over the text that nothing presses
// (TerminalPanel.vue), so it takes none: two more columns on a phone.
const scrollbarPx = (): number => (useDevice().coarse.value ? 0 : 14);

// Fits the grid to the host's box using its own realm's clientWidth/Height, not @xterm/addon-fit, whose cross-realm
// measurement can silently no-op in another document (an iframe's).
const fitSession = (s: TerminalSession): void => {
    const cell = coreOf(s.term)._renderService.dimensions.css.cell;
    if (cell.width === 0 || cell.height === 0) {
        return;
    }
    const cols = Math.max(2, Math.floor((s.host.clientWidth - scrollbarPx()) / cell.width));
    const rows = Math.max(1, Math.floor(s.host.clientHeight / cell.height));
    if (requestTerminalGrid(s, { cols, rows })) {
        scheduleResizeFrame(s);
    }
};

// The page's first terminal can open before its font is in, measured in a stand-in with lower rows. The font then drew
// them taller in a grid counted for the others, and the last of them, the prompt's, stood under whatever is below the
// pane until something resized it.
const refitWithFont = (s: TerminalSession): void => {
    const { fonts } = s.host.ownerDocument;
    const face = `${s.term.options.fontSize}px 'JetBrains Mono'`;
    if (fonts === undefined || fonts.check(face)) {
        return;
    }
    void fonts.load(face).then(
        () => {
            if (s.host.clientWidth !== 0 && !s.closing) {
                // oxlint-disable-next-line no-underscore-dangle -- xterm's own name
                coreOf(s.term)._charSizeService?.measure();
                fitSession(s);
            }
        },
        // Unreachable: the stand-in stays, and the grid is already its own.
        () => undefined,
    );
};

// Debounces viewport requests; authoritative grid changes never send a resize back.
const scheduleResizeFrame = (s: TerminalSession): void => {
    window.clearTimeout(s.resizeSettle);
    s.resizeSettle = window.setTimeout(() => {
        s.resizeSettle = undefined;
        send(s, presenceReport(s));
    }, RESIZE_SETTLE_MS);
};

// Tells the daemon at once when the viewport has come into or gone out of sight. Called for a park, a collapse to
// nothing, the window hiding or showing, and the desktop app's word on its window (useTerminal.ts).
export const tellTerminalPresence = (s: TerminalSession): void => {
    const change = presenceChange(s);
    if (change !== undefined) {
        send(s, change);
    }
};

// (Re)builds fit triggers against the host's current window: a ResizeObserver plus a window resize listener, since both
// stop tracking an element moved to another document. The listener also catches OS-level resizes the observer may miss.
// The window's visibility is watched too, since only a viewport in sight bounds the grid every viewer shares.
const observeHost = (s: TerminalSession): void => {
    s.unobserve?.();
    const view = s.host.ownerDocument.defaultView ?? window;
    let raf = 0;
    const schedule = (): void => {
        view.cancelAnimationFrame(raf);
        raf = view.requestAnimationFrame(() => {
            // Detached, or collapsed to nothing mid-drag: no fit, only away. A disposed session's host also measures zero.
            if (s.host.clientWidth !== 0 && s.host.clientHeight !== 0) {
                fitSession(s);
            }
            tellTerminalPresence(s);
        });
    };
    // Said at once: a hidden window runs no animation frames, so a scheduled fit would wait until it shows again.
    const seen = (): void => {
        tellTerminalPresence(s);
        schedule();
    };
    // A resize handle being dragged (the terminal's own top edge, the chat's beside it) holds the fit until the pointer
    // rests or lets go: each fit reflows the whole scrollback and asks the daemon for a new grid, once a frame of the drag.
    let waiting = (): void => {};
    const observer = new view.ResizeObserver(() => (waiting = afterResize(schedule)));
    observer.observe(s.host);
    view.addEventListener(`resize`, schedule);
    view.document.addEventListener(`visibilitychange`, seen);
    s.unobserve = () => {
        waiting();
        observer.disconnect();
        view.removeEventListener(`resize`, schedule);
        view.document.removeEventListener(`visibilitychange`, seen);
    };
};

// The terminal's size on screen; xterm paints its own glyphs, so CSS text-size changes don't scale it.
const fontPx = (): number => toScreenPx(terminalFontPx());

// Pre-measured cell size (JetBrains Mono, 12px) for the attach grid only; the first fit corrects any drift.
const EST_CELL_W = 7.2;
const EST_CELL_H = 16;
const estCell = (): { width: number; height: number } => {
    const factor = fontPx() / TERMINAL_FONT_PX;
    return { width: EST_CELL_W * factor, height: EST_CELL_H * factor };
};

// Re-types a live session after the app's text size changes or two fingers pinch its own, then refits and resends the grid so the shell doesn't keep
// drawing for a stale column count.
export const retypeTerminalSession = (s: TerminalSession): void => {
    const size = fontPx();
    if (s.term.options.fontSize === size) {
        return;
    }
    s.term.options.fontSize = size;
    // Off screen its box measures nothing; the mount that shows it again fits it.
    if (s.host.clientWidth === 0) {
        return;
    }
    fitSession(s);
    scheduleResizeFrame(s);
};

// Repaints a live session after a scheme or skin change, and hands it the Option-as-Meta switch. xterm holds both as
// values, not as CSS, so a session opened under one scheme keeps that scheme's ink until it is handed a new theme.
export const retintTerminalSession = (s: TerminalSession): void => {
    const paint = terminalPaint();
    s.term.options.theme = paint.theme;
    s.term.options.minimumContrastRatio = paint.minimumContrastRatio;
    s.term.options.macOptionIsMeta = optionIsMeta.value;
};

// Both clipboard verbs route through the terminal's own window: elsewhere this realm's document may be unfocused and
// Chrome refuses the call. A denied read leaves the terminal untouched; Ctrl+V (a real paste event) still works.
export const copySelection = (s: TerminalSession): void => {
    const selection = s.term.getSelection();
    if (selection === ``) {
        return;
    }
    void clipboardOf(s.term.element)
        .writeText(selection)
        .catch(() => {});
};

/** Pastes the clipboard, or answers false where the browser would not hand it over. In the Android app the app does it,
 *  into the field with the focus, since its WebView never lets a page read the clipboard. */
export const pasteIntoTerminal = async (s: TerminalSession): Promise<boolean> => {
    if (nativePastes()) {
        s.term.focus();
        return tellNative({ kind: `paste` });
    }
    try {
        s.term.paste(await clipboardOf(s.term.element).readText());
        // Context menu's click took focus; hand it back so the cursor lands after the pasted text.
        s.term.focus();
        return true;
    } catch {
        return false;
    }
};

// A bound shell command takes a chord before the pane; returning false stops xterm, not propagation. What's left is
// xterm's to encode, except the line edits it has no useful encoding for (terminalEditKeys).
const bindShellKeys = (term: Terminal): void => {
    const isMac = isApplePlatform();
    term.attachCustomKeyEventHandler((event) => {
        if (event.type !== `keydown`) {
            return true;
        }
        if (boundCommand(event, isMac) !== undefined) {
            return false;
        }
        const typed = editKeyBytes(event, isMac);
        if (typed === undefined) {
            return true;
        }
        // Returning false leaves the event live, so Ctrl+Backspace would also edit xterm's own helper textarea.
        event.preventDefault();
        // wasUserInput, so the pane scrolls to the prompt and drops its selection as it would for any keystroke; a
        // read-only pane drops it, since disableStdin gates the data event.
        term.input(typed, true);
        return false;
    });
};

// Builds one session's xterm, host, and channel; the host stays out of the DOM until mountTerminalSession. `readOnly`
// makes it a log view with no stdin; `spawnWithin` sizes the attach grid; `door` dials somewhere other than the
// sandbox's own tmux.
export const createTerminalSession = (
    name: string,
    onExit: (name: string) => void,
    readOnly = false,
    spawnWithin?: HTMLElement,
    cwd?: string,
    door?: TerminalDoor,
): TerminalSession => {
    const host = document.createElement(`div`);
    host.className = `h-full w-full`;
    const term = new Terminal({
        // Needed for the search addon's match decorations, which xterm gates behind this flag.
        allowProposedApi: true,
        cursorBlink: !readOnly,
        disableStdin: readOnly,
        fontFamily: `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace`,
        fontSize: fontPx(),
        // OSC 8 hyperlink support; without it xterm falls back to a blocking confirm() dialog.
        linkHandler: { activate: openLink(parseRunnerTab(name)?.runner, door) },
        // Scrollback depth; deeper than the daemon's replay so long output stays reachable without reattaching.
        scrollback: 30_000,
        // Right-click on a bare word selects it first, so the context menu's Copy has something to copy.
        rightClickSelectsWord: true,
        // A Mac's Option: the shell's Meta when the person chose it (terminalEditKeys.ts), and Option-click selects
        // through a program that has the mouse (tmux, vim), as Terminal.app and iTerm let it.
        macOptionIsMeta: optionIsMeta.value,
        macOptionClickForcesSelection: true,
        // Palette and contrast floor, snapshotted at creation; retintTerminalSession re-reads them on a scheme or
        // skin change.
        ...terminalPaint(),
    });
    bindShellKeys(term);
    const search = new SearchAddon();
    term.loadAddon(search);
    // Makes plain-text URLs Ctrl/Cmd-clickable, including ones a program hard-wrapped across rows.
    registerUrlLinks(term, openLink(parseRunnerTab(name)?.runner, door));
    // Makes file references Ctrl/Cmd-clickable, opening the editor at that line; registered after the URL provider.
    registerFilePathLinks(term);
    // OSC 52 forwards a clipboard copy to the browser via the terminal's window; reads go unanswered.
    term.parser.registerOscHandler(52, (data) => {
        const payload = data.slice(data.indexOf(`;`) + 1);
        if (payload === `?`) {
            return true;
        }
        try {
            void clipboardOf(term.element)
                .writeText(new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))))
                .catch(() => {});
        } catch {
            // Not valid base64; drop it rather than kill the parser.
        }
        return true;
    });
    if (spawnWithin !== undefined && spawnWithin.clientWidth > 0 && spawnWithin.clientHeight > 0) {
        const cell = estCell();
        term.resize(
            Math.max(2, Math.floor((spawnWithin.clientWidth - scrollbarPx()) / cell.width)),
            Math.max(1, Math.floor(spawnWithin.clientHeight / cell.height)),
        );
    }
    const state: Omit<TerminalSession, "live"> = {
        kind: `terminal`,
        name,
        ...(cwd === undefined ? {} : { cwd }),
        term,
        requestedGrid: { cols: term.cols, rows: term.rows },
        search,
        host,
        mountedDocument: document,
        onExit,
        closing: false,
        down: false,
        answered: new Set(),
        door,
        stopTouch: bindTerminalTouch(term, host),
    };
    // The same object, so the socket's handlers and every holder of the session see one state.
    const s: TerminalSession = Object.assign(state, { live: sessionSocket(state) });
    observeHost(s);
    // tmux answers some queries itself and forwards them too; xterm leaves those to it.
    swallowAnsweredQueries(term, () => s.answered);
    // Wires input/resize to the pane once; send() always targets the current channel, so this survives reconnects.
    if (!readOnly) {
        term.onData((typed) => {
            const data = withArmedCtrl(typed);
            s.onTyped?.(s.name, data);
            send(s, { type: `input`, data });
        });
    }
    // Copies on mouseup after a selection gesture; onSelectionChange also fires when output re-lays one.
    host.addEventListener(
        `mousedown`,
        (event) => {
            if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest(`.xterm-screen`) === null) {
                return;
            }
            host.ownerDocument.addEventListener(
                `mouseup`,
                () => {
                    if (term.hasSelection()) {
                        copySelection(s);
                    }
                },
                { once: true },
            );
        },
        true,
    );
    // Connects immediately even unmounted; xterm buffers pre-open() writes so nothing is lost before mount.
    s.live.connect();
    return s;
};

// Mounts a session into a container; the first mount open()s xterm against it, later mounts just move the host. `focus:
// false` mounts without stealing the keyboard.
export const mountTerminalSession = (s: TerminalSession, container: HTMLElement, focus = true): void => {
    const moved = s.mountedDocument !== container.ownerDocument;
    s.mountedDocument = container.ownerDocument;
    container.append(s.host);
    // Idempotent: first call builds xterm, later calls just re-point its window binding; else a no-op.
    s.term.open(s.host);
    // A phone's keyboard suggests and completes words as they are typed, rewriting a command already sent letter by letter.
    s.term.textarea?.setAttribute(`autocomplete`, `off`);
    attachRenderer(s);
    fitSession(s);
    refitWithFont(s);
    if (moved) {
        observeHost(s);
        // A move can leave the grid laid out mid-transition; snap to bottom and refit once layout settles.
        s.term.scrollToBottom();
        s.host.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (s.host.clientWidth !== 0 && s.host.clientHeight !== 0) {
                fitSession(s);
                send(s, presenceReport(s));
            }
        });
    }
    // A remounted viewport reports its capacity even if its measured size has not changed.
    send(s, presenceReport(s));
    if (focus) {
        s.term.focus();
    }
};

// Unmounts a host without losing it to a dying document, which would blank the pane. Adopts it into this document
// instead; mountedDocument stays stale so the next mount rebuilds its observer.
export const parkTerminalSession = (s: TerminalSession): void => {
    // GPU context returns to the browser once the session leaves the screen; the next mount builds a fresh one.
    detachRenderer(s);
    s.host.remove();
    // Out of sight now: a parked tab must not hold the pane at its size for whoever is still looking at it.
    tellTerminalPresence(s);
    if (s.host.ownerDocument === document) {
        return;
    }
    s.unobserve?.();
    s.unobserve = undefined;
    document.adoptNode(s.host);
    if (s.term.element) {
        s.term.open(s.host);
    }
};

// Fully disposes one session's client state; does not kill the tmux session server-side.
export const disposeTerminalSession = (s: TerminalSession): void => {
    s.closing = true;
    s.stopTouch();
    s.live.dispose();
    s.door?.dispose?.();
    window.clearTimeout(s.resizeSettle);
    s.unobserve?.();
    detachRenderer(s);
    s.term.dispose();
    s.host.remove();
};
