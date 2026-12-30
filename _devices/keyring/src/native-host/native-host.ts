import { seal } from "@intentic/sandbox-contract/keyring-seal";
import { inboxOf } from "../seal.js";
import { KEYRING_NATIVE_BROWSER_STATUS, type KeyringNativeRequest, KeyringNativeRequestSchema, type KeyringNativeResponse } from "@intentic/sandbox-contract/schemas/keyring-native";
import type { KeyringOrigin } from "@intentic/sandbox-contract/schemas/keyring";
import { z } from "zod";
import { keyringPaths } from "../address.js";
import { askKeyring, KeyringUnavailable } from "../client.js";
import type { KeyringRequest, KeyringResponse, Refusal } from "../protocol.js";
import { type BrowserStatus, browserStatusPath, extensionStateOf, recordBrowserStatus } from "./browser-status.js";
import { encodeNativeMessage, NativeFrames } from "./framing.js";

// `intentic-keyring native-host`: what the browser starts when the Intentic extension connects to
// `dev.intentic.keyring` (Chrome's native messaging; the manifest intentic-machine writes names this command through a
// small launcher, and lets in only the extension's own origin). It turns the extension's messages
// (schemas/keyring-native.ts) into the keyring's pipe ops. A password captured on a page is sealed to the vault's inbox
// key here, before it reaches the pipe; a fill goes back only after the keyring's verified yes. The host itself decides
// nothing: it is a process of the person's user, and the pipe is no boundary against one.
//
// A hello's answer lists what this host understands beyond the first version of the messages (`features`); the
// extension sends a hello with how its browser stands (`capturing`) only to a host that listed it, since a host from
// before reads a hello strictly and refuses the fields. Given one, the host keeps it in browser-status.ts's file before
// it asks the keyring anything, so a browser's word lands even while Passwords is not running.

// What this host answers on every hello, in its refusals too.
const FEATURES = [KEYRING_NATIVE_BROWSER_STATUS];

export type Ask = <R extends KeyringRequest>(request: R) => Promise<KeyringResponse<R["op"]>>;

const pipeAsk: Ask = async (request) => await askKeyring({ address: keyringPaths().address }, request);

const site = (host: string): KeyringOrigin => ({ kind: "site", host: host.toLowerCase() });

const refusedAs = (request: KeyringNativeRequest, refusal: Refusal): KeyringNativeResponse => ({ type: request.type, id: request.id, ok: false, code: refusal.code, refusal: refusal.refusal });

type NativeOf<T extends KeyringNativeRequest["type"]> = Extract<KeyringNativeRequest, { type: T }>;

const hello = async (request: NativeOf<"hello">, ask: Ask): Promise<KeyringNativeResponse> => {
    const state = await ask({ op: "state" });
    return state.ok ? { type: "hello", id: request.id, ok: true, setUp: state.setUp, locked: state.state.locked, remember: state.state.remember?.browser ?? false, version: state.state.version } : refusedAs(request, state);
};

// The password sealed to the vault's inbox key here, before anything reaches the pipe.
const capture = async (request: NativeOf<"capture">, ask: Ask, now: () => number): Promise<KeyringNativeResponse> => {
    const state = await ask({ op: "state" });
    const inbox = state.ok ? inboxOf(state.state.keys) : undefined;
    if (inbox === undefined) {
        return refusedAs(request, { ok: false, code: "no-keyring", refusal: "Passwords is not set up on this computer." });
    }
    const at = now();
    const item: Extract<KeyringRequest, { op: "capture" }>["item"] = { origin: site(request.host), sealed: seal(inbox, request.password, { kind: "capture", via: request.browser, at }), source: "browser", via: request.browser, kind: "password", at };
    if (request.username !== undefined && request.username !== "") {
        item.username = request.username;
    }
    if (request.title !== undefined) {
        item.title = request.title;
    }
    if (request.failed === true) {
        item.failed = true;
    }
    const answer = await ask({ op: "capture", item });
    if (!answer.ok) {
        return refusedAs(request, answer);
    }
    const captured: Extract<KeyringNativeResponse, { type: "capture"; ok: true }> = { type: "capture", id: request.id, ok: true, outcome: answer.outcome, at };
    if (answer.name !== undefined) {
        captured.name = answer.name;
    }
    if (answer.title !== undefined) {
        captured.title = answer.title;
    }
    return captured;
};

const candidates = async (request: NativeOf<"candidates">, ask: Ask): Promise<KeyringNativeResponse> => {
    const answer = await ask({ op: "candidates", origin: site(request.host) });
    if (!answer.ok) {
        return refusedAs(request, answer);
    }
    const found: Extract<KeyringNativeResponse, { type: "candidates"; ok: true }> = { type: "candidates", id: request.id, ok: true, items: answer.matches };
    // Only when it is so: an extension from before does not know the field.
    if (answer.unasked === true) {
        found.unasked = true;
    }
    return found;
};

// A value goes back only after the keyring's verified yes, and only for an entry that serves this site.
const fill = async (request: NativeOf<"fill">, ask: Ask): Promise<KeyringNativeResponse> => {
    const answer = await ask({ op: "fill-value", origin: site(request.host), name: request.name });
    if (!answer.ok) {
        return refusedAs(request, answer);
    }
    const filled: Extract<KeyringNativeResponse, { type: "fill"; ok: true }> = { type: "fill", id: request.id, ok: true, password: answer.value };
    if (answer.username !== undefined) {
        filled.username = answer.username;
    }
    return filled;
};

const undo = async (request: NativeOf<"undo">, ask: Ask): Promise<KeyringNativeResponse> => {
    const answer = await ask({ op: "undo-capture", name: request.name, at: request.at });
    return answer.ok ? { type: "undo", id: request.id, ok: true } : refusedAs(request, answer);
};

// Adding a place to the never-save list lets nothing in, so it asks nobody.
const never = async (request: NativeOf<"never">, ask: Ask): Promise<KeyringNativeResponse> => {
    const settings = await ask({ op: "settings" });
    if (!settings.ok) {
        return refusedAs(request, settings);
    }
    const answer = await ask({ op: "set-settings", patch: { neverSave: [...settings.settings.neverSave, site(request.host)] } });
    return answer.ok ? { type: "never", id: request.id, ok: true } : refusedAs(request, answer);
};

/** One extension message answered through the keyring's pipe. */
export const answerNative = async (request: KeyringNativeRequest, ask: Ask, now: () => number = Date.now): Promise<KeyringNativeResponse> => {
    switch (request.type) {
        case "hello":
            return await hello(request, ask);
        case "capture":
            return await capture(request, ask, now);
        case "candidates":
            return await candidates(request, ask);
        case "fill":
            return await fill(request, ask);
        case "undo":
            return await undo(request, ask);
        case "never":
            return await never(request, ask);
    }
};

const NamedSchema = z.object({ id: z.string().min(1).max(64) });

// A message that does not parse is answered as a refusal under whatever id and type it named, when it named them.
const unreadable = (text: string): KeyringNativeResponse => {
    let id = "unknown";
    try {
        const named = NamedSchema.safeParse(JSON.parse(text));
        if (named.success) {
            id = named.data.id;
        }
    } catch {
        // a message that is not JSON names no id, and is answered under "unknown"
    }
    return { type: "hello", id, ok: false, code: "bad-grant", refusal: "Passwords did not understand that message." };
};

export interface NativeIo {
    readonly input: AsyncIterable<Buffer | string>;
    readonly write: (frame: Buffer) => void;
    readonly ask?: Ask;
    // Where each browser's word on saving is kept (browser-status.ts), and the clock its time comes from.
    readonly statusFile?: string;
    readonly now?: () => number;
}

// The browser's word on saving, kept before anything else is asked. A file that cannot be written loses only this
// word: the extension says it again at its next start or change, and the hello is answered either way.
const keepStatus = async (request: NativeOf<"hello">, path: string, now: () => number): Promise<void> => {
    const extension = extensionStateOf(request);
    if (extension === undefined) {
        return;
    }
    const status: BrowserStatus = { name: request.browser, extension, seenAt: now() };
    if (request.extension !== undefined) {
        status.version = request.extension;
    }
    await recordBrowserStatus(status, path).catch(
        // a status file this user cannot write costs the status line in Passwords, never the hello
        () => undefined,
    );
};

const withFeatures = (answer: KeyringNativeResponse): KeyringNativeResponse => (answer.type === "hello" ? { ...answer, features: FEATURES } : answer);

interface HostParts {
    readonly ask: Ask;
    readonly now: () => number;
    readonly statusFile: string;
}

// One message's text, answered: unreadable ones as a refusal under the id they named, a hello's status kept first.
const answerText = async (text: string, parts: HostParts): Promise<KeyringNativeResponse> => {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        return unreadable(text);
    }
    const parsed = KeyringNativeRequestSchema.safeParse(json);
    if (!parsed.success) {
        return unreadable(text);
    }
    if (parsed.data.type === "hello") {
        await keepStatus(parsed.data, parts.statusFile, parts.now);
    }
    try {
        return withFeatures(await answerNative(parsed.data, parts.ask, parts.now));
    } catch (error) {
        return withFeatures(refusedAs(parsed.data, { ok: false, code: "no-keyring", refusal: error instanceof KeyringUnavailable ? error.message : "Passwords could not be asked." }));
    }
};

/** Answers the browser's messages, one at a time, until it closes standard input. */
export const runNativeHost = async (io: NativeIo): Promise<number> => {
    const frames = new NativeFrames();
    const parts: HostParts = { ask: io.ask ?? pipeAsk, now: io.now ?? Date.now, statusFile: io.statusFile ?? browserStatusPath() };
    for await (const chunk of io.input) {
        for (const text of frames.push(Buffer.from(chunk))) {
            io.write(encodeNativeMessage(await answerText(text, parts)));
        }
    }
    return 0;
};
