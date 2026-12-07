import "@intentic/testing/dom";
import { computed, ref } from "vue";
import { panelCommands, type PanelVerbs } from "./panelCommands";

// Pins the panel's command set: which verbs exist for which strip (split, the kills and Force quit only where the strip
// offers them), their default chords and focus gates, and what each does with the focused session or the selection.

const stage = (over: { split?: boolean; canKill?: boolean; selected?: string[]; forceQuit?: boolean } = {}) => {
    const activeName = ref<string | undefined>(`a`);
    const renamingName = ref<string | undefined>(undefined);
    const strip = {
        renamingName,
        beginRename: jest.fn((_name: string) => undefined),
        openCustomize: jest.fn((_name: string, _mode: `color` | `icon`) => undefined),
        joinSelected: jest.fn(),
        selectedNames: computed(() => over.selected ?? []),
        close: jest.fn((_names: string[]) => undefined),
        killable: computed(() => [`a`, `b`]),
        sweepInactive: jest.fn(),
        cycleTab: jest.fn((_delta: number) => undefined),
    };
    const forceQuit = jest.fn((_name: string) => undefined);
    const verbs: PanelVerbs = {
        activeName,
        ...strip,
        unsplit: jest.fn((_name: string) => undefined),
        splitTab: over.split === false ? undefined : jest.fn((_name: string) => undefined),
        forceQuit: over.forceQuit === false ? undefined : forceQuit,
        canKill: over.canKill ?? true,
    };
    const commands = panelCommands(verbs);
    const run = (id: string): void => void commands.find((entry) => entry.command === id)?.handler();
    return { activeName, renamingName, strip, verbs, commands, run, forceQuit };
};

describe(`the panel's commands`, () => {
    it(`registers every verb with its chord and focus gate`, () => {
        expect(stage().commands.map(({ command, keybinding, when }) => [command, keybinding, when])).toEqual([
            [`terminal.rename`, `F2`, `tabSurface == 'terminal'`],
            [`terminal.changeColor`, undefined, undefined],
            [`terminal.changeIcon`, undefined, undefined],
            [`terminal.join`, `Ctrl+Shift+G`, undefined],
            [`terminal.unsplit`, `Ctrl+Shift+U`, undefined],
            [`terminal.nextTab`, `Alt+PageDown`, `tabSurface == 'terminal'`],
            [`terminal.previousTab`, `Alt+PageUp`, `tabSurface == 'terminal'`],
            [`terminal.split`, `Ctrl+Shift+5`, `!isMac || tabSurface == 'terminal'`],
            [`terminal.kill`, `Ctrl+Shift+X`, `tabSurface == 'terminal'`],
            [`terminal.killAll`, `Ctrl+Shift+Backspace`, `tabSurface == 'terminal'`],
            [`terminal.killInactive`, undefined, undefined],
            [`terminal.forceQuit`, undefined, undefined],
        ]);
    });

    it(`registers no split, no kill and no Force quit where the strip offers none`, () => {
        const ids = stage({ split: false, canKill: false }).commands.map((entry) => entry.command);
        expect(ids.filter((id) => id === `terminal.split` || id.startsWith(`terminal.kill`) || id === `terminal.forceQuit`)).toEqual([]);
        expect(stage({ forceQuit: false }).commands.map((entry) => entry.command)).not.toContain(`terminal.forceQuit`);
    });

    it(`acts on the focused session, and on nothing while none is focused`, () => {
        const { activeName, strip, verbs, run } = stage();
        run(`terminal.changeIcon`);
        run(`terminal.unsplit`);
        activeName.value = undefined;
        run(`terminal.changeColor`);
        run(`terminal.split`);
        expect({ customized: strip.openCustomize.mock.calls, unsplit: (verbs.unsplit as ReturnType<typeof jest.fn>).mock.calls }).toEqual({
            customized: [[`a`, `icon`]],
            unsplit: [[`a`]],
        });
        expect(verbs.splitTab).not.toHaveBeenCalled();
    });

    it(`never restarts a rename already under way, since that would wipe the draft`, () => {
        const { renamingName, strip, run } = stage();
        renamingName.value = `b`;
        run(`terminal.rename`);
        renamingName.value = undefined;
        run(`terminal.rename`);
        expect(strip.beginRename.mock.calls).toEqual([[`a`]]);
    });

    it(`kills the selection first, else the focused session, and everything on kill-all`, () => {
        const selected = stage({ selected: [`b`, `c`] });
        selected.run(`terminal.kill`);
        const focused = stage();
        focused.run(`terminal.kill`);
        focused.run(`terminal.killAll`);
        expect([selected.strip.close.mock.calls, focused.strip.close.mock.calls]).toEqual([[[[`b`, `c`]]], [[[`a`]], [[`a`, `b`]]]]);
    });

    it(`force quits the focused session, and nothing while none is focused`, () => {
        const { activeName, forceQuit, run } = stage();
        run(`terminal.forceQuit`);
        activeName.value = undefined;
        run(`terminal.forceQuit`);
        expect(forceQuit.mock.calls).toEqual([[`a`]]);
    });

    it(`walks tabs both ways`, () => {
        const { strip, run } = stage();
        run(`terminal.nextTab`);
        run(`terminal.previousTab`);
        expect(strip.cycleTab.mock.calls).toEqual([[1], [-1]]);
    });
});
