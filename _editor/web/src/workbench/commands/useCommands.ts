import type { Disposable } from "@intentic/extension-api";
import type { Tip } from "@intentic/ui";
import { evaluateWhen, parseWhen, type WhenExpression } from "@intentic/base/when";
import { isTypingTarget } from "@intentic/ui/event-target";
import { isMacTextChord } from "@intentic/ui/keys";
import { onBeforeUnmount, onMounted, shallowRef, watch } from "vue";
import type { CommandVia } from "../../app/analyticsEvents/productWords";
import { categoryLabel } from "./categories";
import { commandContext } from "./contextKeys";
import { formatChord, isApplePlatform, matchesChord } from "./keybindings";
import { effectiveKeybinding } from "./useKeymap";

// Command registry: extensions (and builtins) register commands here, listed by the jump palette alongside every other
// kind of row (and alone under its `>` scope), and executable by id. A module-level singleton ref; every consumer reads
// the same reactive list.

export interface CommandRegistration {
    // "builtin" or the owning extension's id.
    readonly owner: string;
    readonly command: string;
    readonly title: string;
    // What the command acts on ("Terminal", "Sandbox", "Go to"), drawn ahead of the title and searched with it, so a
    // list this long reads as a handful of families. Omitted for a command that is its own family.
    readonly category?: string | undefined;
    readonly icon?: string | undefined;
    // Chord in keybindings.ts notation (e.g. "Mod+Shift+P"); undefined if reachable only from the palette.
    readonly keybinding?: string | undefined;
    // Gates the keybinding only: a contextKeys.ts condition; false leaves the keystroke to its current owner.
    readonly when?: string | undefined;
    readonly handler: (...args: unknown[]) => unknown;
}

// Registration plus its condition parsed once, here, not per keystroke; an unparseable condition throws at
// registration time.
export interface RegisteredCommand extends CommandRegistration {
    readonly gate: WhenExpression | undefined;
}

// allow(module-state): registrations an extension or a surface made, retired by whoever registered them
export const commands = shallowRef<readonly RegisteredCommand[]>([]);

// One spelling of a command for every surface that names it (palette row, keybindings row, search text), so a
// category can never be drawn one way here and another there. Read live: some titles are getters.
export const commandLabel = (entry: Pick<CommandRegistration, `category` | `title`>): string =>
    entry.category === undefined ? entry.title : `${categoryLabel(entry.category)}: ${entry.title}`;

export const registerCommand = (registration: CommandRegistration): Disposable => {
    if (commands.value.some((existing) => existing.command === registration.command)) {
        throw new Error(`command "${registration.command}" is already registered`);
    }
    // Descriptors, not a spread: some commands define `title` as a live getter (e.g. the chat pop-out).
    const entry = Object.defineProperties({} as RegisteredCommand, {
        ...Object.getOwnPropertyDescriptors(registration),
        gate: { value: registration.when === undefined ? undefined : parseWhen(registration.when), enumerable: true },
    });
    commands.value = [...commands.value, entry];
    return {
        dispose: (): void => {
            commands.value = commands.value.filter((existing) => existing !== entry);
        },
    };
};

/**
 * Keeps the commands `register` answers registered while the calling component is mounted: from onMounted rather than
 * setup, since the shell may discard an instance before it ever mounts, and let go on unmount so a remount (the
 * mobile/desktop crossover, HMR) finds their ids free. Given what they follow, they are made again whenever it changes.
 */
export const commandsWhileMounted = <Followed = undefined>(
    register: (followed: Followed) => readonly Disposable[],
    follow: () => Followed = () => undefined as Followed,
): void => {
    let held: readonly Disposable[] = [];
    const release = (): void => {
        for (const command of held) {
            command.dispose();
        }
        held = [];
    };
    onMounted(() => {
        watch(
            follow,
            (followed) => {
                // Let go first: a command made again is not refused as a duplicate of its own previous self.
                release();
                held = register(followed);
            },
            { immediate: true },
        );
    });
    onBeforeUnmount(release);
};

export const executeCommand = async (command: string, ...args: unknown[]): Promise<unknown> => {
    const found = commands.value.find((entry) => entry.command === command);
    if (found === undefined) {
        throw new Error(`no command "${command}" is registered`);
    }
    return await found.handler(...args);
};

/** What counts a command a person ran: analytics.ts `noteCommandRun`, which names it only in the product's words. */
export type CommandCount = (owner: string, command: string, via: CommandVia) => void;

// allow(module-state): the one count main.ts hands in at startup, before any surface runs a command
let count: CommandCount = () => undefined;

/** Hands in what counts a command run (main.ts); until then, and in a suite that hands in none, nothing is counted. */
export const countCommandRuns = (counter: CommandCount): void => {
    count = counter;
};

/** Counts a command a person ran by some other way than `runCommand`: a menu row that acts on the tab it was opened on. */
export const countCommandRun: CommandCount = (owner, command, via) => count(owner, command, via);

/**
 * A command a person asked for, from the palette or a key chord: counted by how, then run. A throwing command is its
 * owner's bug, contained to the console, never the surface that ran it. An extension's or an agent's own
 * `executeCommand` is not a person's choice and is not counted.
 */
export const runCommand = (entry: Pick<CommandRegistration, `owner` | `command`>, via: CommandVia): void => {
    count(entry.owner, entry.command, via);
    void Promise.resolve(executeCommand(entry.command)).catch((caught: unknown) => console.error(`command ${entry.command} failed`, caught));
};

// Command bound to a live keydown: matches the effective chord (remap ?? default), skips a closed `when` gate.
// Shared by the window dispatcher and terminal key-forwarding hook, so shell-owned chords can't drift. On a Mac, a chord
// the field under the caret answers itself (⌥↑ to the paragraph's start, ⌃K to kill the line, ⌘⌫ to delete it) is the
// field's whatever a command says: no `when` can forget it, and a person's own remap can't take it either.
export const boundCommand = (event: KeyboardEvent, isMac: boolean): RegisteredCommand | undefined => {
    if (isMac && isMacTextChord(event) && isTypingTarget(event.target)) {
        return undefined;
    }
    // Built once per keystroke: resolving the focused surface walks the DOM, costly to repeat per candidate.
    const context = commandContext(event);
    return commands.value.find((entry) => {
        if (entry.gate !== undefined && !evaluateWhen(entry.gate, context)) {
            return false;
        }
        const chord = effectiveKeybinding(entry.command, entry.keybinding);
        return chord !== undefined && matchesChord(chord, event, isMac);
    });
};

// Formatted shortcut for a command: effective chord (override ?? default) via the platform formatter, or undefined
// if unbound. Reads registry and keymap reactively; platform is read per call to stay import-safe outside a DOM.
export const commandShortcut = (command: string): string | undefined => {
    const entry = commands.value.find((candidate) => candidate.command === command);
    if (entry === undefined) {
        return undefined;
    }
    const chord = effectiveKeybinding(command, entry.keybinding);
    return chord === undefined ? undefined : formatChord(chord, isApplePlatform());
};

// Appends a command's shortcut to a label, e.g. "New terminal (Ctrl+Shift+`)", for tooltips/aria-labels that
// duplicate a command's action.
export const withShortcut = (text: string, command: string): string => {
    const shortcut = commandShortcut(command);
    return shortcut === undefined ? text : `${text} (${shortcut})`;
};

// The tooltip twin of withShortcut: the label as a pill with the shortcut drawn as a key cap, or the bare label.
export const tipWithShortcut = (title: string, command: string): string | Tip => {
    const keys = commandShortcut(command);
    return keys === undefined ? title : { title, keys };
};
