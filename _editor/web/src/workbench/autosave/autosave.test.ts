import { resetSandboxScope } from "@intentic/extension-api";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { autosave, autosaveOf, flushAutosave, forgetAutosave, forgetAutosaves } from "./autosave";

// The one waiting write the settings panels share: it waits per key, outlives whoever asked for it, never races a write
// for the same thing, says what the last write came to until the next change, and is sent when the page goes.

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    forgetAutosaves();
    jest.useRealTimers();
});

// A write the test answers by hand, so what is on its way can be held there.
const heldWrite = () => {
    const sent: string[] = [];
    const answers: { resolve: () => void; reject: (error: unknown) => void }[] = [];
    const write = (value: string): Promise<void> => {
        sent.push(value);
        return new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
    };
    return { sent, write, answer: (at: number) => answers[at]! };
};

test(`a run of changes under one key is one write of the newest, and each key waits on its own`, async () => {
    const sent: string[] = [];
    const write = async (value: string): Promise<void> => void sent.push(value);

    autosave(`roles/work`, `a`, write, 400);
    await advanceTimersByTimeAsync(300);
    autosave(`roles/work`, `b`, write, 400);
    autosave(`roles/home`, `x`, write, 400);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `waiting` });
    await advanceTimersByTimeAsync(300);
    expect(sent).toEqual([]);

    await advanceTimersByTimeAsync(150);
    expect(sent).toEqual([`b`, `x`]);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

// The view that asked is gone (its scope stopped) and the write still goes: unmounting is not taking a change back.
test(`a change outlives the view it was made in`, async () => {
    const sent: string[] = [];
    const view = effectScope();
    view.run(() => autosave(`areas/support`, `folders`, async (value) => void sent.push(value), 400));
    view.stop();

    await advanceTimersByTimeAsync(400);
    expect(sent).toEqual([`folders`]);
});

test(`a flush asks for the write before it returns, and resolves once it has landed`, async () => {
    const { sent, write, answer } = heldWrite();
    autosave(`roles/work`, `a`, write, 400);

    let landed = false;
    const flushed = flushAutosave(`roles/work`).then(() => (landed = true));
    expect(sent).toEqual([`a`]);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `saving` });

    await advanceTimersByTimeAsync(0);
    expect(landed).toBe(false);
    answer(0).resolve();
    await flushed;
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

// The panels' old timers handed a second write to whatever would take it while the first was still on its way; the
// person's one was turned away outright. Here it waits for the first, and only the newest of what came meanwhile goes.
test(`a change made while the key's write is on its way waits for it, and only the newest is sent after`, async () => {
    const { sent, write, answer } = heldWrite();
    autosave(`access/ada`, `a`, write, 600);
    await advanceTimersByTimeAsync(600);
    expect(sent).toEqual([`a`]);

    autosave(`access/ada`, `b`, write, 600);
    autosave(`access/ada`, `c`, write, 600);
    await advanceTimersByTimeAsync(600);
    // Past its delay, but the first has not landed: nothing races it, and it is said to be waiting behind it.
    expect(sent).toEqual([`a`]);
    expect(autosaveOf(`access/ada`)).toEqual({ state: `waiting` });

    answer(0).resolve();
    await advanceTimersByTimeAsync(0);
    expect(sent).toEqual([`a`, `c`]);
    answer(1).resolve();
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`access/ada`)).toBeUndefined();
});

// A view opened again after the write was refused reads the refusal; the next change is the retry, and clears it.
test(`keeps a refusal under its key until the next change to it`, async () => {
    const { write, answer } = heldWrite();
    const refusal = new Error(`Write unavailable`);
    autosave(`roles/work`, `a`, write, 400);
    await advanceTimersByTimeAsync(400);
    answer(0).reject(refusal);
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `failed`, error: refusal });

    autosave(`roles/work`, `b`, write, 400);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `waiting` });
    await advanceTimersByTimeAsync(400);
    answer(1).resolve();
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

// Every write is the thing whole, so a newer change waiting behind a refused one carries what was refused.
test(`a refusal with a newer change already waiting is not said; the newer write answers for both`, async () => {
    const { sent, write, answer } = heldWrite();
    autosave(`roles/work`, `a`, write, 400);
    await advanceTimersByTimeAsync(400);
    autosave(`roles/work`, `b`, write, 400);
    answer(0).reject(new Error(`refused`));
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `waiting` });

    await advanceTimersByTimeAsync(400);
    expect(sent).toEqual([`a`, `b`]);
    answer(1).resolve();
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

// A write that landed over a change made elsewhere says which fields, as long as a refusal would; one made while it was
// on its way does not unsay it, and the next change after both have landed clears it.
test(`keeps the fields a write landed over until the key's next change`, async () => {
    const { write, answer } = heldWrite();
    const clashing = (value: string, clashed: (fields: readonly string[]) => void): Promise<void> => {
        clashed(value === `a` ? [`label`] : [`brief`, `label`]);
        return write(value);
    };
    autosave(`roles/work`, `a`, clashing, 400);
    await advanceTimersByTimeAsync(400);
    autosave(`roles/work`, `b`, clashing, 400);
    answer(0).resolve();
    await advanceTimersByTimeAsync(400);
    answer(1).resolve();
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `clashed`, fields: [`label`, `brief`] });

    autosave(`roles/work`, `c`, write, 400);
    expect(autosaveOf(`roles/work`)).toEqual({ state: `waiting` });
    await advanceTimersByTimeAsync(400);
    answer(2).resolve();
    await advanceTimersByTimeAsync(0);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

test(`sends whatever waits when the page goes`, async () => {
    const sent: string[] = [];
    const write = async (value: string): Promise<void> => void sent.push(value);
    autosave(`roles/work`, `a`, write, 400);
    autosave(`areas/support`, `b`, write, 400);

    window.dispatchEvent(new Event(`pagehide`));
    expect(sent).toEqual([`a`, `b`]);
    await advanceTimersByTimeAsync(400);
    expect(sent).toEqual([`a`, `b`]);
});

test(`a forgotten key sends nothing and says nothing`, async () => {
    const sent: string[] = [];
    autosave(`roles/work`, `a`, async (value) => void sent.push(value), 400);
    forgetAutosave(`roles/work`);

    await advanceTimersByTimeAsync(400);
    expect(sent).toEqual([]);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
});

// Its doors already point at the next sandbox when a switch is heard, so what waits for the one left is not sent there.
test(`a sandbox switch drops what waits instead of sending it to the sandbox switched to`, async () => {
    const { sent, write, answer } = heldWrite();
    autosave(`roles/work`, `a`, write, 400);
    await advanceTimersByTimeAsync(400);
    autosave(`roles/work`, `b`, write, 400);
    autosave(`roles/home`, `x`, write, 400);

    resetSandboxScope();
    await advanceTimersByTimeAsync(400);
    answer(0).resolve();
    await advanceTimersByTimeAsync(400);
    expect(sent).toEqual([`a`]);
    expect(autosaveOf(`roles/work`)).toBeUndefined();
    expect(autosaveOf(`roles/home`)).toBeUndefined();
});
