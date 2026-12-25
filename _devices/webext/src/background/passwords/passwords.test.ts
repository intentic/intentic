import { KEYRING_NATIVE_BROWSER_STATUS, type KeyringNativeResponse } from "@intentic/sandbox-contract/webext";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type FakeBrowser, installBrowser } from "../browser-testing.js";
import { ALL_SITES } from "../messages.js";
import { closeNativePort, type NativePortLike, setConnectNativeForTests } from "./native.js";
import {
    captureStatus,
    disablePasswordsInBrowser,
    enablePasswordsInBrowser,
    handlePasswordContentMessage,
    sayHello,
    syncPasswordContentScript,
} from "./passwords.js";
import { forgetAllSignInNames, rememberSignInName } from "./sign-in-steps.js";
import { store } from "../store.js";

// Saving sign-ins as the worker does it, against a fake browser and fake native hosts: one from before the browser's
// status (keyring 1.444, which reads a hello strictly and refuses a field it does not know) and one from after.

let browser: FakeBrowser;

interface FakeHost {
    // Every message the host was sent, in order.
    readonly got: Record<string, unknown>[];
    connects: number;
}

const HELLO_FIELDS = new Set(["type", "id", "browser"]);

// A host answering as `intentic-keyring native-host` does. `features: false` is keyring 1.444: no features, and a
// hello with any field beyond the first three refused as unreadable, under its id.
const installHost = (options: { readonly features: boolean; readonly remember?: boolean; readonly missing?: boolean }): FakeHost => {
    const host: FakeHost = { got: [], connects: 0 };
    setConnectNativeForTests(() => {
        host.connects += 1;
        const messages = new Set<(message: unknown) => void>();
        const drops = new Set<() => void>();
        const port: NativePortLike = {
            postMessage(raw) {
                // SAFETY: what native.ts posts is a parsed KeyringNativeRequest, an object with `type` and `id`.
                const message = raw as Record<string, unknown> & { type: string; id: string };
                host.got.push(message);
                queueMicrotask(() => {
                    if (options.missing === true) {
                        Object.assign(chrome.runtime, { lastError: { message: "Specified native messaging host not found." } });
                        for (const drop of drops) {
                            drop();
                        }
                        return;
                    }
                    const answer = (): KeyringNativeResponse => {
                        if (message.type === "hello") {
                            if (!options.features && Object.keys(message).some((key) => !HELLO_FIELDS.has(key))) {
                                return { type: "hello", id: message.id, ok: false, code: "bad-grant", refusal: "Passwords did not understand that message." };
                            }
                            const hello = { type: "hello", id: message.id, ok: true, setUp: true, locked: false, remember: options.remember ?? true, version: "1.466.0" } as const;
                            return options.features ? { ...hello, features: [KEYRING_NATIVE_BROWSER_STATUS] } : hello;
                        }
                        if (message.type === "capture") {
                            return { type: "capture", id: message.id, ok: true, outcome: "saved", name: "EXAMPLE_COM", at: 1 };
                        }
                        return { type: "candidates", id: message.id, ok: false, code: "unknown", refusal: "not in this test" };
                    };
                    const reply = answer();
                    for (const listener of messages) {
                        listener(reply);
                    }
                });
            },
            onMessage: { addListener: (cb) => messages.add(cb), removeListener: (cb) => messages.delete(cb) },
            onDisconnect: { addListener: (cb) => drops.add(cb), removeListener: (cb) => drops.delete(cb) },
            disconnect() {
                for (const drop of drops) {
                    drop();
                }
            },
        };
        return port;
    });
    return host;
};

const hellos = (host: FakeHost): Record<string, unknown>[] => host.got.filter((message) => message["type"] === "hello");

interface PrivacySetting {
    value: boolean;
    level: string;
}

// The browser's own "Save password?", as the optional `privacy` permission shows it.
const installPrivacy = (): PrivacySetting => {
    const setting: PrivacySetting = { value: true, level: "controllable_by_this_extension" };
    Object.assign(chrome, {
        privacy: {
            services: {
                passwordSavingEnabled: {
                    get: async () => ({ value: setting.value, levelOfControl: setting.level }),
                    set: async ({ value }: { value: boolean }) => {
                        setting.value = value;
                        setting.level = "controlled_by_this_extension";
                    },
                    clear: async () => {
                        setting.value = true;
                        setting.level = "controllable_by_this_extension";
                    },
                },
            },
        },
    });
    return setting;
};

beforeEach(() => {
    browser = installBrowser();
    closeNativePort();
    forgetAllSignInNames();
});

afterEach(() => {
    closeNativePort();
    setConnectNativeForTests(undefined);
});

describe("telling Passwords how this browser stands", () => {
    test("a host from before (keyring 1.444) is never sent a field it would refuse", async () => {
        const host = installHost({ features: false });
        const first = await sayHello();
        const again = await sayHello();
        expect(first).toMatchObject({ type: "hello", ok: true, remember: true });
        expect(again).toMatchObject({ type: "hello", ok: true });
        expect(hellos(host).map((hello) => Object.keys(hello).sort())).toEqual([
            ["browser", "id", "type"],
            ["browser", "id", "type"],
        ]);
    });

    test("a host that lists the feature hears the status on a second hello, then on every hello of that port", async () => {
        const host = installHost({ features: true });
        await sayHello();
        expect(hellos(host)).toHaveLength(2);
        expect(hellos(host)[0]).not.toHaveProperty("capturing");
        expect(hellos(host)[1]).toMatchObject({ capturing: false, off: false, extension: "0.1.0" });
        await sayHello();
        expect(hellos(host)).toHaveLength(3);
        expect(hellos(host)[2]).toMatchObject({ capturing: false });
    });

    test("a new port is a new host: its first hello is the plain one again", async () => {
        const host = installHost({ features: true });
        await sayHello();
        closeNativePort();
        await sayHello();
        expect(host.connects).toBe(2);
        expect(hellos(host).map((hello) => "capturing" in hello)).toEqual([false, true, false, true]);
    });

    test("capturing means switched on, every site held and the script registered", async () => {
        expect((await captureStatus()).capturing).toBe(false);
        await store.setPasswordsEnabled(true);
        expect(await syncPasswordContentScript()).toBe(true);
        expect(await captureStatus()).toMatchObject({ capturing: true, off: false });
        browser.withheld.add(ALL_SITES);
        expect((await captureStatus()).capturing).toBe(false);
        expect(await syncPasswordContentScript()).toBe(false);
        expect(browser.registered.size).toBe(0);
    });
});

describe("turning saving on and off", () => {
    test("one click: the script registered, Passwords told, and the browser's own Save password? held off", async () => {
        const host = installHost({ features: true });
        const privacy = installPrivacy();
        expect(await enablePasswordsInBrowser({ quietBrowser: true })).toEqual({ ok: true });
        expect(browser.registered.has("intentic-passwords")).toBe(true);
        expect(hellos(host).at(-1)).toMatchObject({ capturing: true });
        expect(privacy).toEqual({ value: false, level: "controlled_by_this_extension" });
        // Saving works: no page, no badge.
        expect(await store.passwordsNudge()).toBeUndefined();
    });

    test("the browser's own saving stays while Passwords is not remembering from browsers, and the person is told", async () => {
        installHost({ features: true, remember: false });
        const privacy = installPrivacy();
        const result = await enablePasswordsInBrowser({ quietBrowser: true });
        expect(result.ok).toBe(true);
        expect(result.ok && result.notice).toContain("not remembering from browsers");
        expect(privacy.value).toBe(true);
    });

    test("without the desktop app nothing stays on, and the person is told to install it", async () => {
        installHost({ features: true, missing: true });
        const privacy = installPrivacy();
        const result = await enablePasswordsInBrowser({ quietBrowser: true });
        expect(result).toEqual({ ok: false, message: expect.stringContaining("Install the Intentic desktop app") });
        expect(await store.passwordsEnabled()).toBe(false);
        expect(browser.registered.size).toBe(0);
        expect(privacy.value).toBe(true);
    });

    test("turning it off stops capture, gives the browser's own saving back, and Passwords hears it is off", async () => {
        const host = installHost({ features: true });
        const privacy = installPrivacy();
        await enablePasswordsInBrowser({ quietBrowser: true });
        await disablePasswordsInBrowser();
        expect(browser.registered.size).toBe(0);
        expect(privacy).toEqual({ value: true, level: "controllable_by_this_extension" });
        expect(hellos(host).at(-1)).toMatchObject({ capturing: false, off: true });
        expect(await store.passwordsTurnedOff()).toBe(true);
    });
});

// The browser's own saving belongs to a policy, another extension, or the person who turned it off themselves.
test.each([
    { value: true, level: "controlled_by_other_extensions" },
    { value: false, level: "controllable_by_this_extension" },
])("the browser's own saving is left as it was: $value, $level", async (before) => {
    installHost({ features: true });
    const privacy = Object.assign(installPrivacy(), before);
    await enablePasswordsInBrowser({ quietBrowser: before.value });
    await disablePasswordsInBrowser();
    expect(privacy).toEqual(before);
});

// The port closes after a quiet minute, which a fill the person is still being asked about must outlive.
test("a fill the person takes over a minute to allow still gets its answer", async () => {
    jest.useFakeTimers();
    try {
        let answer: ((message: unknown) => void) | undefined;
        let id: unknown;
        setConnectNativeForTests(() => ({
            postMessage: (message) => {
                // SAFETY: what native.ts posts is a parsed KeyringNativeRequest, which carries an id.
                ({ id } = message as { id: string });
            },
            onMessage: { addListener: (listener) => (answer = listener), removeListener: () => undefined },
            onDisconnect: { addListener: () => undefined, removeListener: () => undefined },
            // Chrome tells the side that closes a port nothing, and the port hears nothing more.
            disconnect: () => (answer = undefined),
        }));
        const filling = handlePasswordContentMessage({ type: "fill", name: "EXAMPLE_COM" }, { tab: { id: 7, incognito: false, url: "https://example.com/" } });
        await advanceTimersByTimeAsync(90_000);
        answer?.({ type: "fill", id, ok: false, code: "declined", refusal: "You said no." });
        await advanceTimersByTimeAsync(70_000);
        expect(await filling).toMatchObject({ refusal: "You said no." });
    } finally {
        jest.useRealTimers();
    }
});

describe("a sign-in in two steps", () => {
    const tab = (id: number, incognito = false) => ({ tab: { id, incognito, url: "https://accounts.example.com/signin/password" } });

    test("the first step's user name goes with the password page's capture, and is kept in no storage", async () => {
        const host = installHost({ features: true });
        await handlePasswordContentMessage({ type: "username", username: "person@example.com" }, tab(7));
        await handlePasswordContentMessage({ type: "capture", password: "hunter2" }, tab(7));
        expect(host.got.find((message) => message["type"] === "capture")).toMatchObject({ host: "accounts.example.com", username: "person@example.com" });
        const kept = JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]);
        expect(kept).not.toContain("person@example.com");
    });

    test("another tab, another site, or a private window gets none", async () => {
        const host = installHost({ features: true });
        rememberSignInName(7, "accounts.example.com", "person@example.com");
        await handlePasswordContentMessage({ type: "capture", password: "a" }, tab(8));
        await handlePasswordContentMessage({ type: "username", username: "private@example.com" }, tab(9, true));
        await handlePasswordContentMessage({ type: "capture", password: "b" }, tab(9));
        const captures = host.got.filter((message) => message["type"] === "capture");
        expect(captures.map((capture) => capture["username"])).toEqual([undefined, undefined]);
    });

    test("a user name the page holds wins over the first step's", async () => {
        const host = installHost({ features: true });
        rememberSignInName(7, "accounts.example.com", "first@example.com");
        await handlePasswordContentMessage({ type: "capture", username: "typed@example.com", password: "a" }, tab(7));
        expect(host.got.find((message) => message["type"] === "capture")).toMatchObject({ username: "typed@example.com" });
    });
});
