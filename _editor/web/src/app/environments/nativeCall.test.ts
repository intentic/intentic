import "@intentic/testing/dom";

// A live call told to the app whose WebView holds it, and its Hang up back. Whether the page is the app's is read once per
// page, so the tab says so before the module is loaded.
sessionStorage.setItem(`intentic.embed`, `native`);
const { nativeHungUp, onNativeHangUp, tellNativeCall } = await import(`./nativeCall`);

// What the page posts to the app.
const posted = (): string[] => {
    const messages: string[] = [];
    window.intenticNative = { postMessage: (message) => void messages.push(message) };
    return messages;
};

beforeEach(() => {
    sessionStorage.removeItem(`intentic.embed.calls`);
    delete window.intenticNative;
});

it(`tells the app a call began, that its camera went off, and that it is over`, () => {
    sessionStorage.setItem(`intentic.embed.calls`, `app`);
    const messages = posted();
    tellNativeCall({ name: `Ada`, video: true });
    tellNativeCall({ name: `Ada`, video: false });
    tellNativeCall(undefined);
    expect(messages.map((message) => JSON.parse(message))).toEqual([
        { kind: `call`, name: `Ada`, video: true },
        { kind: `call`, name: `Ada`, video: false },
        { kind: `callEnded` },
    ]);
});

// It would be a message the app drops, but one from before calls is told nothing at all.
it(`tells an app build from before calls nothing`, () => {
    const messages = posted();
    tellNativeCall({ name: `Ada`, video: true });
    expect(messages).toEqual([]);
});

it(`hangs up whoever holds a call, and says when nobody does`, () => {
    expect(nativeHungUp()).toBe(false);
    const hangUp = jest.fn();
    const first = onNativeHangUp(hangUp);
    const second = onNativeHangUp(hangUp);
    first();
    expect(nativeHungUp()).toBe(true);
    expect(hangUp).toHaveBeenCalledTimes(1);
    second();
    expect(nativeHungUp()).toBe(false);
});
