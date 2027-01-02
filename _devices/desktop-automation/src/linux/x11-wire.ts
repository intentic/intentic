import type { Modifier } from "../keys.js";
import { bgrxToRgb, type Pixels } from "../png.js";
import type { Rect } from "../types.js";

/* X11 ON THE WIRE: connection setup, .Xauthority cookies, requests, replies, events and pixel decoding, for x11.ts.
   Pure protocol codec with no I/O, matching the style of dbus-wire.ts so desktop-automation stays free of native
   modules and external C helpers and runs inside a single-file binary. Always little-endian ('l'), protocol 11.0. */

export interface DisplayAddress {
    // Undefined for a local display (:N, :N.S, unix:N); hostname/IP for a TCP display.
    readonly host: string | undefined;
    readonly number: number;
    readonly screen: number;
}

const DIGITS = /^\d{1,5}$/u;

export const parseDisplay = (name: string): DisplayAddress | undefined => {
    const colon = name.lastIndexOf(":");
    if (colon < 0) {
        return undefined;
    }
    const rawHost = name.slice(0, colon);
    const rest = name.slice(colon + 1);
    const dot = rest.indexOf(".");
    const numText = dot < 0 ? rest : rest.slice(0, dot);
    const screenText = dot < 0 ? "0" : rest.slice(dot + 1);
    if (!DIGITS.test(numText) || !DIGITS.test(screenText)) {
        return undefined;
    }
    const number = Number(numText);
    const screen = Number(screenText);
    if (number > 65_535 - 6_000 || screen > 255) {
        return undefined;
    }
    const bare = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    const host = bare === "" || bare === "unix" ? undefined : bare;
    return { host, number, screen };
};

export interface XAuthCookie {
    readonly name: Buffer;
    readonly data: Buffer;
}

const MIT_MAGIC_COOKIE = "MIT-MAGIC-COOKIE-1";
const FAMILY_LOCAL = 256;

const readBeField = (file: Buffer, at: number): { readonly value: Buffer; readonly next: number } | undefined => {
    if (at + 2 > file.length) {
        return undefined;
    }
    const len = file.readUInt16BE(at);
    const from = at + 2;
    if (from + len > file.length) {
        return undefined;
    }
    return { value: file.subarray(from, from + len), next: from + len };
};

// Reads the MIT-MAGIC-COOKIE-1 entry for `displayNumber` on `host`: an entry matching this host's FamilyLocal wins
// first, else the first entry for that display number (or any display, empty number).
export const readXAuthorityCookie = (file: Buffer, host: string, displayNumber: number): XAuthCookie | undefined => {
    const wanted = String(displayNumber);
    let fallback: XAuthCookie | undefined;
    let at = 0;
    while (at + 2 <= file.length) {
        const family = file.readUInt16BE(at);
        at += 2;
        const address = readBeField(file, at);
        const display = address === undefined ? undefined : readBeField(file, address.next);
        const name = display === undefined ? undefined : readBeField(file, display.next);
        const data = name === undefined ? undefined : readBeField(file, name.next);
        if (address === undefined || display === undefined || name === undefined || data === undefined) {
            break;
        }
        at = data.next;
        const displayText = display.value.toString("utf8");
        if (name.value.toString("latin1") !== MIT_MAGIC_COOKIE || (displayText !== "" && displayText !== wanted)) {
            continue;
        }
        const cookie: XAuthCookie = { name: Buffer.from(name.value), data: Buffer.from(data.value) };
        if (family === FAMILY_LOCAL && address.value.toString("utf8") === host) {
            return cookie;
        }
        fallback ??= cookie;
    }
    return fallback;
};

const pad4 = (length: number): number => (4 - (length & 3)) & 3;

export const helloMessage = (cookie?: XAuthCookie): Buffer => {
    const name = cookie?.name ?? Buffer.alloc(0);
    const data = cookie?.data ?? Buffer.alloc(0);
    const namePad = pad4(name.length);
    const dataPad = pad4(data.length);
    const out = Buffer.alloc(12 + name.length + namePad + data.length + dataPad);
    out[0] = 0x6c; // 'l' = LSBFirst
    out.writeUInt16LE(11, 2);
    out.writeUInt16LE(0, 4);
    out.writeUInt16LE(name.length, 6);
    out.writeUInt16LE(data.length, 8);
    name.copy(out, 12);
    data.copy(out, 12 + name.length + namePad);
    return out;
};

export interface VisualFormat {
    readonly depth: number;
    readonly bitsPerPixel: number;
    readonly scanlinePad: number;
    readonly lsbFirst: boolean;
    readonly redMask: number;
    readonly greenMask: number;
    readonly blueMask: number;
}

export interface X11Setup {
    readonly idBase: number;
    readonly idMask: number;
    readonly root: number;
    readonly width: number;
    readonly height: number;
    readonly format: VisualFormat;
}

export const setupReplyLength = (head: Buffer): number => 8 + head.readUInt16LE(6) * 4;

interface ParsedScreen {
    readonly root: number;
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly redMask: number;
    readonly greenMask: number;
    readonly blueMask: number;
    readonly next: number;
}

const parseScreen = (reply: Buffer, start: number): ParsedScreen => {
    if (start + 40 > reply.length) {
        throw new Error("X11 setup reply ended inside screen header.");
    }
    const root = reply.readUInt32LE(start);
    const width = reply.readUInt16LE(start + 20);
    const height = reply.readUInt16LE(start + 22);
    const rootVisual = reply.readUInt32LE(start + 32);
    const depth = reply[start + 38] ?? 0;
    const allowedDepths = reply[start + 39] ?? 0;
    let at = start + 40;
    let redMask = 0xff0000;
    let greenMask = 0x00ff00;
    let blueMask = 0x0000ff;
    for (let d = 0; d < allowedDepths; d += 1) {
        if (at + 8 > reply.length) {
            throw new Error("X11 setup reply ended inside depth list.");
        }
        const visuals = reply.readUInt16LE(at + 2);
        at += 8;
        if (at + visuals * 24 > reply.length) {
            throw new Error("X11 setup reply ended inside visual list.");
        }
        for (let v = 0; v < visuals; v += 1) {
            if (reply.readUInt32LE(at) === rootVisual) {
                redMask = reply.readUInt32LE(at + 8);
                greenMask = reply.readUInt32LE(at + 12);
                blueMask = reply.readUInt32LE(at + 16);
            }
            at += 24;
        }
    }
    return { root, width, height, depth, redMask, greenMask, blueMask, next: at };
};

export const parseSetupReply = (reply: Buffer, screenIndex: number): X11Setup => {
    if (reply.length < 8) {
        throw new Error("X11 setup reply is too short.");
    }
    const status = reply[0] ?? 0;
    if (status !== 1) {
        const reasonLen = status === 0 ? (reply[1] ?? 0) : reply.length - 8;
        const reason = reply.subarray(8, Math.min(reply.length, 8 + reasonLen)).toString("utf8").trim();
        throw new Error(`X11 connection refused: ${reason === "" ? `status ${status}` : reason}`);
    }
    if (reply.length < 40) {
        throw new Error("X11 setup reply is truncated.");
    }
    const idBase = reply.readUInt32LE(12);
    const idMask = reply.readUInt32LE(16);
    const vendorLen = reply.readUInt16LE(24);
    const numRoots = reply[28] ?? 0;
    const numFormats = reply[29] ?? 0;
    const lsbFirst = (reply[30] ?? 0) === 0;
    if (idMask === 0 || numRoots === 0) {
        throw new Error("X11 setup reply carries no usable screen or id mask.");
    }
    let at = 40 + vendorLen + pad4(vendorLen);
    if (at + numFormats * 8 > reply.length) {
        throw new Error("X11 setup reply ended inside pixmap formats.");
    }
    const formats: { readonly depth: number; readonly bpp: number; readonly pad: number }[] = [];
    for (let i = 0; i < numFormats; i += 1) {
        formats.push({ depth: reply[at] ?? 0, bpp: reply[at + 1] ?? 0, pad: reply[at + 2] ?? 32 });
        at += 8;
    }
    const wanted = Math.min(screenIndex, numRoots - 1);
    let chosen: ParsedScreen | undefined;
    for (let s = 0; s < numRoots; s += 1) {
        const parsed = parseScreen(reply, at);
        at = parsed.next;
        if (s === wanted) {
            chosen = parsed;
        }
    }
    if (chosen === undefined) {
        throw new Error(`X11 display has no screen ${screenIndex}.`);
    }
    const matched = formats.find((entry) => entry.depth === chosen.depth);
    return {
        idBase,
        idMask,
        root: chosen.root,
        width: chosen.width,
        height: chosen.height,
        format: {
            depth: chosen.depth,
            bitsPerPixel: matched?.bpp ?? 32,
            scanlinePad: matched?.pad ?? 32,
            lsbFirst,
            redMask: chosen.redMask,
            greenMask: chosen.greenMask,
            blueMask: chosen.blueMask,
        },
    };
};

// --- Requests ----------------------------------------------------------------------------------------------------------

export const XTEST_KEY_PRESS = 2;
export const XTEST_KEY_RELEASE = 3;
export const XTEST_BUTTON_PRESS = 4;
export const XTEST_BUTTON_RELEASE = 5;
export const XTEST_MOTION = 6;
// DamageReportRawRectangles: emits a DamageNotify for every draw operation with its exact rectangle; needs no subtract.
export const DAMAGE_REPORT_RAW_RECTANGLES = 0;

// Predefined X11 core atoms.
export const ATOM_CARDINAL = 6;
export const ATOM_STRING = 31;
export const ATOM_WINDOW = 33;
export const ATOM_WM_NAME = 39;
export const ATOM_WM_CLASS = 67;

// Event masks for ChangeWindowAttributes / SendEvent.
export const PROPERTY_CHANGE_MASK = 0x0040_0000;
export const SUBSTRUCTURE_NOTIFY_MASK = 0x0008_0000;
export const SUBSTRUCTURE_REDIRECT_MASK = 0x0010_0000;

export const internAtomRequest = (name: string, onlyIfExists = false): Buffer => {
    const encoded = Buffer.from(name, "ascii");
    const length = 8 + encoded.length + pad4(encoded.length);
    const req = Buffer.alloc(length);
    req[0] = 16; // InternAtom
    req[1] = onlyIfExists ? 1 : 0;
    req.writeUInt16LE(length / 4, 2);
    req.writeUInt16LE(encoded.length, 4);
    encoded.copy(req, 8);
    return req;
};

export const getAtomNameRequest = (atom: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = 17; // GetAtomName
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(atom >>> 0, 4);
    return req;
};

export const getPropertyRequest = (window: number, property: number, type: number, longLength = 16_384): Buffer => {
    const req = Buffer.alloc(24);
    req[0] = 20; // GetProperty
    req[1] = 0; // delete = false
    req.writeUInt16LE(6, 2);
    req.writeUInt32LE(window >>> 0, 4);
    req.writeUInt32LE(property >>> 0, 8);
    req.writeUInt32LE(type >>> 0, 12);
    req.writeUInt32LE(0, 16); // longOffset
    req.writeUInt32LE(longLength >>> 0, 20);
    return req;
};

export const translateCoordinatesRequest = (srcWindow: number, dstWindow: number, srcX = 0, srcY = 0): Buffer => {
    const req = Buffer.alloc(16);
    req[0] = 40; // TranslateCoordinates
    req.writeUInt16LE(4, 2);
    req.writeUInt32LE(srcWindow >>> 0, 4);
    req.writeUInt32LE(dstWindow >>> 0, 8);
    req.writeInt16LE(srcX, 12);
    req.writeInt16LE(srcY, 14);
    return req;
};

export const changeWindowEventMaskRequest = (window: number, eventMask: number): Buffer => {
    const req = Buffer.alloc(16);
    req[0] = 2; // ChangeWindowAttributes
    req.writeUInt16LE(4, 2);
    req.writeUInt32LE(window >>> 0, 4);
    req.writeUInt32LE(0x0000_0800, 8); // CWEventMask
    req.writeUInt32LE(eventMask >>> 0, 12);
    return req;
};

export const sendClientMessageRequest = (
    destination: number,
    eventMask: number,
    targetWindow: number,
    typeAtom: number,
    data32: readonly [number, number, number, number, number],
): Buffer => {
    const req = Buffer.alloc(44);
    req[0] = 25; // SendEvent
    req[1] = 0; // propagate = false
    req.writeUInt16LE(11, 2);
    req.writeUInt32LE(destination >>> 0, 4);
    req.writeUInt32LE(eventMask >>> 0, 8);
    // 32-byte ClientMessage event
    req[12] = 33; // ClientMessage
    req[13] = 32; // format = 32-bit
    req.writeUInt32LE(targetWindow >>> 0, 16);
    req.writeUInt32LE(typeAtom >>> 0, 20);
    req.writeUInt32LE(data32[0] >>> 0, 24);
    req.writeUInt32LE(data32[1] >>> 0, 28);
    req.writeUInt32LE(data32[2] >>> 0, 32);
    req.writeUInt32LE(data32[3] >>> 0, 36);
    req.writeUInt32LE(data32[4] >>> 0, 40);
    return req;
};

export const randrQueryVersionRequest = (randrMajor: number, major: number, minor: number): Buffer => {
    const req = Buffer.alloc(12);
    req[0] = randrMajor;
    req[1] = 0; // RRQueryVersion
    req.writeUInt16LE(3, 2);
    req.writeUInt32LE(major >>> 0, 4);
    req.writeUInt32LE(minor >>> 0, 8);
    return req;
};

export const randrGetMonitorsRequest = (randrMajor: number, window: number, getActive = true): Buffer => {
    const req = Buffer.alloc(12);
    req[0] = randrMajor;
    req[1] = 42; // RRGetMonitors (RandR 1.5)
    req.writeUInt16LE(3, 2);
    req.writeUInt32LE(window >>> 0, 4);
    req[8] = getActive ? 1 : 0;
    return req;
};

export const queryExtensionRequest = (name: string): Buffer => {
    const encoded = Buffer.from(name, "ascii");
    const length = 8 + encoded.length + pad4(encoded.length);
    const req = Buffer.alloc(length);
    req[0] = 98;
    req.writeUInt16LE(length / 4, 2);
    req.writeUInt16LE(encoded.length, 4);
    encoded.copy(req, 8);
    return req;
};

export const getGeometryRequest = (drawable: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = 14;
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(drawable >>> 0, 4);
    return req;
};

// Four-byte round-trip request used as an XSync barrier so prior fire-and-forget requests have executed on the server.
export const getInputFocusRequest = (): Buffer => {
    const req = Buffer.alloc(4);
    req[0] = 43;
    req.writeUInt16LE(1, 2);
    return req;
};

export const queryPointerRequest = (window: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = 38; // QueryPointer
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(window >>> 0, 4);
    return req;
};

// Buttons 1 to 3; the wheel is 4 and 5.
const BUTTONS_MASK = 0x0700;

/** Whether the left, middle or right button is down, whichever mouse or program it belongs to. */
export const parseButtonHeld = (reply: Buffer): boolean => (reply.readUInt16LE(24) & BUTTONS_MASK) !== 0;

/** What a client says it speaks before it may ask for XInput's events; from 2.1 on they come while another program grabs the pointer. */
export const xinputQueryVersionRequest = (xinputMajor: number, major: number, minor: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = xinputMajor;
    req[1] = 47; // XIQueryVersion
    req.writeUInt16LE(2, 2);
    req.writeUInt16LE(major, 4);
    req.writeUInt16LE(minor, 6);
    return req;
};

/** XInput's word that a button of any mouse was let go of. */
export const XINPUT_RAW_BUTTON_RELEASE = 16;
const XINPUT_ALL_MASTER_DEVICES = 1;

/** Has that word sent to this connection, wherever the pointer is, or no longer. */
export const xinputHearReleasesRequest = (xinputMajor: number, root: number, hear: boolean): Buffer => {
    const req = Buffer.alloc(20);
    req[0] = xinputMajor;
    req[1] = 46; // XISelectEvents
    req.writeUInt16LE(5, 2);
    req.writeUInt32LE(root >>> 0, 4);
    req.writeUInt16LE(1, 8); // one mask
    req.writeUInt16LE(XINPUT_ALL_MASTER_DEVICES, 12);
    req.writeUInt16LE(1, 14); // of four bytes
    req.writeUInt32LE(hear ? 1 << XINPUT_RAW_BUTTON_RELEASE : 0, 16);
    return req;
};

export const getImageRequest = (drawable: number, x: number, y: number, width: number, height: number): Buffer => {
    const req = Buffer.alloc(20);
    req[0] = 73;
    req[1] = 2; // ZPixmap
    req.writeUInt16LE(5, 2);
    req.writeUInt32LE(drawable >>> 0, 4);
    req.writeInt16LE(x, 8);
    req.writeInt16LE(y, 10);
    req.writeUInt16LE(width, 12);
    req.writeUInt16LE(height, 14);
    req.writeUInt32LE(0xffff_ffff, 16);
    return req;
};

/** `delayMs` is waited out by the server itself before it does this, with everything this connection asked after it. */
export const fakeInputRequest = (xtestMajor: number, kind: number, detail: number, root: number, x: number, y: number, delayMs = 0): Buffer => {
    const req = Buffer.alloc(36);
    req[0] = xtestMajor;
    req[1] = 2; // XTestFakeInput
    req.writeUInt16LE(9, 2);
    req[4] = kind;
    req[5] = detail;
    req.writeUInt32LE(delayMs >>> 0, 8);
    req.writeUInt32LE(root >>> 0, 12);
    req.writeInt16LE(x, 24);
    req.writeInt16LE(y, 26);
    return req;
};

export const getModifierMappingRequest = (): Buffer => {
    const req = Buffer.alloc(4);
    req[0] = 119; // GetModifierMapping
    req.writeUInt16LE(1, 2);
    return req;
};

// The eight modifiers in the protocol's order: Shift, Lock, Control, Mod1 to Mod5. Alt is Mod1 and Super Mod4 on every
// keyboard XKB makes.
const MODIFIER_ROW = { shift: 0, ctrl: 2, alt: 3, super: 6 } satisfies Record<Modifier, number>;

/** The keycode that is each modifier on this server's keyboard; 0 for one it has no key for. */
export const parseModifierMapping = (head: Buffer, body: Buffer): Readonly<Record<Modifier, number>> => {
    const each = head[1] ?? 0;
    const first = (row: number): number => body.subarray(row * each, (row + 1) * each).find((code) => code !== 0) ?? 0;
    return { shift: first(MODIFIER_ROW.shift), ctrl: first(MODIFIER_ROW.ctrl), alt: first(MODIFIER_ROW.alt), super: first(MODIFIER_ROW.super) };
};

export const damageQueryVersionRequest = (damageMajor: number, major: number, minor: number): Buffer => {
    const req = Buffer.alloc(12);
    req[0] = damageMajor;
    req[1] = 0; // DamageQueryVersion
    req.writeUInt16LE(3, 2);
    req.writeUInt32LE(major >>> 0, 4);
    req.writeUInt32LE(minor >>> 0, 8);
    return req;
};

export const damageCreateRequest = (damageMajor: number, damageId: number, drawable: number, level: number = DAMAGE_REPORT_RAW_RECTANGLES): Buffer => {
    const req = Buffer.alloc(16);
    req[0] = damageMajor;
    req[1] = 1; // DamageCreate
    req.writeUInt16LE(4, 2);
    req.writeUInt32LE(damageId >>> 0, 4);
    req.writeUInt32LE(drawable >>> 0, 8);
    req[12] = level;
    return req;
};

export const damageDestroyRequest = (damageMajor: number, damageId: number): Buffer => {
    const req = Buffer.alloc(8);
    req[0] = damageMajor;
    req[1] = 2; // DamageDestroy
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(damageId >>> 0, 4);
    return req;
};

// --- Replies and events ------------------------------------------------------------------------------------------------

export interface ExtensionInfo {
    readonly present: boolean;
    readonly major: number;
    readonly firstEvent: number;
}

export const parseExtensionReply = (reply: Buffer): ExtensionInfo => ({
    present: (reply[8] ?? 0) !== 0,
    major: reply[9] ?? 0,
    firstEvent: reply[10] ?? 0,
});

/** Which extension sent a generic event, by its opcode, and which of its events it is. */
export const parseGenericEvent = (packet: Buffer): { readonly extension: number; readonly kind: number } => ({ extension: packet[1] ?? 0, kind: packet.readUInt16LE(8) });

export const parseGeometryReply = (reply: Buffer): Rect => ({
    x: reply.readInt16LE(12),
    y: reply.readInt16LE(14),
    width: reply.readUInt16LE(16),
    height: reply.readUInt16LE(18),
});

export const parseInternAtomReply = (reply: Buffer): number => reply.readUInt32LE(8);

export const parseGetAtomNameReply = (head: Buffer, body: Buffer): string => {
    const len = Math.min(head.readUInt16LE(8), body.length);
    return body.toString("utf8", 0, len);
};

export interface PropertyReply {
    readonly format: number;
    readonly type: number;
    readonly valueLen: number;
    readonly value: Buffer;
}

export const parseGetPropertyReply = (head: Buffer, body: Buffer): PropertyReply => {
    const format = head[1] ?? 0;
    const type = head.readUInt32LE(8);
    const valueLen = head.readUInt32LE(16);
    const byteLen = format === 0 ? 0 : Math.min(body.length, valueLen * (format / 8));
    return { format, type, valueLen, value: body.subarray(0, byteLen) };
};

export const parsePropertyU32List = (prop: PropertyReply): number[] => {
    if (prop.type === 0 || prop.format !== 32) {
        return [];
    }
    const count = Math.floor(prop.value.length / 4);
    const out: number[] = [];
    for (let i = 0; i < count; i += 1) {
        out.push(prop.value.readUInt32LE(i * 4));
    }
    return out;
};

export interface TranslatedCoordinates {
    readonly sameScreen: boolean;
    readonly x: number;
    readonly y: number;
}

export const parseTranslateCoordinatesReply = (reply: Buffer): TranslatedCoordinates => ({
    sameScreen: (reply[1] ?? 0) !== 0,
    x: reply.readInt16LE(12),
    y: reply.readInt16LE(14),
});

export interface RandrVersion {
    readonly major: number;
    readonly minor: number;
}

export const parseRandrVersionReply = (reply: Buffer): RandrVersion => ({
    major: reply.readUInt32LE(8),
    minor: reply.readUInt32LE(12),
});

export interface RandrMonitorInfo {
    readonly nameAtom: number;
    readonly primary: boolean;
    readonly bounds: Rect;
}

export const parseRandrMonitorsReply = (head: Buffer, body: Buffer): RandrMonitorInfo[] => {
    const count = head.readUInt32LE(12);
    const monitors: RandrMonitorInfo[] = [];
    let at = 0;
    for (let i = 0; i < count && at + 24 <= body.length; i += 1) {
        const nameAtom = body.readUInt32LE(at);
        const primary = (body[at + 4] ?? 0) !== 0;
        const nOutputs = body.readUInt16LE(at + 6);
        const x = body.readInt16LE(at + 8);
        const y = body.readInt16LE(at + 10);
        const width = body.readUInt16LE(at + 12);
        const height = body.readUInt16LE(at + 14);
        at += 24 + nOutputs * 4;
        if (width > 0 && height > 0) {
            monitors.push({ nameAtom, primary, bounds: { x, y, width, height } });
        }
    }
    return monitors;
};

export interface PropertyNotifyEvent {
    readonly window: number;
    readonly atom: number;
    readonly deleted: boolean;
}

export const parsePropertyNotifyEvent = (packet: Buffer): PropertyNotifyEvent => ({
    window: packet.readUInt32LE(4),
    atom: packet.readUInt32LE(8),
    deleted: (packet[16] ?? 0) === 1,
});

// ICCCM WM_CLASS is `instance\0Class\0`; the second string is the application class.
export const parseWmClass = (value: Buffer): string => {
    if (value.length === 0) {
        return "unknown";
    }
    const firstNull = value.indexOf(0);
    if (firstNull < 0) {
        return value.toString("latin1") || "unknown";
    }
    const secondStart = firstNull + 1;
    const secondNull = value.indexOf(0, secondStart);
    const cls = value.toString("latin1", secondStart, secondNull < 0 ? value.length : secondNull);
    if (cls !== "") {
        return cls;
    }
    const instance = value.toString("latin1", 0, firstNull);
    return instance || "unknown";
};

export interface X11ErrorPacket {
    readonly code: number;
    readonly seq: number;
    readonly value: number;
    readonly minor: number;
    readonly major: number;
}

export const parseErrorPacket = (packet: Buffer): X11ErrorPacket => ({
    code: packet[1] ?? 0,
    seq: packet.readUInt16LE(2),
    value: packet.readUInt32LE(4),
    minor: packet.readUInt16LE(8),
    major: packet[10] ?? 0,
});

export interface DamageEvent {
    readonly drawable: number;
    readonly damage: number;
    readonly area: Rect;
}

export const parseDamageEvent = (packet: Buffer): DamageEvent => ({
    drawable: packet.readUInt32LE(4),
    damage: packet.readUInt32LE(8),
    area: {
        x: packet.readInt16LE(16),
        y: packet.readInt16LE(18),
        width: packet.readUInt16LE(20),
        height: packet.readUInt16LE(22),
    },
});

export const rectsIntersect = (a: Rect, b: Rect): boolean =>
    a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

// --- Pixel decoding ----------------------------------------------------------------------------------------------------

interface ChannelShift {
    readonly shift: number;
    readonly mask: number;
    readonly span: number;
}

const channelOf = (mask: number): ChannelShift => {
    if (mask === 0) {
        return { shift: 0, mask: 0, span: 1 };
    }
    let bits = mask >>> 0;
    let shift = 0;
    while ((bits & 1) === 0) {
        bits >>>= 1;
        shift += 1;
    }
    return { shift, mask: mask >>> 0, span: bits };
};

const scaleChannel = (pixel: number, channel: ChannelShift): number => {
    if (channel.mask === 0) {
        return 0;
    }
    const raw = (pixel & channel.mask) >>> channel.shift;
    return channel.span === 255 ? raw : Math.round((raw * 255) / channel.span);
};

const readPixel = (raw: Buffer, at: number, bytes: number, lsbFirst: boolean): number => {
    if (bytes === 4) {
        return lsbFirst ? raw.readUInt32LE(at) : raw.readUInt32BE(at);
    }
    if (bytes === 2) {
        return lsbFirst ? raw.readUInt16LE(at) : raw.readUInt16BE(at);
    }
    const b0 = raw[at] ?? 0;
    const b1 = raw[at + 1] ?? 0;
    const b2 = raw[at + 2] ?? 0;
    return lsbFirst ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
};

export const isFastBgrxFormat = (format: VisualFormat): boolean =>
    format.bitsPerPixel === 32 &&
    format.lsbFirst &&
    format.redMask === 0xff0000 &&
    format.greenMask === 0x00ff00 &&
    format.blueMask === 0x0000ff;

// Decodes a ZPixmap GetImage body into packed 8-bit RGB Pixels. Returns undefined for unsupported pixel layouts.
export const decodeImagePixels = (raw: Buffer, width: number, height: number, format: VisualFormat): Pixels | undefined => {
    const { bitsPerPixel, scanlinePad, lsbFirst, redMask, greenMask, blueMask } = format;
    if (width <= 0 || height <= 0 || (bitsPerPixel !== 16 && bitsPerPixel !== 24 && bitsPerPixel !== 32)) {
        return undefined;
    }
    const padBits = scanlinePad === 8 || scanlinePad === 16 || scanlinePad === 32 ? scanlinePad : 32;
    const rowStride = Math.ceil((width * bitsPerPixel) / padBits) * (padBits / 8);
    if (raw.length < rowStride * height) {
        return undefined;
    }
    // Standard 32-bit little-endian BGRX (Xvfb, Xorg, XWayland on x64/arm64): unrolled 4-pixel conversion.
    if (isFastBgrxFormat(format)) {
        return bgrxToRgb(raw, 0, rowStride, width, height);
    }
    const out = new Uint8Array(width * height * 3);
    const bytes = bitsPerPixel / 8;
    const red = channelOf(redMask);
    const green = channelOf(greenMask);
    const blue = channelOf(blueMask);
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * rowStride;
        const dstRow = y * width * 3;
        for (let x = 0; x < width; x += 1) {
            const pixel = readPixel(raw, rowStart + x * bytes, bytes, lsbFirst);
            const dst = dstRow + x * 3;
            out[dst] = scaleChannel(pixel, red);
            out[dst + 1] = scaleChannel(pixel, green);
            out[dst + 2] = scaleChannel(pixel, blue);
        }
    }
    return { width, height, data: out };
};
