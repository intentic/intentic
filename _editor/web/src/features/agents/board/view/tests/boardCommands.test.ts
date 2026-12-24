import "@intentic/testing/dom";
import { type App, createApp, h, ref, shallowRef } from "vue";
import { commandContext } from "../../../../../workbench/commands/contextKeys";
import { boundCommand, commands } from "../../../../../workbench/commands/useCommands";
import { useBoardCommands } from "../boardCommands";

const mounted: App[] = [];
afterEach(() => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
});

const boardOf = () => {
    const agents = {
        refresh: jest.fn(async () => undefined),
        loadArchived: jest.fn(async () => undefined),
        undoArchive: jest.fn(async () => undefined),
        undoable: shallowRef<readonly string[]>([]),
    };
    const focus = jest.fn((_select?: boolean) => undefined);
    const filterField = ref<{ focus: (select?: boolean) => void }>();
    const app = createApp({
        setup: () => {
            useBoardCommands({ agents, filterField });
            return () => h(`div`);
        },
    });
    app.mount(document.createElement(`div`));
    mounted.push(app);
    filterField.value = { focus };
    return { app, agents, focus };
};
const claimed = (): string[] => commands.value.map((entry) => entry.command).filter((command) => command.startsWith(`agents.`));
const undoChord = (): KeyboardEvent => new KeyboardEvent(`keydown`, { key: `z`, ctrlKey: true });

it(`claims undo only while there is an archive to undo, and hands its commands back on leaving`, async () => {
    const { app, agents, focus } = boardOf();
    expect(boundCommand(undoChord(), false)).toBeUndefined();
    agents.undoable.value = [`a1`];
    await boundCommand(undoChord(), false)?.handler();
    expect(agents.undoArchive).toHaveBeenCalledTimes(1);
    await commands.value.find((entry) => entry.command === `agents.filter`)?.handler();
    expect(focus.mock.calls).toEqual([[true]]);

    app.unmount();
    mounted.splice(0);
    expect(claimed()).toEqual([]);
    expect(commandContext(undoChord())[`agentsUndoable`]).toBeUndefined();
    boardOf();
    expect(claimed()).toEqual([`agents.undoArchive`, `agents.filter`]);
});
