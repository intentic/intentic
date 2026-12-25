import {
    KEYRING_NATIVE_HOST,
    KeyringNativeRequestSchema,
    KeyringNativeResponseSchema,
    type KeyringNativeRequest,
    type KeyringNativeResponse,
} from "@intentic/sandbox-contract/webext";

// One native-messaging port to `intentic-keyring native-host`: lazy connect, idle disconnect, correlated requests.
// Each port is a host process of its own, so what its hello answered it understands (`features`) holds for that port
// alone, and is forgotten with it.

const IDLE_MS = 60_000;
const TIMEOUT_DEFAULT_MS = 10_000;
const TIMEOUT_FILL_MS = 150_000;

export interface NativePortLike {
    postMessage(message: unknown): void;
    onMessage: { addListener(cb: (message: unknown) => void): void; removeListener(cb: (message: unknown) => void): void };
    onDisconnect: { addListener(cb: () => void): void; removeListener(cb: () => void): void };
    disconnect(): void;
}

export type ConnectNative = (host: string) => NativePortLike;

interface Pending {
    readonly resolve: (response: KeyringNativeResponse) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

let port: NativePortLike | undefined;
// What the host on the open port listed on its last hello; undefined before any hello on it.
let features: readonly string[] | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<string, Pending>();
let connectNativeFn: ConnectNative = (host) => chrome.runtime.connectNative(host) as unknown as NativePortLike;

const bumpIdle = (): void => {
    if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(() => {
        // A fill the person is still being asked about would lose its answer with the port.
        if (pending.size > 0) {
            bumpIdle();
        } else {
            closeNativePort();
        }
    }, IDLE_MS);
};

const onPortMessage = (raw: unknown): void => {
    const parsed = KeyringNativeResponseSchema.safeParse(raw);
    if (!parsed.success) {
        return;
    }
    const msg = parsed.data;
    if (msg.type === "hello") {
        // A host from before features (keyring 1.444) lists none, in its answer and in its refusals alike.
        features = msg.features ?? [];
    }
    const wait = pending.get(msg.id);
    if (wait === undefined) {
        return;
    }
    clearTimeout(wait.timer);
    pending.delete(msg.id);
    wait.resolve(msg);
    bumpIdle();
};

/** Whether the last disconnect looked like a missing host manifest. */
const nativeHostMissing = (): boolean => {
    const err = chrome.runtime.lastError?.message ?? "";
    return /native host|not found|specified native messaging host/i.test(err);
};

/** The browser found no native host by this name: the desktop app is not installed, or did not register it for this browser. */
export class NativeHostMissing extends Error {
    constructor(message: string) {
        super(message);
        this.name = "NativeHostMissing";
    }
}

const onPortDisconnect = (): void => {
    port = undefined;
    features = undefined;
    if (pending.size === 0) {
        return;
    }
    // Read here, in the disconnect's own callback: Chrome clears lastError once it returns.
    const missing = nativeHostMissing();
    const message = chrome.runtime.lastError?.message ?? "Native host disconnected";
    for (const [id, wait] of pending) {
        clearTimeout(wait.timer);
        wait.reject(missing ? new NativeHostMissing(message) : new Error(message));
        pending.delete(id);
    }
};

export const closeNativePort = (): void => {
    if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
    }
    if (port !== undefined) {
        port.disconnect();
        port = undefined;
    }
    features = undefined;
};

/** What the host on the open port understands beyond the first messages (KEYRING_NATIVE_BROWSER_STATUS); undefined until a hello on it was answered. */
export const nativeHostFeatures = (): readonly string[] | undefined => (port === undefined ? undefined : features);

export const setConnectNativeForTests = (fn: ConnectNative | undefined): void => {
    connectNativeFn = fn ?? ((host) => chrome.runtime.connectNative(host) as unknown as NativePortLike);
};

const ensurePort = (): NativePortLike => {
    if (port !== undefined) {
        return port;
    }
    const next = connectNativeFn(KEYRING_NATIVE_HOST);
    port = next;
    next.onMessage.addListener(onPortMessage);
    next.onDisconnect.addListener(onPortDisconnect);
    bumpIdle();
    return next;
};

type WithoutId<T> = T extends { readonly id: string } ? Omit<T, "id"> : never;

export const nativeRequest = async (body: WithoutId<KeyringNativeRequest>): Promise<KeyringNativeResponse> => {
    const id = crypto.randomUUID().slice(0, 32);
    const request = KeyringNativeRequestSchema.parse({ ...body, id });
    const timeoutMs = request.type === "fill" ? TIMEOUT_FILL_MS : TIMEOUT_DEFAULT_MS;
    const p = ensurePort();
    return await new Promise<KeyringNativeResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Native host did not answer in ${timeoutMs / 1000}s`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a native-messaging port's postMessage takes no target origin; the rule is about window.postMessage
        p.postMessage(request);
        bumpIdle();
    });
};
