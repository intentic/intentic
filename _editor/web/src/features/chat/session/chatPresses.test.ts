import { effectScope, ref } from "vue";
import { Conversation } from "../../../models/conversations/session/conversation";
import { forgetOperations, operationAt } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { moveHereKey, useMemoryPress, useMoveHere, useSealPress } from "./chatPresses";

const mount = <T>(setup: () => T) => {
    const scope = effectScope();
    return { view: scope.run(setup)!, leave: () => scope.stop() };
};

afterEach(() => {
    forgetOperations();
    useNotifications().dismissReceipt();
});

it(`holds Move here across a closed menu and reports a refusal while only the placement pill remains`, async () => {
    const chat = { conversationId: `away`, runner: ref<string | undefined>(`rog`) };
    const pending = Promise.withResolvers<void>();
    const move = jest.fn(() => pending.promise);
    const menu = () => useMoveHere(() => chat, move);
    const first = mount(menu);
    const sent = first.view.press();
    first.leave();
    expect(operationAt(moveHereKey(chat.conversationId))?.state).toBe(`running`);
    const back = mount(menu);
    expect(back.view.busy.value).toBe(true);
    expect(await back.view.press()).toBeUndefined();
    back.leave();
    pending.reject(new Error(`runner is busy`));
    await sent;
    expect(move).toHaveBeenCalledTimes(1);
    expect(useNotifications().receipt.value?.detail).toBe(`runner is busy`);
    const again = mount(menu);
    expect(again.view.failure.value?.detail).toBe(`runner is busy`);
    expect(chat.runner.value).toBe(`rog`);
    again.leave();
});

it(`finishes a move on the conversation that was pressed`, async () => {
    const chat = new Conversation(`first`);
    chat.runner.value = `rog`;
    const pending = Promise.withResolvers<void>();
    const menu = mount(() =>
        useMoveHere(
            () => chat,
            () => pending.promise,
        ),
    );
    const sent = menu.view.press();
    menu.leave();
    pending.resolve();
    await sent;
    expect(chat.runner.value).toBeUndefined();
});

it(`locks all seal controls for one chat, keeping a refusal on the requesting row across a remount`, async () => {
    const pending = Promise.withResolvers<void>();
    const seal = () => useSealPress(() => `private`);
    const first = mount(seal);
    const sent = first.view.press({ kind: `reply`, row: `reader`, reply: `day` }, `Failed`, () => pending.promise);
    first.leave();
    const back = mount(seal);
    expect(back.view.busy.value).toBe(true);
    const competing = jest.fn(async () => {});
    expect(await back.view.press({ kind: `set` }, `Failed`, competing)).toBeUndefined();
    expect(competing).not.toHaveBeenCalled();
    pending.reject(new Error(`not a reader`));
    await sent;
    expect(back.view.progress.value).toEqual({ kind: `reply`, row: `reader`, reply: `day` });
    expect(back.view.failure.value).toBe(`not a reader`);
    back.leave();
});

it(`holds Start fresh while Clear history runs and keeps its refusal on the home that asked`, async () => {
    const chat = new Conversation(`home`);
    const pending = Promise.withResolvers<string | undefined>();
    const start = jest.fn(async () => undefined);
    const memory = () => useMemoryPress(() => chat, { start, clear: () => pending.promise });
    const first = mount(memory);
    const sent = first.view.press(`clear`);
    first.leave();
    const back = mount(memory);
    expect(back.view.clearing.value).toBe(true);
    expect(await back.view.press(`start`)).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    pending.resolve(`wait for the turn`);
    await sent;
    expect(back.view.refusal.value).toBe(`wait for the turn`);
    back.leave();
});
