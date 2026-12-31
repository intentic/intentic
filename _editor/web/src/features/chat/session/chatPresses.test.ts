import { effectScope, ref } from "vue";
import { Conversation } from "../../../models/conversations/session/conversation";
import { forgetOperations } from "../../../workbench/operations/operations";
import { useMemoryPress, useMoveHere, useSealPress } from "./chatPresses";

// Presses on one chat that outlive the menu they were made in: held while they run, refused beside each other, and
// answered on the chat that was pressed. The ledger they run on is operations.ts's.
const scopes = [effectScope()];
const drawn = <T>(setup: () => T): T => {
    const scope = effectScope();
    scopes.push(scope);
    return scope.run(setup)!;
};
const leave = (): void => scopes.splice(0).forEach((scope) => scope.stop());

afterEach(() => {
    leave();
    forgetOperations();
});

it(`moves the chat that was pressed once, though the menu closed, and leaves it where it ran when refused`, async () => {
    const chat = { conversationId: `away`, runner: ref<string | undefined>(`rog`) };
    const [refused, moved] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const move = jest.fn().mockReturnValueOnce(refused.promise).mockReturnValueOnce(moved.promise);
    const menu = () => drawn(() => useMoveHere(() => chat, move));
    const first = menu().press();
    leave();
    const back = menu();
    expect([back.busy.value, await back.press(), move.mock.calls.length]).toEqual([true, undefined, 1]);
    refused.reject(new Error(`runner is busy`));
    await first;
    expect([back.failure.value?.detail, chat.runner.value]).toEqual([`runner is busy`, `rog`]);
    const second = back.press();
    leave();
    moved.resolve();
    await second;
    expect(chat.runner.value).toBeUndefined();
});

it(`locks every door to one chat's seal, keeping a refusal on the row that asked`, async () => {
    const pending = Promise.withResolvers<void>();
    const seal = () => drawn(() => useSealPress(() => `private`));
    const row = { kind: `reply`, row: `reader`, reply: `day` } as const;
    const sent = seal().press(row, `Failed`, () => pending.promise);
    leave();
    const back = seal();
    const competing = jest.fn(async () => undefined);
    await back.press({ kind: `set` }, `Failed`, competing);
    expect([back.busy.value, competing.mock.calls.length]).toEqual([true, 0]);
    pending.reject(new Error(`not a reader`));
    await sent;
    expect([back.progress.value, back.failure.value]).toEqual([row, `not a reader`]);
});

it(`holds Start fresh while Delete messages runs, and says why it was refused`, async () => {
    const pending = Promise.withResolvers<string | undefined>();
    const start = jest.fn(async () => undefined);
    const chat = drawn(() => useMemoryPress(() => new Conversation(`home`), { start, topic: start, clear: () => pending.promise }));
    const sent = chat.press(`clear`);
    await chat.press(`start`);
    expect([chat.running.value, start.mock.calls.length]).toEqual([`clear`, 0]);
    pending.resolve(`wait for the turn`);
    await sent;
    expect(chat.refusal.value).toBe(`wait for the turn`);
});
