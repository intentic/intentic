import { createHmac, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { SingleFlight, startPeriodic } from "@intentic/base/async";
import { isMissing } from "@intentic/base/errors";
import { join } from "node:path";
import { BROWSER_MEDIA_SOCKET_DIR, type BrowserViewServerMessage } from "@intentic/sandbox-contract/browser-wire";

/* What opens a window's media socket: a token the daemon mints and castd checks (castd's src/token.blood is the other
   half, with the test vector both are held to). `base64url(payload) + "." + base64url(HMAC-SHA256(key, payload))`, no
   padding, the payload the JSON `{"s":<session>,"exp":<ms>,"ro":<bool>,"iat":<ms>}` in that key order. castd checks it
   at the upgrade, and again when the viewer sends a fresher one on its open socket (browser-wire's `token`): a socket
   outlives its token by castd's grace at most, so the token is short-lived and the browser view socket hands out a
   fresh one before it lapses (handOutTokens). `iat` is when it was minted: castd refuses one minted before the daemon
   last dropped the window's viewers (castd.ts dropCastdViewers), so a token held by someone whose access went is dead.

   The key is one per container boot, random, in the cast directory beside the sockets: every castd is started with
   `--key-file` naming it, and a daemon that restarts reads the same file, so the castds it adopts still accept what it
   mints. Never logged, never sent anywhere. */

// The directory castd's sockets, the key and their bookkeeping live in: browser-wire's, where netd looks.
export const CAST_DIR = BROWSER_MEDIA_SOCKET_DIR;

const KEY_FILE = "key";

const KEY_BYTES = 32;

export interface MediaClaims {
    // castd's `--session`, the name in the media path.
    readonly session: string;
    // When the token stops opening sockets, in ms since the epoch.
    readonly expiresAt: number;
    // A viewer who may watch and not drive: castd ignores its input.
    readonly readOnly: boolean;
    // When it is minted, in ms since the epoch; left out of the payload when not given (castd's test vector has none).
    readonly issuedAt?: number | undefined;
}

// Mints a token over the claims, the payload written byte for byte as castd's own `sign` writes it.
export const mintMediaToken = (key: Uint8Array, claims: MediaClaims): string => {
    const fields = { s: claims.session, exp: Math.floor(claims.expiresAt), ro: claims.readOnly };
    const payload = Buffer.from(JSON.stringify(claims.issuedAt === undefined ? fields : { ...fields, iat: Math.floor(claims.issuedAt) }), "utf8");
    const mac = createHmac("sha256", key).update(payload).digest();
    return `${payload.toString("base64url")}.${mac.toString("base64url")}`;
};

// How long a token opens a media socket. Short, since a page that leaked one leaks a minute; long enough that a
// reconnect on a slow link lands inside it.
const TOKEN_TTL_MS = 60_000;
// A fresh token goes out this long before the last one lapses, so a viewer reconnecting at any moment holds one valid.
const REFRESH_BEFORE_MS = 15_000;

// A picture a viewer may be handed: its media path on the sandbox's address, and the castd serving it.
export interface Watched {
    readonly path: string;
    readonly castd: { readonly session: string; readonly onStarted: (listener: () => void) => () => void };
}

// The `media` message for a picture, with a token minted now under `key`.
export const mediaMessage = (
    { path, castd }: { readonly path: string; readonly castd: { readonly session: string } },
    key: Uint8Array,
    readOnly: boolean,
    now: number = Date.now(),
): BrowserViewServerMessage => {
    const expiresAt = now + TOKEN_TTL_MS;
    return { type: "media", path, token: mintMediaToken(key, { session: castd.session, expiresAt, readOnly, issuedAt: now }), expiresAt };
};

// A viewer's media tokens on its window's own socket.
export interface Tokens {
    // A fresh token now.
    readonly send: () => void;
    readonly stop: () => void;
}

// Hands a viewer its tokens: one now, a fresh one before each lapses, and one at once whenever castd starts again, since
// the viewer's media socket went with the last castd. `readOnly` is asked at each, for a viewer whose say changes.
export const handOutTokens = (picture: Watched, key: Uint8Array, say: (text: string) => void, readOnly: () => boolean): Tokens => {
    let stopped = false;
    const send = (): void => {
        if (!stopped) {
            say(JSON.stringify(mediaMessage(picture, key, readOnly())));
        }
    };
    send();
    // allow(product-polling): a lease. castd checks a token once, at the upgrade, and a viewer redialling after it lapsed needs a fresh one; the timer ends with the view (stop).
    const refresh = startPeriodic({ everyMs: TOKEN_TTL_MS - REFRESH_BEFORE_MS, run: send });
    const unlisten = picture.castd.onStarted(send);
    return {
        send,
        stop: () => {
            stopped = true;
            refresh.dispose();
            unlisten();
        },
    };
};

// The key and the file castd is started with (`--key-file`).
export interface MediaKey {
    readonly key: Buffer;
    readonly path: string;
}

// The key castd checks tokens with, made on first use: an existing file is this boot's (an earlier daemon life's,
// whose castds are still running) and is read, never replaced. The directory is the owner's alone, like netd's run
// directory it sits in. One reading at a time per directory: two that both found no file would each make a key.
const reading = new SingleFlight<string, MediaKey>();
export const ensureMediaKey = (dir: string = CAST_DIR): Promise<MediaKey> => reading.run(dir, () => readOrMakeKey(dir));

const readOrMakeKey = async (dir: string): Promise<MediaKey> => {
    const path = join(dir, KEY_FILE);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // No file yet is the first castd of this boot. Read, not asked about first, so nothing comes between the two.
    let existing: Buffer | undefined;
    try {
        existing = await readFile(path);
    } catch (error) {
        if (!isMissing(error)) {
            throw error;
        }
    }
    if (existing !== undefined && existing.length >= KEY_BYTES) {
        return { key: existing, path };
    }
    const key = randomBytes(KEY_BYTES);
    // `wx` would refuse a short file left by a crash mid-write; that file is no key anyone holds, so it is replaced.
    await writeFile(path, key, { mode: 0o600 });
    await chmod(path, 0o600);
    return { key, path };
};
