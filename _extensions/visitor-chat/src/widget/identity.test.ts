import "@intentic/testing/dom";
import { unstubAllGlobals } from "@intentic/testing/bun";
import {
    renderGoogleSignIn,
    resetConversation,
    storeCursor,
    storeDisplayName,
    storeSpoke,
    storedCursor,
    storedDisplayName,
    storedSpoke,
    visitorConversationId,
    visitorKey,
} from "./identity.js";

afterEach(() => {
    window.localStorage.clear();
    unstubAllGlobals();
    jest.restoreAllMocks();
});

test(`a visitor keeps one thread per chat across page loads, and "New chat" starts a fresh one that is owed nothing`, () => {
    const before = visitorConversationId(`support`);
    expect(visitorConversationId(`support`)).toBe(before);
    expect(visitorConversationId(`sales`)).not.toBe(before);
    const key = visitorKey(`support`);
    expect([visitorKey(`support`), key.length >= 16]).toEqual([key, true]);
    storeDisplayName(`support`, `Ada`);
    storeSpoke(`support`);
    storeCursor(`support`, 7);
    expect([storedSpoke(`support`), storedCursor(`support`)]).toEqual([true, 7]);

    const after = resetConversation(`support`);
    expect(after).not.toBe(before);
    expect(visitorConversationId(`support`)).toBe(after);
    expect(visitorKey(`support`)).not.toBe(key);
    // A cursor kept here would hide the new thread's first replies.
    expect([storedSpoke(`support`), storedCursor(`support`)]).toEqual([false, 0]);
    expect(storedDisplayName(`support`)).toBe(`Ada`);
});

test.each([`not a number`, `-5`])(`a stored cursor of %p reads as the start of the thread`, (stored) => {
    window.localStorage.setItem(`intentic.visitor-chat.support.cursor`, stored);
    expect(storedCursor(`support`)).toBe(0);
});

test(`a browser that refuses storage still chats: it just gets a fresh thread each time`, () => {
    for (const method of [`getItem`, `setItem`] as const) {
        jest.spyOn(Storage.prototype, method).mockImplementation(() => {
            throw new Error(`SecurityError`);
        });
    }
    expect(visitorConversationId(`support`)).toMatch(/^[0-9a-f-]{36}$/);
    expect(storedDisplayName(`support`)).toBeUndefined();
});

// Google's script (and Turnstile's, by the same loader) is fetched by the page; the test plays the network by firing the
// tag's own load and error events.
test(`a Google sign-in that failed to load is fetched again on the next try, not failed for the page's whole life`, async () => {
    const tags = (): HTMLScriptElement[] => [
        ...document.head.querySelectorAll<HTMLScriptElement>(`script[src="https://accounts.google.com/gsi/client"]`),
    ];
    try {
        const first = renderGoogleSignIn(document.createElement(`div`), `client-id`);
        await Promise.resolve();
        expect(tags()).toHaveLength(1);
        tags()[0]?.dispatchEvent(new Event(`error`));
        await expect(first).rejects.toThrow(`Google sign-in failed to load`);
        expect(tags()).toHaveLength(0);

        const second = renderGoogleSignIn(document.createElement(`div`), `client-id`);
        await Promise.resolve();
        expect(tags()).toHaveLength(1);
        const google = {
            accounts: {
                id: {
                    initialize: (options: { callback: (response: { credential: string }) => void }) => options.callback({ credential: `id-token` }),
                    renderButton: () => undefined,
                },
            },
        };
        Object.defineProperty(window, `google`, { value: google, configurable: true });
        tags()[0]?.dispatchEvent(new Event(`load`));
        expect(await second).toEqual({ idToken: `id-token` });
    } finally {
        for (const tag of tags()) {
            tag.remove();
        }
        Reflect.deleteProperty(window, `google`);
    }
});
