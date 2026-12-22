import { shallowRef } from "vue";
import type { TerminalClientMessage } from "@intentic/sandbox-contract/browser-wire";
import type { LocalTerminal, LocalTerminalsHost } from "../../app/environments/localHost";
import type { TerminalTab, TerminalTabsSource } from "../../features/terminal/useTerminal";
import { uuid } from "../../lib/uuid";
import type { TerminalDoor } from "../../models/terminal/terminalDoor";
import { UNDO_MS } from "../../models/terminal/terminalsQuery";

// THIS COMPUTER'S SHELLS AS THE TERMINAL PANEL'S TABS (docs/architecture/browser.md): the panel, its strip, its splits and
// its Undo are a sandbox's own, and only where a tab comes from differs. The app keeps the shells; what a tab here knows
// beyond its list is a name not listed yet, what each shell runs in front, and a close still waiting out its Undo.

export interface LocalTerminalSource extends TerminalTabsSource {
    readonly door: (tab: TerminalTab) => TerminalDoor;
}

const sourceOf = (host: LocalTerminalsHost, openLink: (address: string) => void): LocalTerminalSource => {
    // Named by the strip before the app has opened them; listed until it says so itself.
    const claimed = new Set<string>();
    // What each open socket last heard runs in front, which is newer than the list.
    const fronts = shallowRef<Readonly<Record<string, string | undefined>>>({});
    const closing = new Map<string, ReturnType<typeof setTimeout>>();

    const tabOf = ({ name, command }: Pick<LocalTerminal, `name` | `command`>): TerminalTab => {
        const front = name in fronts.value ? fronts.value[name] : command;
        const tab: TerminalTab = { name, kind: `shell`, running: true, activityAt: 0 };
        return front === undefined ? tab : { ...tab, command: front };
    };
    const forget = (name: string): void => {
        claimed.delete(name);
        const { [name]: _gone, ...rest } = fronts.value;
        fronts.value = rest;
    };
    const end = async (name: string): Promise<void> => {
        clearTimeout(closing.get(name));
        closing.delete(name);
        forget(name);
        try {
            await host.close(name);
        } catch (error) {
            console.error(`terminal ${name}: close failed`, error);
        }
    };

    return {
        list: async () => {
            const listed = await host.list();
            for (const { name } of listed) {
                claimed.delete(name);
            }
            return [...listed, ...[...claimed].map((name) => ({ name }))].map(tabOf);
        },
        create: () => {
            const name = `web-${uuid().slice(0, 8)}`;
            claimed.add(name);
            return name;
        },
        kill: end,
        // Its shell runs on till the Undo's time is up; the strip leaves it out meanwhile (closeLedger.ts).
        close: (name) => {
            clearTimeout(closing.get(name));
            closing.set(
                name,
                setTimeout(() => void end(name), UNDO_MS),
            );
            return Promise.resolve(Date.now() + UNDO_MS);
        },
        reopen: (name) => {
            const held = closing.has(name);
            clearTimeout(closing.get(name));
            closing.delete(name);
            return Promise.resolve(held);
        },
        ended: forget,
        changes: () => Object.entries(fronts.value).map(([name, command]) => `${name}:${command ?? ``}`),
        door: ({ name }) => {
            let say: ((message: TerminalClientMessage) => void) | undefined;
            return {
                address: (params) => Promise.resolve({ dial: () => host.open(params) }),
                opened: (send) => {
                    say = send;
                },
                heard: (message) => {
                    if (message.type === `foreground` && fronts.value[name] !== message.command) {
                        fronts.value = { ...fronts.value, [name]: message.command };
                    }
                },
                forceQuit: () => say?.({ type: `kill` }),
                openLink,
                dispose: () => {
                    say = undefined;
                },
            };
        },
    };
};

const sources = new WeakMap<LocalTerminalsHost, LocalTerminalSource>();

/** The page's one source for this computer: a shell drawn once goes on saying what it runs to the source it was opened by,
 *  and a close waits out its Undo, while the reader is on another screen. */
export const localTerminalSource = (host: LocalTerminalsHost, openLink: (address: string) => void): LocalTerminalSource => {
    const kept = sources.get(host) ?? sourceOf(host, openLink);
    sources.set(host, kept);
    return kept;
};
