import { posix, win32 } from "node:path";
import type { Point, Rect } from "@intentic/desktop-automation";
import { inertRegions, isLive } from "@intentic/sandbox-contract/text/shell-regions";

/* What adb prints, read into values, and what the phone is sent, spelled from values: nothing here runs a program, so
   every rule below is tested on text alone. android.ts runs adb and decides what is allowed. */

// A sentence an Android tool answers with instead of a result: adb missing, no phone, a phone not ready, an argument
// the phone cannot take. A tool failure, not a refused switch.
export class AndroidError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AndroidError";
    }
}

// --- finding adb -----------------------------------------------------------------------------------------------------

// Where adb may be, in the order it is looked for: the SDK the environment names, the SDK Android Studio installs by
// default, then PATH.
export const adbCandidates = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] => {
    const path = platform === "win32" ? win32 : posix;
    const exe = platform === "win32" ? "adb.exe" : "adb";
    const localAppData = env["LOCALAPPDATA"];
    const studioSdk =
        platform === "win32"
            ? localAppData === undefined
                ? undefined
                : path.join(localAppData, "Android", "Sdk")
            : platform === "darwin"
              ? path.join(home, "Library", "Android", "sdk")
              : path.join(home, "Android", "Sdk");
    const sdks = [env["ANDROID_HOME"], env["ANDROID_SDK_ROOT"], studioSdk].filter((sdk): sdk is string => sdk !== undefined && sdk !== "");
    const onPath = (env["PATH"] ?? env["Path"] ?? "")
        .split(path.delimiter)
        .filter((dir) => dir !== "")
        .map((dir) => path.join(dir, exe));
    return [...new Set([...sdks.map((sdk) => path.join(sdk, "platform-tools", exe)), ...onPath])];
};

export const findAdb = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string, exists: (path: string) => boolean): string | undefined =>
    adbCandidates(env, platform, home).find(exists);

const INSTALL_HINT = new Map<NodeJS.Platform, string>([
    ["win32", "`winget install Google.PlatformTools`"],
    ["linux", "`sudo apt install adb` on Debian or Ubuntu"],
    ["darwin", "`brew install --cask android-platform-tools`"],
]);

export const adbMissing = (platform: NodeJS.Platform): string => {
    const hint = INSTALL_HINT.get(platform);
    return (
        `adb is not installed on this computer, so no Android phone can be reached from it: install Android SDK Platform-Tools ` +
        `(${hint === undefined ? "" : `${hint}, or `}the zip from https://developer.android.com/tools/releases/platform-tools) ` +
        `and put it on PATH or set ANDROID_HOME, then try again.`
    );
};

// --- adb devices -l --------------------------------------------------------------------------------------------------

type AndroidTransport = "usb" | "wireless" | "emulator";

export interface AndroidDevice {
    readonly serial: string;
    // adb's own word: "device" is ready; "unauthorized", "offline", "no permissions", "recovery", "sideload"… are not.
    readonly state: string;
    // As adb names it, with its underscores read back as spaces; undefined where adb did not say.
    readonly model: string | undefined;
    readonly product: string | undefined;
    readonly transport: AndroidTransport;
}

// adb writes a model with spaces as underscores ("Pixel_7_Pro"); a person reads it with the spaces.
const spaced = (value: string | undefined): string | undefined => value?.replace(/_/g, " ");

const transportOf = (serial: string): AndroidTransport =>
    /^emulator-\d+$/.test(serial) ? "emulator" : /:\d+$/.test(serial) || serial.includes("._adb-tls-connect._tcp") ? "wireless" : "usb";

// `adb devices -l`, one device per line after the header. The daemon's own start-up lines ("* daemon started") and the
// header are skipped; "no permissions" is the one state with a space in it, followed by a sentence of adb's own.
export const parseAdbDevices = (output: string): AndroidDevice[] =>
    output.split(/\r?\n/).flatMap((line) => {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("*") || trimmed.startsWith("List of devices") || /^adb(?:\.exe)?[: ]/.test(trimmed)) {
            return [];
        }
        const match = /^(\S+)\s+(no permissions|\S+)(.*)$/.exec(trimmed);
        if (match === null) {
            return [];
        }
        const [, serial = "", state = "", rest = ""] = match;
        const fields = new Map([...rest.matchAll(/\b(model|product):(\S+)/g)].map((field) => [field[1], field[2]]));
        return [{ serial, state, model: spaced(fields.get("model")), product: fields.get("product"), transport: transportOf(serial) }];
    });

// What a state that is not "device" means, as something the person holding the phone can do about it.
export const stateNote = (state: string): string | undefined => {
    switch (state) {
        case "device":
            return undefined;
        case "unauthorized":
            return `the phone has not trusted this computer yet: unlock it and accept the "Allow USB debugging?" prompt on the phone (tick "Always allow from this computer").`;
        case "authorizing":
            return "the phone is still deciding whether to trust this computer: accept the prompt on the phone.";
        case "offline":
            return "adb lost the phone: unplug and replug it (or `adb reconnect`), or turn USB debugging off and on again.";
        case "no permissions":
            return "this computer's user may not open the phone's USB device: add a udev rule for it, or the user to the plugdev group, then replug it.";
        case "connecting":
            return "adb is still connecting to it: wait a moment and list the devices again.";
        default:
            return `it is in ${state} mode, not running Android: reboot it normally first.`;
    }
};

export const named = (device: AndroidDevice): string => (device.model === undefined ? device.serial : `${device.serial} (${device.model})`);

export const NO_DEVICE =
    "No Android phone or watch is attached to this computer. Plug a phone in by USB with USB debugging on (Settings > Developer options), " +
    "or for wireless debugging (a watch's only way) pair it once with `adb pair <ip>:<pairing port>` and the code it shows, then `adb connect <ip>:<port>`.";

// The one device the call is about: the named serial, or the only one attached. Several attached and none named is
// refused, since acting on the wrong phone is the one mistake nothing here can see.
export const chooseDevice = (devices: readonly AndroidDevice[], serial: string | undefined): AndroidDevice => {
    const listed = devices.map((device) => `${named(device)}: ${device.state === "device" ? "ready" : device.state}`).join("; ");
    const chosen = serial === undefined ? (devices.length === 1 ? devices[0] : undefined) : devices.find((device) => device.serial === serial);
    if (chosen === undefined) {
        if (devices.length === 0) {
            throw new AndroidError(serial === undefined ? NO_DEVICE : `No Android device "${serial}" is attached. ${NO_DEVICE}`);
        }
        throw new AndroidError(
            serial === undefined
                ? `${devices.length} Android devices are attached (${listed}): pass \`serial\` to say which one.`
                : `No Android device "${serial}" is attached; attached: ${listed}.`,
        );
    }
    const note = stateNote(chosen.state);
    if (note !== undefined) {
        throw new AndroidError(`${named(chosen)} is attached but not ready (${chosen.state}): ${note}`);
    }
    return chosen;
};

// --- getprop and wm size -----------------------------------------------------------------------------------------------

export interface ScreenSize {
    readonly width: number;
    readonly height: number;
}

const OVERRIDE_SIZE = /Override size:\s*(\d+)x(\d+)/;
const PHYSICAL_SIZE = /Physical size:\s*(\d+)x(\d+)/;

// `wm size`: the physical size, and an override when one is set, which is what the screen actually draws at. Both in
// the phone's natural orientation.
export const parseWmSize = (output: string): ScreenSize | undefined => {
    const match = OVERRIDE_SIZE.exec(output) ?? PHYSICAL_SIZE.exec(output);
    return match === null ? undefined : { width: Number(match[1]), height: Number(match[2]) };
};

// The natural size turned to the rotation the screen is in: a quarter turn swaps the sides.
export const rotated = (size: ScreenSize, rotation: number): ScreenSize => (rotation % 2 === 1 ? { width: size.height, height: size.width } : size);

// --- what kind of device it is -----------------------------------------------------------------------------------------

// What the device is to the person holding it. A watch is driven differently from a phone: its lists turn with the
// crown, Home goes back and forth between the watch face and the app list, its side button opens the recent apps, and
// its screen dims within seconds.
export type AndroidForm = "phone" | "watch" | "tablet" | "tv" | "automotive";

// `getprop ro.build.characteristics`: a comma list the build declares itself by ("emulator,nosdcard,watch",
// "tablet", "nosdcard"). A phone declares nothing in particular, so anything not named here is a phone.
export const formOf = (characteristics: string): AndroidForm => {
    const words = new Set(
        characteristics
            .toLowerCase()
            .split(",")
            .map((word) => word.trim()),
    );
    return (["watch", "tv", "automotive", "tablet"] as const).find((form) => words.has(form)) ?? "phone";
};

// The window in front, from `dumpsys window`'s mCurrentFocus line: "com.google.android.wearable.sysui/
// com.google.android.clockwork.sysui.experiences.globallauncher.AllAppsLauncherActivity". Undefined when no line says.
export const focusedWindow = (dumpsysWindow: string): string | undefined => /mCurrentFocus=Window\{\S+ \S+ ([^}]+)\}/.exec(dumpsysWindow)?.[1];

// What `dumpsys window` is asked for: the window in front, and the app it belongs to. Between two screens nothing has the
// focus, so before input is sent it is waited for, up to 2 s.
export const FRONT_READ = "dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp='";
export const FRONT_AWAITED = `for _ in 1 2 3 4 5 6 7 8 9 10; do front="$(${FRONT_READ})"; case "$front" in *mCurrentFocus=Window*) break ;; esac; sleep 0.2; done; echo "$front"`;

// The app in front, by its package, from FRONT_READ's lines. A menu's window is named after nothing ("PopupWindow:1f2e"),
// so it is its app's; the shade, the keyguard, a "not responding" dialog and their like belong to no app and are called by
// their window's name. Undefined while nothing has the focus.
export const frontApp = (dumpsysWindow: string): string | undefined => {
    const window = focusedWindow(dumpsysWindow);
    if (window?.startsWith("PopupWindow:") === true) {
        return /mFocusedApp=\S*ActivityRecord\{\S+ \S+ ([^\s/]+)\//.exec(dumpsysWindow)?.[1];
    }
    return window?.split("/")[0];
};

// A package name, which is also what may stand in a command for the phone's shell unquoted.
export const isPackageName = (name: string): boolean => /^[A-Za-z]\w*(?:\.[A-Za-z_]\w*)+$/.test(name);

// `command` with every `input` it runs held to `app`: each one looks at what is in front first, and where that is not
// `app` it is not sent and the script ends there, with NOT_IN_FRONT as its exit code. The same reading as frontApp's.
export const NOT_IN_FRONT = 90;
export const guardedInput = (command: string, app: string): string =>
    [
        `input() { front_now="$(${FRONT_AWAITED})"`,
        `front_window="$(echo "$front_now" | grep -m1 mCurrentFocus=Window | sed 's/.*=Window{[^ ]* [^ ]* //; s/}.*//')"`,
        `case "$front_window" in ${app}/*) command input "$@"; return ;; PopupWindow:*) case "$front_now" in *mFocusedApp=*" ${app}/"*) command input "$@"; return ;; esac ;; esac`,
        `echo "Not sent: input $*. \${front_window:-nothing} is in front, not ${app}. The script ended there." >&2`,
        `exit ${NOT_IN_FRONT}; }`,
        command,
    ].join("; ");

// Wear OS's app list, which Home opens from the watch face: Home pressed there goes back to the watch face, so going
// home on a watch is pressing Home once more when this is what came to the front. Its recent apps live beside it in the
// same launcher, and are not it.
export const isWatchAppList = (focused: string | undefined): boolean =>
    focused !== undefined && /launcher/i.test(focused) && !/recents/i.test(focused);

// --- uiautomator dump --------------------------------------------------------------------------------------------------

interface AndroidNode {
    readonly parent: number | undefined;
    readonly text: string;
    readonly desc: string;
    readonly resourceId: string;
    readonly className: string;
    readonly packageName: string;
    readonly clickable: boolean;
    readonly longClickable: boolean;
    readonly focusable: boolean;
    readonly focused: boolean;
    readonly scrollable: boolean;
    readonly checkable: boolean;
    readonly checked: boolean;
    readonly enabled: boolean;
    readonly selected: boolean;
    readonly password: boolean;
    readonly bounds: Rect;
}

export interface AndroidHierarchy {
    // Quarter turns from the natural orientation, 0–3.
    readonly rotation: number;
    readonly nodes: readonly AndroidNode[];
}

const ENTITIES = new Map([
    ["amp", "&"],
    ["lt", "<"],
    ["gt", ">"],
    ["quot", '"'],
    ["apos", "'"],
]);

const unescapeXml = (text: string): string => {
    if (!text.includes("&")) {
        return text;
    }
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
        if (entity.startsWith("#x")) {
            return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
        }
        if (entity.startsWith("#")) {
            return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
        }
        return ENTITIES.get(entity) ?? whole;
    });
};

const parseSignedInt = (text: string, start: number, end: number): number => {
    if (start >= end) {
        return Number.NaN;
    }
    let i = start;
    let neg = false;
    if (text.charCodeAt(i) === 45) {
        neg = true;
        i += 1;
        if (i >= end) {
            return Number.NaN;
        }
    }
    let value = 0;
    for (; i < end; i += 1) {
        const digit = text.charCodeAt(i) - 48;
        if (digit < 0 || digit > 9) {
            return Number.NaN;
        }
        value = value * 10 + digit;
    }
    return neg ? (value === 0 ? 0 : -value) : value;
};

const EMPTY_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };

const boundsOf = (value: string | undefined): Rect => {
    if (value === undefined || value.length < 9 || value.charCodeAt(0) !== 91 || value.charCodeAt(value.length - 1) !== 93) {
        return EMPTY_RECT;
    }
    const comma1 = value.indexOf(",", 1);
    if (comma1 === -1) {
        return EMPTY_RECT;
    }
    const mid = value.indexOf("][", comma1 + 1);
    if (mid === -1) {
        return EMPTY_RECT;
    }
    const comma2 = value.indexOf(",", mid + 2);
    if (comma2 === -1) {
        return EMPTY_RECT;
    }
    const left = parseSignedInt(value, 1, comma1);
    const top = parseSignedInt(value, comma1 + 1, mid);
    const right = parseSignedInt(value, mid + 2, comma2);
    const bottom = parseSignedInt(value, comma2 + 1, value.length - 1);
    if (Number.isNaN(left) || Number.isNaN(top) || Number.isNaN(right) || Number.isNaN(bottom)) {
        return EMPTY_RECT;
    }
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};

const isXmlSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;

const isWordChar = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;

const isAttrNameChar = (code: number): boolean => isWordChar(code) || code === 58 || code === 46 || code === 45;

// The first line uiautomator printed that is not XML: what it says when it could not read the screen.
const complaintOf = (output: string): string =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line !== "" && !line.startsWith("<")) ?? "it printed nothing";

const HIERARCHY_ROTATION = /<hierarchy\b[^>]*\brotation="(\d)"/;

// A dump's XML, read with nothing but the patterns of the one serializer that writes it: double-quoted attributes on
// `node` elements nested inside one `hierarchy`. Whatever is printed around it ("UI hierchary dumped to: /dev/tty")
// is ignored; output with no hierarchy in it is refused with what uiautomator said instead.
export const parseUiDump = (output: string): AndroidHierarchy => {
    const start = output.indexOf("<hierarchy");
    const end = output.lastIndexOf("</hierarchy>");
    if (start === -1) {
        throw new AndroidError(`uiautomator could not read the phone's screen (${complaintOf(output)}).`);
    }
    const xml = output.slice(start, end === -1 ? undefined : end + "</hierarchy>".length);
    const rotation = Number(HIERARCHY_ROTATION.exec(xml)?.[1] ?? 0);
    const nodes: AndroidNode[] = [];
    const open: number[] = [];
    const len = xml.length;
    let cursor = 0;

    while (cursor < len) {
        const lt = xml.indexOf("<", cursor);
        if (lt === -1) {
            break;
        }
        let i = lt + 1;
        let closing = false;
        if (i < len && xml.charCodeAt(i) === 47) {
            closing = true;
            i += 1;
        }
        // Match `node\b`.
        if (
            i + 4 > len ||
            xml.charCodeAt(i) !== 110 ||
            xml.charCodeAt(i + 1) !== 111 ||
            xml.charCodeAt(i + 2) !== 100 ||
            xml.charCodeAt(i + 3) !== 101 ||
            (i + 4 < len && isWordChar(xml.charCodeAt(i + 4)))
        ) {
            cursor = lt + 1;
            continue;
        }
        i += 4;

        let text = "";
        let desc = "";
        let resourceId = "";
        let className = "";
        let packageName = "";
        let clickable = false;
        let longClickable = false;
        let focusable = false;
        let focused = false;
        let scrollable = false;
        let checkable = false;
        let checked = false;
        let enabled = true;
        let selected = false;
        let password = false;
        let boundsRaw: string | undefined;
        let selfClosing = false;
        let valid = false;

        for (;;) {
            const wsStart = i;
            while (i < len && isXmlSpace(xml.charCodeAt(i))) {
                i += 1;
            }
            if (i >= len) {
                break;
            }
            const ch = xml.charCodeAt(i);
            if (ch === 62) {
                valid = true;
                i += 1;
                break;
            }
            if (ch === 47 && i + 1 < len && xml.charCodeAt(i + 1) === 62) {
                selfClosing = true;
                valid = true;
                i += 2;
                break;
            }
            // Attributes must be preceded by at least one whitespace character (`(?:\s+[\w:.-]+\s*=\s*"[^"]*")*`).
            if (i === wsStart) {
                break;
            }
            const nameStart = i;
            while (i < len && isAttrNameChar(xml.charCodeAt(i))) {
                i += 1;
            }
            if (i === nameStart) {
                break;
            }
            const nameEnd = i;
            while (i < len && isXmlSpace(xml.charCodeAt(i))) {
                i += 1;
            }
            if (i >= len || xml.charCodeAt(i) !== 61) {
                break;
            }
            i += 1;
            while (i < len && isXmlSpace(xml.charCodeAt(i))) {
                i += 1;
            }
            if (i >= len || xml.charCodeAt(i) !== 34) {
                break;
            }
            const valStart = i + 1;
            const valEnd = xml.indexOf('"', valStart);
            if (valEnd === -1) {
                break;
            }
            i = valEnd + 1;

            if (!closing) {
                const name = xml.slice(nameStart, nameEnd);
                const rawVal = xml.slice(valStart, valEnd);
                switch (name) {
                    case "text":
                        text = unescapeXml(rawVal);
                        break;
                    case "content-desc":
                        desc = unescapeXml(rawVal);
                        break;
                    case "resource-id":
                        resourceId = unescapeXml(rawVal);
                        break;
                    case "class":
                        className = unescapeXml(rawVal);
                        break;
                    case "package":
                        packageName = unescapeXml(rawVal);
                        break;
                    case "clickable":
                        clickable = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "long-clickable":
                        longClickable = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "focusable":
                        focusable = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "focused":
                        focused = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "scrollable":
                        scrollable = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "checkable":
                        checkable = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "checked":
                        checked = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "enabled":
                        enabled = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) !== "false";
                        break;
                    case "selected":
                        selected = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "password":
                        password = (rawVal.includes("&") ? unescapeXml(rawVal) : rawVal) === "true";
                        break;
                    case "bounds":
                        boundsRaw = unescapeXml(rawVal);
                        break;
                }
            }
        }

        if (!valid) {
            cursor = lt + 1;
            continue;
        }
        cursor = i;
        if (closing) {
            open.pop();
            continue;
        }
        nodes.push({
            parent: open.at(-1),
            text,
            desc,
            resourceId,
            className,
            packageName,
            clickable,
            longClickable,
            focusable,
            focused,
            scrollable,
            checkable,
            checked,
            enabled,
            selected,
            password,
            bounds: boundsOf(boundsRaw),
        });
        if (!selfClosing) {
            open.push(nodes.length - 1);
        }
    }
    return { rotation, nodes };
};

// --- elements ----------------------------------------------------------------------------------------------------------

export interface PhoneElement {
    readonly ref: string;
    readonly node: AndroidNode;
    // Its own text or description, or for a control with neither, what its contents say.
    readonly label: string;
    readonly labelFromContents: boolean;
    // The centre of its bounds, in the phone's own pixels: where a tap on it lands.
    readonly center: Point;
}

const isEditable = (node: AndroidNode): boolean => node.className.includes("EditText") || node.className.includes("AutoCompleteTextView");

const operable = (node: AndroidNode): boolean => node.clickable || node.longClickable || node.scrollable || node.checkable || isEditable(node);

const ownLabel = (node: AndroidNode): string => node.text || node.desc;

// A control a person presses as one thing (a list row, a card) is called by the words inside it; a scrolling container
// is not, or the first lines of the list would be folded into its name and left off the listing.
const namedByContents = (node: AndroidNode): boolean => (node.clickable || node.longClickable || node.checkable) && !node.scrollable;

// Past this a listing stops being a list anybody reads; `query` narrows it instead.
export const MAX_SHOWN = 150;

const centre = (bounds: Rect): Point => ({ x: Math.floor(bounds.x + bounds.width / 2), y: Math.floor(bounds.y + bounds.height / 2) });

/* What a person could operate or read on the screen, in reading order, each with a ref. A control with no words of
   its own (a list row, a card) is named by the first words inside it, and those words are then not listed again on
   their own lines. Nodes with no place on the screen are left out. With a query, every node whose text, description,
   id or class contains it, operable or not. */
interface PhoneListing {
    // The elements shown, at most MAX_SHOWN, refs counting from e1.
    readonly elements: PhoneElement[];
    // How many there were before the cap.
    readonly total: number;
}

const CONTENT_WORDS_MAX = 3;

export const phoneElements = (hierarchy: AndroidHierarchy, query: string | undefined): PhoneListing => {
    const { nodes } = hierarchy;
    const len = nodes.length;
    const visible = (node: AndroidNode): boolean => node.bounds.width > 0 && node.bounds.height > 0;
    const children: (number[] | undefined)[] = Array.from({ length: len });
    for (let index = 0; index < len; index += 1) {
        const parent = nodes[index]!.parent;
        if (parent !== undefined) {
            const siblings = children[parent];
            if (siblings === undefined) {
                children[parent] = [index];
            } else {
                siblings.push(index);
            }
        }
    }
    const collectWordsInside = (index: number, outIndices: number[], outWords: string[]): void => {
        const kids = children[index];
        if (kids === undefined) {
            return;
        }
        for (let i = 0; i < kids.length && outIndices.length < CONTENT_WORDS_MAX; i += 1) {
            const child = kids[i]!;
            const node = nodes[child];
            if (node === undefined || !visible(node)) {
                continue;
            }
            const word = ownLabel(node);
            if (word === "") {
                collectWordsInside(child, outIndices, outWords);
            } else {
                outIndices.push(child);
                outWords.push(word);
            }
        }
    };
    const covered = new Uint8Array(len);
    const labelText: (string | undefined)[] = Array.from({ length: len });
    const labelFromContents = new Uint8Array(len);
    const insideIndices: number[] = [];
    const insideWords: string[] = [];
    for (let index = 0; index < len; index += 1) {
        const node = nodes[index]!;
        const own = ownLabel(node);
        if (own !== "") {
            labelText[index] = own;
        } else if (namedByContents(node)) {
            insideIndices.length = 0;
            insideWords.length = 0;
            collectWordsInside(index, insideIndices, insideWords);
            if (insideIndices.length > 0) {
                let joined = "";
                for (let j = 0; j < insideIndices.length; j += 1) {
                    covered[insideIndices[j]!] = 1;
                    const word = insideWords[j]!;
                    joined = j === 0 ? word : `${joined} · ${word}`;
                }
                labelText[index] = joined;
                labelFromContents[index] = 1;
            } else {
                labelText[index] = "";
            }
        }
    }
    const wanted = query?.trim().toLowerCase() ?? "";
    const elements: PhoneElement[] = [];
    let total = 0;
    for (let index = 0; index < len; index += 1) {
        const node = nodes[index]!;
        if (!visible(node)) {
            continue;
        }
        const label = labelText[index] ?? "";
        const hasOwn = label !== "" && labelFromContents[index] === 0;
        const keep =
            wanted === ""
                ? // An icon with no words is still listed when it has an id to tell it by.
                  (operable(node) && (label !== "" || node.resourceId !== "" || isEditable(node) || node.scrollable)) ||
                  (hasOwn && covered[index] === 0)
                : node.text.toLowerCase().includes(wanted) ||
                  node.desc.toLowerCase().includes(wanted) ||
                  node.resourceId.toLowerCase().includes(wanted) ||
                  node.className.toLowerCase().includes(wanted);
        if (!keep) {
            continue;
        }
        total += 1;
        if (elements.length < MAX_SHOWN) {
            elements.push({
                ref: `e${elements.length + 1}`,
                node,
                label,
                labelFromContents: labelFromContents[index] === 1,
                center: centre(node.bounds),
            });
        }
    }
    return { elements, total };
};

const quoted = (text: string): string => JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}…` : text);

const shortClass = (className: string): string => className.slice(className.lastIndexOf(".") + 1) || "View";

const shortId = (resourceId: string): string => {
    const at = resourceId.indexOf(":id/");
    return at === -1 ? resourceId : resourceId.slice(at + 4);
};

// What a node is doing or offers, in the words a listing puts in brackets after it.
const statesOf = (node: AndroidNode): string[] =>
    [
        node.clickable ? "clickable" : "",
        node.longClickable ? "long-clickable" : "",
        isEditable(node) || (node.focusable && !node.clickable) ? "focusable" : "",
        node.scrollable ? "scrollable" : "",
        node.checkable ? (node.checked ? "checked" : "unchecked") : "",
        node.focused ? "focused" : "",
        node.selected ? "selected" : "",
        node.password ? "password" : "",
        node.enabled ? "" : "disabled",
    ].filter((state) => state !== "");

const wordsOf = (element: PhoneElement): string => {
    if (element.label === "") {
        return "";
    }
    return element.labelFromContents ? ` contains ${quoted(element.label)}` : ` ${quoted(element.label)}`;
};

// One element as a line of a listing; `at` is where its centre falls in a screenshot, already placed by the caller.
export const describeElement = (element: PhoneElement, at: Point): string => {
    const { node } = element;
    const desc = node.text !== "" && node.desc !== "" && node.desc !== node.text ? ` desc=${quoted(node.desc)}` : "";
    const id = node.resourceId === "" ? "" : ` id=${shortId(node.resourceId)}`;
    const states = statesOf(node);
    return `${element.ref} ${shortClass(node.className)}${wordsOf(element)}${desc}${id} at ${at.x},${at.y}${states.length === 0 ? "" : ` [${states.join(" ")}]`}`;
};

// --- input ---------------------------------------------------------------------------------------------------------------

// The phone's sh reads the command adb hands it: one argument, single-quoted, means exactly its characters.
const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

// The control characters a keyboard has a key for: Enter for a line break, Tab for a tab.
const KEY_FOR_CONTROL = new Map([
    ["\n", "66"],
    ["\r", "66"],
    ["\t", "61"],
]);

const codePoint = (char: string): string => `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

const assertAscii = (char: string): void => {
    if (char < " " || char > "~") {
        throw new AndroidError(
            `Android's \`input text\` types plain ASCII only, and this text holds ${JSON.stringify(char)} (${codePoint(char)}), which it cannot carry. ` +
                `Type the ASCII parts, and enter the rest by tapping the phone's own keyboard.`,
        );
    }
};

// Text split into runs one `input text` call carries and the keys pressed between them.
type TypedPart = { readonly kind: "text"; readonly text: string } | { readonly kind: "key"; readonly code: string };

const typedParts = (text: string): TypedPart[] => {
    const parts: TypedPart[] = [];
    let run = "";
    const flush = (): void => {
        if (run !== "") {
            parts.push({ kind: "text", text: run });
        }
        run = "";
    };
    // "\r\n" is one Enter, not two.
    const chars = [...text.replace(/\r\n/g, "\n")];
    chars.forEach((char, index) => {
        const code = KEY_FOR_CONTROL.get(char);
        if (code !== undefined) {
            flush();
            parts.push({ kind: "key", code });
            return;
        }
        assertAscii(char);
        // `input text` reads "%s" as a space, so a literal one is split across two calls.
        if (char === "s" && chars[index - 1] === "%") {
            flush();
        }
        run += char;
    });
    flush();
    return parts;
};

/* The phone-side commands that type `text`, joined with `&&` so a failure stops the rest. Android's `input text` types
   printable ASCII only, reads "%s" as a space (which is how a space survives it), and takes one argument: so a space is
   sent as %s, a literal "%" followed by "s" is split across two calls so it is not read as one, a newline or tab is
   pressed as its key, and anything else (accents, emoji, other control characters) is refused by name rather than
   typed as something else. */
export const inputTextCommand = (text: string): string => {
    const parts = typedParts(text);
    if (parts.length === 0) {
        throw new AndroidError(`"text" is required to type, and it has nothing in it to type.`);
    }
    return parts
        .map((part) => (part.kind === "key" ? `input keyevent ${part.code}` : `input text ${shellQuote(part.text.replace(/ /g, "%s"))}`))
        .join(" && ");
};

// The keys that turn the screen off or put the phone to sleep: from there a PIN stands between the phone and anything
// driving it from here. By name and by number, since `input keyevent` takes either.
const LOCK_KEYS: ReadonlyMap<string, string> = new Map([
    ["KEYCODE_POWER", "26"],
    ["KEYCODE_SLEEP", "223"],
    ["KEYCODE_SOFT_SLEEP", "276"],
    ["KEYCODE_TV_POWER", "177"],
    ["KEYCODE_STB_POWER", "179"],
    ["KEYCODE_AVR_POWER", "181"],
]);
const LOCK_NUMBERS: ReadonlyMap<string, string> = new Map([...LOCK_KEYS].map(([name, code]) => [code, name]));

const lockoutRefusal = (key: string): AndroidError =>
    new AndroidError(
        `Refused: ${key} turns the phone's screen off and locks it, and nothing driving it from here can unlock it again. Ask the user to do it themselves.`,
    );

// The names a desktop key goes by, as the Android key code they press.
const KEY_ALIASES: ReadonlyMap<string, string> = new Map([
    ["return", "KEYCODE_ENTER"],
    ["enter", "KEYCODE_ENTER"],
    ["backspace", "KEYCODE_DEL"],
    ["delete", "KEYCODE_FORWARD_DEL"],
    ["tab", "KEYCODE_TAB"],
    ["escape", "KEYCODE_ESCAPE"],
    ["esc", "KEYCODE_ESCAPE"],
    ["space", "KEYCODE_SPACE"],
    ["up", "KEYCODE_DPAD_UP"],
    ["down", "KEYCODE_DPAD_DOWN"],
    ["left", "KEYCODE_DPAD_LEFT"],
    ["right", "KEYCODE_DPAD_RIGHT"],
    ["page_up", "KEYCODE_PAGE_UP"],
    ["page_down", "KEYCODE_PAGE_DOWN"],
    ["recents", "KEYCODE_APP_SWITCH"],
]);

// One key as `input keyevent` takes it: a KEYCODE_ name (with or without the prefix, any case), a desktop name like
// "Return", or a number. Keys that lock the phone are refused, as the desktop refuses super+l.
export const keyEventFor = (key: string): string => {
    const trimmed = key.trim();
    if (/^\d+$/.test(trimmed)) {
        const name = LOCK_NUMBERS.get(String(Number(trimmed)));
        if (name !== undefined) {
            throw lockoutRefusal(`${trimmed} (${name})`);
        }
        return String(Number(trimmed));
    }
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(trimmed)) {
        throw new AndroidError(
            `"${key}" is not an Android key: use a key code name like KEYCODE_ENTER (or ENTER, Return, BACK, VOLUME_UP), or its number.`,
        );
    }
    const name =
        KEY_ALIASES.get(trimmed.toLowerCase()) ??
        (trimmed.toUpperCase().startsWith("KEYCODE_") ? trimmed.toUpperCase() : `KEYCODE_${trimmed.toUpperCase()}`);
    if (LOCK_KEYS.has(name)) {
        throw lockoutRefusal(name);
    }
    return name;
};

// `input keyevent` with a lock key inside a shell command: the spelling that would get past android_act's refusal.
export const assertNoLockoutCommand = (command: string): void => {
    for (const match of command.matchAll(/\binput\b[^;&|\n]*?\bkeyevent\b([^;&|\n]*)/g)) {
        for (const word of (match[1] ?? "").split(/\s+/).filter((part) => part !== "" && !part.startsWith("-"))) {
            const bare = word.replace(/^['"]|['"]$/g, "");
            const upper = bare.toUpperCase();
            const name = /^\d+$/.test(bare)
                ? LOCK_NUMBERS.get(String(Number(bare)))
                : LOCK_KEYS.has(upper)
                  ? upper
                  : LOCK_KEYS.has(`KEYCODE_${upper}`)
                    ? `KEYCODE_${upper}`
                    : undefined;
            if (name !== undefined) {
                throw lockoutRefusal(`input keyevent ${bare} (${name})`);
            }
        }
    }
};

// --- what a phone-side command would do ------------------------------------------------------------------------------

// Where a command word starts: the beginning, after a separator or a substitution, past a wrapper that runs what
// follows (`su -c`, `toybox`, `exec`…).
const AT_COMMAND = String.raw`(?:^|[;&|(\n\`]|\$\()\s*(?:(?:su(?:\s+\w+)?\s+-c|toybox|busybox|exec|nohup|command|timeout\s+\S+)\s+['"]?)*`;

/* What on a phone needs "Run destructive commands" beyond what the shared classifier already reads (`rm -rf`, `find
   -delete`, a wiped block device): each loses something the phone does not give back, or cuts the link this is
   driven over (`svc wifi disable` over wireless debugging). Read only where the phone's shell would run it. */
const ANDROID_DESTRUCTIVE: readonly { readonly pattern: RegExp; readonly label: string }[] = [
    { pattern: /\b(?:pm|cmd\s+package)\s+uninstall\b/g, label: "uninstall an app" },
    { pattern: /\b(?:pm|cmd\s+package)\s+clear\b/g, label: "clear an app's data" },
    {
        pattern: new RegExp(`${AT_COMMAND}rm\\s+(?:-{1,2}[\\w-]+\\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\\b`, "g"),
        label: "delete files recursively",
    },
    { pattern: /\bsettings\s+(?:put|delete|reset)\b/g, label: "change a system setting" },
    { pattern: new RegExp(`${AT_COMMAND}svc\\s+\\w+`, "g"), label: "switch a phone service (svc), which can cut off its network or this link" },
    { pattern: new RegExp(`${AT_COMMAND}reboot\\b`, "g"), label: "reboot the phone" },
    { pattern: new RegExp(`${AT_COMMAND}wipe\\b|--wipe_data\\b|\\bMASTER_CLEAR\\b|\\bFACTORY_RESET\\b`, "g"), label: "wipe the phone's data" },
];

// What `command` would do on the phone that needs the destructive switch, as the words a refusal names, empty for
// ordinary work.
export const androidDestructive = (command: string): string[] => {
    const regions = inertRegions(command);
    return ANDROID_DESTRUCTIVE.filter(({ pattern }) =>
        [...command.matchAll(pattern)].some((match) => {
            // The pattern may start on the separator before the word; the word itself is what has to be live.
            const offset = match[0].search(/\S/) === -1 ? 0 : match[0].search(/[A-Za-z-]/);
            const start = match.index + Math.max(0, offset);
            return isLive({ start, end: start + 1 }, regions);
        }),
    ).map(({ label }) => label);
};
