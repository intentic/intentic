import type { InvokeArgs } from "@tauri-apps/api/core";

/* THIS COMPUTER'S SHELLS STOOD IN FOR ON A DEV SERVER (src-tauri/src/terminals.rs): a prompt that echoes what is typed and
   knows a handful of commands, so the Terminal page can be looked at and typed into. No program runs. */

interface Shell {
    readonly name: string;
    readonly openedAt: number;
    screen: string;
    line: string;
    command?: string;
}

type Hear = (message: unknown) => void;

const PROMPT = `\x1b[34m~/code/shop\x1b[0m \x1b[32m❯\x1b[0m `;
const REPLIES: Readonly<Record<string, string>> = {
    ls: `\x1b[34mdocs\x1b[0m  \x1b[34msrc\x1b[0m  package.json  README.md`,
    pwd: `/home/ada/code/shop`,
    link: `http://localhost:5173/`,
};

const shells = new Map<string, Shell>();
const viewers = new Map<number, { readonly shell: string; readonly hear: Hear }>();
let next = 1;

const say = (shell: Shell, message: unknown): void => {
    for (const viewer of viewers.values()) {
        if (viewer.shell === shell.name) {
            viewer.hear(message);
        }
    }
};
const print = (shell: Shell, text: string): void => {
    shell.screen += text;
    say(shell, new TextEncoder().encode(text).buffer);
};
const front = (shell: Shell, command: string | undefined): void => {
    shell.command = command;
    say(shell, { type: `foreground`, command });
};
const end = (shell: Shell): void => {
    say(shell, { type: `exit`, code: 0 });
    shells.delete(shell.name);
};

const run = (shell: Shell): void => {
    const line = shell.line.trim();
    shell.line = ``;
    if (line === `exit`) {
        end(shell);
        return;
    }
    if (line.startsWith(`sleep`) || line.startsWith(`pnpm`)) {
        front(shell, line.split(` `)[0]);
        print(shell, `\r\n`);
        return;
    }
    const reply = line === `` ? `` : `${REPLIES[line] ?? `${line}: command not found`}\r\n`;
    print(shell, `\r\n${reply}${PROMPT}`);
};

const typed = (shell: Shell, data: string): void => {
    for (const key of data) {
        if (key === `\x03`) {
            front(shell, undefined);
            print(shell, `^C\r\n${PROMPT}`);
            shell.line = ``;
        } else if (key === `\r`) {
            run(shell);
        } else if (key === `\x7f`) {
            if (shell.line !== ``) {
                shell.line = shell.line.slice(0, -1);
                print(shell, `\b \b`);
            }
        } else {
            shell.line += key;
            print(shell, key);
        }
    }
};

interface Said {
    readonly type: string;
    readonly data?: string;
    readonly cols?: number;
    readonly rows?: number;
}

const attach = (args: Readonly<Record<string, unknown>>): number => {
    const name = String(args[`name`]);
    const shell = shells.get(name) ?? { name, openedAt: Date.now(), screen: PROMPT, line: `` };
    shells.set(name, shell);
    const id = next++;
    // SAFETY: the page's own src/terminal/terminalHost.ts hands over a channel, whose `onmessage` it has set.
    const { onmessage: hear } = args[`said`] as { readonly onmessage: Hear };
    viewers.set(id, { shell: name, hear });
    setTimeout(() => {
        hear({ type: `grid`, cols: args[`cols`], rows: args[`rows`] });
        hear(new TextEncoder().encode(shell.screen).buffer);
        hear({ type: `foreground`, command: shell.command });
    });
    return id;
};

const hear = (id: number, said: readonly Said[]): void => {
    const viewer = viewers.get(id);
    const shell = viewer === undefined ? undefined : shells.get(viewer.shell);
    for (const { type, data, cols, rows } of said) {
        if (type === `leave`) {
            viewers.delete(id);
        } else if (type === `ping`) {
            viewer?.hear({ type: `pong` });
        } else if (type === `resize`) {
            viewer?.hear({ type: `grid`, cols, rows });
        } else if (type === `input` && shell !== undefined) {
            typed(shell, data ?? ``);
        } else if (type === `kill` && shell !== undefined) {
            front(shell, undefined);
            print(shell, `Killed\r\n${PROMPT}`);
        }
    }
};

/** The app's answer to a terminal's command, or undefined for a command that is not one. */
export const terminalVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    const given = (args ?? {}) as Readonly<Record<string, unknown>>;
    switch (command) {
        case `terminals_list`:
            return () => [...shells.values()].map(({ name, openedAt, command: running }) => ({ name, title: `zsh`, command: running, openedAt }));
        case `terminal_attach`:
            return () => attach(given);
        case `terminal_say`:
            return () => {
                hear(Number(given[`viewer`]), given[`said`] as readonly Said[]);
                return null;
            };
        case `terminal_close`:
            return () => {
                const shell = shells.get(String(given[`name`]));
                if (shell !== undefined) {
                    end(shell);
                }
                return null;
            };
        default:
            return undefined;
    }
};
