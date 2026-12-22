import { unstubbed } from "@intentic/testing";
import { inSetup, provided } from "../../../testing/inSetup";
import { forgetOperations } from "../../../workbench/operations/operations";
import { MESSAGES_API, type MessagesApi } from "../messagesApi";
import { useSaveFile } from "./messageSaves";

// Every place that saves a message's file presses the same run: once while it is out, and heard when it fails.

const saves = (file: MessagesApi[`file`]) =>
    inSetup(() => useSaveFile(() => `m1`), { provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, { file }))] });

afterEach(forgetOperations);

it(`reads a file once however often it is pressed while it is out, and says why it was not saved`, async () => {
    const out = Promise.withResolvers<Blob>();
    const file = jest.fn(() => out.promise);
    const { result, stop } = saves(file);
    const saving = result.save(`notes.md`);
    expect(await result.save(`notes.md`)).toBeUndefined();
    expect(result.saving(`notes.md`)).toBe(true);
    expect(result.saving(`other.md`)).toBe(false);
    expect(file).toHaveBeenCalledTimes(1);
    out.reject(new Error(`No longer kept`));
    await saving;
    expect(result.failure.value?.detail).toBe(`No longer kept`);
    expect(result.saving(`notes.md`)).toBe(false);
    stop();
});

it(`keeps a failure for a message drawn again after its conversation was left`, async () => {
    const out = Promise.withResolvers<Blob>();
    const left = saves(() => out.promise);
    const saving = left.result.save(`notes.md`);
    left.stop();
    out.reject(new Error(`No longer kept`));
    await saving;
    const back = saves(() => out.promise);
    expect(back.result.failure.value?.detail).toBe(`No longer kept`);
    back.stop();
});
