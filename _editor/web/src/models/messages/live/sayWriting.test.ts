import { S2S_TYPING_EVERY_MS } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { inSetup, provided } from "../../../testing/inSetup";
import { MESSAGES_API, type MessagesApi } from "../messagesApi";
import { useSayWriting } from "./sayWriting";

// A contact is told the reader is writing as they start and every few seconds they go on, not at every key, and once
// that they stopped. A message sent ends it over there by itself.

const writer = (tellTyping?: MessagesApi[`tellTyping`]) => {
    const told: [string, boolean][] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        tellTyping:
            tellTyping ??
            (async (contact, on) => {
                told.push([contact, on]);
            }),
    });
    const { result, stop } = inSetup(() => useSayWriting(`c-ada`), { provides: [provided(MESSAGES_API, api)] });
    return { ...result, told, close: stop };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    setDaemonRoutes(undefined);
});

it(`says it at the first key and again only every few seconds of writing`, () => {
    const { wrote, told, close } = writer();
    wrote(`H`);
    wrote(`He`);
    expect(told).toEqual([[`c-ada`, true]]);
    jest.advanceTimersByTime(S2S_TYPING_EVERY_MS - 1);
    wrote(`Hel`);
    expect(told).toHaveLength(1);
    jest.advanceTimersByTime(1);
    wrote(`Hell`);
    expect(told).toEqual([
        [`c-ada`, true],
        [`c-ada`, true],
    ]);
    close();
});

it(`says it stopped once: when the box is emptied, left, or untouched for a while`, () => {
    for (const end of [
        ({ wrote }: ReturnType<typeof writer>) => wrote(`  `),
        ({ stopped }: ReturnType<typeof writer>) => stopped(),
        ({ close }: ReturnType<typeof writer>) => close(),
        () => jest.advanceTimersByTime(60_000),
    ]) {
        const writing = writer();
        writing.wrote(`Hello`);
        end(writing);
        writing.stopped();
        writing.close();
        expect(writing.told).toEqual([
            [`c-ada`, true],
            [`c-ada`, false],
        ]);
    }
});

it(`says nothing of stopping when the message went, nor when nothing was written`, () => {
    const { wrote, sent, told, close } = writer();
    wrote(``);
    expect(told).toEqual([]);
    wrote(`Hello`);
    sent();
    jest.advanceTimersByTime(60_000);
    close();
    expect(told).toEqual([[`c-ada`, true]]);
});

it(`starts over with the next message, however soon it is begun`, () => {
    const { wrote, sent, told, close } = writer();
    wrote(`Hello`);
    sent();
    wrote(`And`);
    expect(told).toEqual([
        [`c-ada`, true],
        [`c-ada`, true],
    ]);
    close();
});

it(`never minds a contact that could not be told`, async () => {
    const { wrote, close } = writer(() => Promise.reject(new Error(`offline`)));
    expect(() => wrote(`Hello`)).not.toThrow();
    await Promise.resolve();
    close();
});

it(`asks nothing of a daemon from before typing, whether it serves its messages by hand or as procedures`, () => {
    for (const hello of [
        { routes: [`system.info`], raw: [`GET /s2s/threads`] },
        { routes: [`messages.threads`], raw: [`GET /s2s/identity`] },
    ]) {
        setDaemonRoutes(hello.routes, undefined, undefined, { rawRoutes: hello.raw });
        const { wrote, told, close } = writer();
        wrote(`Hello`);
        close();
        expect(told).toEqual([]);
    }
});
