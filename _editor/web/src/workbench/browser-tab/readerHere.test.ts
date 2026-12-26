import "@intentic/testing/dom";
import { readerHere, readerIn, receiveReaderNote } from "./readerHere";

// A test page never has the focus, so the reader is here only as far as other windows say so.
describe(`whether the reader is in the app`, () => {
    it(`is while another window of the app says it has the focus, and stops when it lets go`, () => {
        expect(readerHere.value).toBe(false);
        receiveReaderNote({ kind: `focus`, id: `chat-window`, focused: true });
        expect(readerHere.value).toBe(true);
        receiveReaderNote({ kind: `focus`, id: `chat-window`, focused: false });
        expect(readerHere.value).toBe(false);
    });

    it(`waits for every window that claimed the focus to let go`, () => {
        receiveReaderNote({ kind: `focus`, id: `one`, focused: true });
        receiveReaderNote({ kind: `focus`, id: `two`, focused: true });
        receiveReaderNote({ kind: `focus`, id: `one`, focused: false });
        expect(readerHere.value).toBe(true);
        receiveReaderNote({ kind: `focus`, id: `two`, focused: false });
        expect(readerHere.value).toBe(false);
    });

    // Two tabs, a sandbox each: the reader in one has not seen what finished in the other.
    it(`is in the sandbox the window they are in shows, and moves with it`, () => {
        receiveReaderNote({ kind: `focus`, id: `tab`, focused: true, sandbox: `one` });
        expect([readerIn(`one`), readerIn(`two`)]).toEqual([true, false]);
        receiveReaderNote({ kind: `focus`, id: `tab`, focused: true, sandbox: `two` });
        expect([readerIn(`one`), readerIn(`two`)]).toEqual([false, true]);
        receiveReaderNote({ kind: `focus`, id: `tab`, focused: false });
        expect(readerIn(`two`)).toBe(false);
    });
});
