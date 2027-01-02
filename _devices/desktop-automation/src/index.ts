import { linuxApps } from "./linux/apps-linux.js";
import { windowsApps } from "./windows/apps-windows.js";
import { CuaClient, CUA_INSTALL } from "./cua/cua-client.js";
import { cuaDesktop, findCuaDriver } from "./cua/cua.js";
import { windowsElements } from "./windows/elements-windows.js";
import { linuxInput } from "./linux/input-linux.js";
import { quickLook } from "./linux/quick-look.js";
import { shellElements, type ShellSource } from "./linux/shell-elements.js";
import { x11Look, x11WatchChanges } from "./linux/x11.js";
import { windowsInput } from "./windows/input-windows.js";
import { windowsNotice } from "./windows/notice-windows.js";
import { withEnvironment } from "./run.js";
import { capture, capturePixels, displays, frame, isWayland, windowsLook } from "./screen.js";
import { type Desktop, DesktopError, type Notice, type NoticeEvents } from "./types.js";

export { windowsSession } from "./windows/apps-windows.js";
export { closeWindowsHost } from "./windows/windows-host.js";
export { PS_UTF8_OUTPUT, psText } from "./windows/powershell.js";
export { CuaClient, CuaToolError } from "./cua/cua-client.js";
export { cuaDesktop, cuaDriverCandidates, cuaKey, findCuaDriver, macGrantAdvice, parseCuaWindows } from "./cua/cua.js";
export { cuaRole, parseCuaElements } from "./cua/cua-elements.js";
export { CUA_DRIVER_MAC_APP, CUA_DRIVER_SIGNER, CUA_DRIVER_TAG, CUA_DRIVER_VERSION, cuaDriverAsset, type CuaDriverAsset, intenticCuaDriverPath } from "./cua/cua-pin.js";
export { parseChord, windowsChord, wtypeArgs, xdotoolChord, type Chord, type Modifier } from "./keys.js";
export { closeRemoteDesktops } from "./linux/portal.js";
export { closeScreenshotPortals } from "./linux/screenshot-portal.js";
export { closeHands } from "./linux/hands.js";
export { closeSway } from "./linux/sway.js";
export type { DrawnShell, ShellSource } from "./linux/shell-elements.js";
export { closeX11 } from "./linux/x11.js";
export { focusRefusal, looksLikeUrl, parseSessionJson, parseSwayTree, parseWindowsJson, parseWmctrl } from "./parse.js";
export { capture, capturePixels, displays, frame, hasGraphicalSession, isWayland, pngSize } from "./screen.js";
export { crop, decodePng, downscale, encodePng, type Pixels } from "./png.js";
export {
    defaultFrame,
    fitSize,
    type Frame,
    FrameLog,
    type ImageLimits,
    MODEL_IMAGE_LIMITS,
    pixelDigest,
    regionOf,
    shoot,
    toDesktop,
    toImage,
} from "./frames.js";
export { DESKTOP_SETTLE, type SettleDeps, type SettleOutcome, type SettleTiming, waitForScreenToSettle } from "./settle.js";
export { describeDisplays, describeShot, ElementRefs, elementNow, regionFor, reshoot, reshootPixels, reshootRegion } from "./view.js";
export { parseDisplaysJson, parseElementJson, parseElementTreeJson, parseXrandrMonitors, roleOf } from "./parse.js";
export {
    type ChangeWatch,
    DesktopError,
    type Desktop,
    type DisplayInfo,
    type ElementTree,
    type Rect,
    type UiElement,
    type ForegroundWindow,
    type MouseButton,
    type Notice,
    type NoticeEvents,
    type Point,
    type Press,
    type ScreenFrame,
    type ScrollDirection,
    type SessionState,
    type Size,
    type WindowInfo,
} from "./types.js";

// Windows pointer methods take the frame's origin: screenshot pixels and OS coordinates differ there. The frame is
// read once per call, not per action, to avoid a PowerShell round trip each time.

// Without cua-driver, macOS and others: capture would work but input would not, so this errors instead of behaving
// partially.
const unsupported = async (): Promise<never> => {
    throw new DesktopError(`Controlling the screen on ${process.platform} needs cua-driver, and none is installed here.`, CUA_INSTALL);
};

// Linux's own tools have no element reader: AT-SPI answers only over D-Bus, which nothing here speaks without a native
// module. Said as what to do instead, since the screenshot still works.
const noElements = async (): Promise<never> => {
    throw new DesktopError("Reading a window's controls here needs cua-driver, which is not installed. Use a screenshot and its coordinates.", CUA_INSTALL);
};

export interface DesktopOptions {
    // The environment the desktop's programs run in; `DISPLAY` in it picks the X display to drive. The process's
    // own when absent.
    readonly env?: NodeJS.ProcessEnv;
    // Linux under Wayland: the file the person's yes to the Remote Desktop portal is kept in (linux/portal.ts), so a
    // restarted process types and points again without asking. Only this process's memory when absent.
    readonly remoteDesktopTokenFile?: string;
    // Linux on a wlroots compositor (Intentic OS): the command that starts the program lending it a keyboard, a pointer
    // and a quick look (linux/hands.ts). Without one, or where it does not start, the desktop's own tools are used.
    readonly hands?: readonly string[];
    // Linux where one app draws the screen itself (Intentic OS): what reads that app's own windows (linux/shell-elements.ts).
    readonly shell?: ShellSource;
}

// One driver process per binary and display, for the process's life: `desktop()` is asked for per tool call.
const clients = new Map<string, CuaClient>();

const cuaClient = (env: NodeJS.ProcessEnv): CuaClient | undefined => {
    const binary = findCuaDriver(env);
    if (binary === undefined) {
        return undefined;
    }
    const key = `${binary}\u0000${env["DISPLAY"] ?? ""}`;
    let client = clients.get(key);
    if (client === undefined) {
        client = new CuaClient(binary, env);
        clients.set(key, client);
    }
    return client;
};

// INTENTIC_DESKTOP_DRIVER=cua drives the whole desktop through cua-driver where this package has its own backend
// too: its background delivery leaves the owner's mouse where they left it.
const wantsCua = (env: NodeJS.ProcessEnv): boolean => env["INTENTIC_DESKTOP_DRIVER"] === "cua";

// Linux's own backend, reading a window's controls through cua-driver where it is installed. Resolved lazily on the
// first accessibility call so screenshot, pointer, and window calls never synchronously scan PATH for cua-driver.
// A window id from the native list (an X window id) is matched to the driver's own (pid:window) by the X id they
// share, and no window named means the one the native list says has the keyboard: the driver's stacking order is not
// focus. The tree answers in the driver's id, which is what `element` and `elementAct` are then called with.
const linuxElements = (env: NodeJS.ProcessEnv): Pick<Desktop, "elements" | "element" | "elementAct"> => {
    let resolved: ReturnType<typeof cuaDesktop> | undefined;
    let checked = false;
    const driver = (): ReturnType<typeof cuaDesktop> | undefined => {
        if (!checked) {
            checked = true;
            const client = cuaClient(env);
            resolved = client === undefined ? undefined : cuaDesktop(client);
        }
        return resolved;
    };
    return {
        elements: async (window) => {
            const cua = driver();
            if (cua === undefined) {
                return await noElements();
            }
            // Finding the focused X window and listing cua-driver windows are independent; overlap them when window is omitted.
            const [wanted, cuaWindows] = await Promise.all([
                window !== undefined ? Promise.resolve(window) : linuxApps.windows().then((list) => list.find((candidate) => candidate.focused)?.id),
                cua.windows(),
            ]);
            if (wanted === undefined) {
                throw new DesktopError("No window has the keyboard; name one from the window list.");
            }
            const matched = cuaWindows.find((candidate) => Number(candidate.id.split(":")[1]) === Number(wanted) || candidate.id === wanted);
            if (matched === undefined) {
                throw new DesktopError(`cua-driver does not see window ${wanted}. List the windows again.`);
            }
            return await cua.elementsOf(matched);
        },
        element: async (window, id) => {
            const cua = driver();
            return cua === undefined ? await noElements() : await cua.element(window, id);
        },
        elementAct: async (window, id, action, value) => {
            const cua = driver();
            return cua === undefined ? await noElements() : await cua.elementAct(window, id, action, value);
        },
    };
};

// Every method of `desktop` run with `env` as its programs' environment. Spelled out method by method, so a method
// added to Desktop and forgotten here fails to compile rather than running against the process's own display.
const scopedTo = (env: NodeJS.ProcessEnv, desktop: Desktop): Desktop => {
    const within =
        <Args extends readonly unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
        async (...args: Args): Promise<Result> =>
            await withEnvironment(env, async () => await method(...args));
    let scoped: Desktop = {
        frame: within(desktop.frame),
        capture: within(desktop.capture),
        displays: within(desktop.displays),
        move: within(desktop.move),
        click: within(desktop.click),
        drag: within(desktop.drag),
        touch: within(desktop.touch),
        pinch: within(desktop.pinch),
        type: within(desktop.type),
        key: within(desktop.key),
        scroll: within(desktop.scroll),
        windows: within(desktop.windows),
        focusWindow: within(desktop.focusWindow),
        launch: within(desktop.launch),
        readClipboard: within(desktop.readClipboard),
        writeClipboard: within(desktop.writeClipboard),
        elements: within(desktop.elements),
        element: within(desktop.element),
        elementAct: within(desktop.elementAct),
    };
    if ("capturePixels" in desktop && desktop.capturePixels !== undefined) {
        scoped = { ...scoped, capturePixels: within(desktop.capturePixels) };
    }
    if ("look" in desktop && desktop.look !== undefined) {
        scoped = { ...scoped, look: within(desktop.look) };
    }
    if ("watchChanges" in desktop && desktop.watchChanges !== undefined) {
        const watchChanges = within(desktop.watchChanges);
        // The watch asks its desktop again while it waits, which is after this call has ended.
        scoped = {
            ...scoped,
            watchChanges: async (region) => {
                const watch = await watchChanges(region);
                return watch === undefined ? undefined : { ...watch, wait: within(watch.wait) };
            },
        };
    }
    return scoped;
};

export const desktop = (options: DesktopOptions = {}): Desktop => {
    const env = options.env ?? process.env;
    const chosen = platformDesktop(env, options);
    return options.env === undefined ? chosen : scopedTo(options.env, chosen);
};

const platformDesktop = (env: NodeJS.ProcessEnv, options: DesktopOptions): Desktop => {
    const driver = wantsCua(env) || (process.platform !== "win32" && process.platform !== "linux") ? cuaClient(env) : undefined;
    if (driver !== undefined) {
        return cuaDesktop(driver);
    }
    if (process.platform === "win32") {
        return {
            frame,
            capture,
            capturePixels,
            look: windowsLook,
            displays,
            // Pointer methods add the virtual desktop origin inside the DPI-aware persistent host without spawning --frame.
            move: windowsInput.move,
            click: windowsInput.click,
            drag: windowsInput.drag,
            touch: windowsInput.touch,
            pinch: windowsInput.pinch,
            type: windowsInput.type,
            key: windowsInput.key,
            scroll: windowsInput.scroll,
            ...windowsApps,
            ...windowsElements,
        };
    }
    if (process.platform === "linux") {
        const input = linuxInput({ tokenFile: options.remoteDesktopTokenFile, hands: options.hands });
        const elements = linuxElements(env);
        const quick = quickLook(options.hands);
        return {
            frame,
            capture,
            capturePixels,
            look: async (region, fit) => (isWayland() ? await quick.look(region, fit) : await x11Look(region, fit)),
            // Wayland has no XDamage stream: undefined, where Intentic OS's helper does not hear of it either, leaves settle on
            // digest polling (or castd when watching).
            watchChanges: async (region) => (isWayland() ? await quick.watchChanges(region) : await x11WatchChanges(region)),
            displays,
            ...input,
            ...linuxApps,
            ...(options.shell === undefined ? elements : shellElements(options.shell, { ...linuxApps, ...input }, elements)),
        };
    }
    return {
        frame,
        capture,
        displays,
        move: unsupported,
        click: unsupported,
        drag: unsupported,
        touch: unsupported,
        pinch: unsupported,
        type: unsupported,
        key: unsupported,
        scroll: unsupported,
        windows: unsupported,
        focusWindow: unsupported,
        launch: unsupported,
        readClipboard: unsupported,
        writeClipboard: unsupported,
        elements: unsupported,
        element: unsupported,
        elementAct: unsupported,
    };
};

// Windows only. Elsewhere there is no notice to open, and a caller treats that as nothing to show.
export const notice = (hotkey: string, events: NoticeEvents): Notice | undefined =>
    process.platform === "win32" ? windowsNotice(hotkey, events) : undefined;
