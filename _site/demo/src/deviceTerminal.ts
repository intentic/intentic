import { DEVICE_TERMINAL_PATH, type TerminalServerMessage } from "@intentic/sandbox-contract/browser-wire";
import { clientFrame } from "./daemon/machine/machineKit";
import type { DemoSession, DemoSocket } from "./transport";

/* A SHELL ON THE OWNER'S PC (daemon/machine/remote.handler.ts), answered here as its remoted would: a prompt, what is
   typed echoed back, and a line run as a program that prints until stopped. It names that program in front of its shell
   (`foreground`), is slow to honour Ctrl+C, as a build finishing its jobs is, and dies at once on a force quit
   (`{type: "kill"}`). PowerShell on the Windows side, zsh on the distro. */

const frame = (message: TerminalServerMessage): string => JSON.stringify(message);
// SAFETY: TextEncoder answers a Uint8Array over a fresh ArrayBuffer of its own, never a shared one.
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

const DIM = `\u001b[2m`;
const BLUE = `\u001b[34m`;
const GREEN = `\u001b[32m`;
const RESET = `\u001b[0m`;

// How often a running program prints, and how long it takes to let go after Ctrl+C: past the panel's Force quit offer.
const PRINT_MS = 700;
const STOP_MS = 15_000;

const deviceTerminalSession =
    (windows: boolean): DemoSession =>
    (socket: DemoSocket) => {
        const prompt = windows ? `PS C:\\Users\\ada> ` : `${GREEN}ada@ada-pc${RESET} ${BLUE}~/shop${RESET} $ `;
        const banner = windows ? `${DIM}PowerShell 7.5.0${RESET}\r\n` : `${DIM}Arch Linux on WSL · zsh 5.9${RESET}\r\n`;
        const say = (text: string): void => socket.emit(bytes(text));
        // Each joining viewer is told what runs in front, as remoted tells it: here a fresh shell, so nothing.
        setTimeout(() => {
            say(`${banner}${prompt}`);
            socket.emit(frame({ type: `foreground` }));
        }, 120);
        let line = ``;
        // The program in front, while one runs: its printing, and the stop under way after a Ctrl+C.
        let running: { readonly printer: ReturnType<typeof setInterval>; stopping?: ReturnType<typeof setTimeout> } | undefined;
        const end = (last: string): void => {
            if (running === undefined) {
                return;
            }
            clearInterval(running.printer);
            clearTimeout(running.stopping);
            running = undefined;
            say(`${last}\r\n${prompt}`);
            socket.emit(frame({ type: `foreground` }));
        };
        const run = (command: string): void => {
            let step = 0;
            const printer = setInterval(() => {
                step += 1;
                say(`${DIM}   Compiling${RESET} shop-${step} v0.1.${step}\r\n`);
            }, PRINT_MS);
            running = { printer };
            socket.emit(frame({ type: `foreground`, command: command.split(` `)[0] ?? command }));
        };
        // A key while a program runs: only Ctrl+C reaches it, and it takes its time to let go.
        const interrupt = (key: string): void => {
            if (running !== undefined && key === `\u0003` && running.stopping === undefined) {
                say(`^C\r\n${DIM}Waiting for jobs to finish…${RESET}\r\n`);
                running.stopping = setTimeout(() => end(`${DIM}Interrupted${RESET}`), STOP_MS);
            }
        };
        // A key at the prompt: echoed, Enter runs the line, Ctrl+C drops it.
        const edit = (key: string): void => {
            if (key === `\u0003`) {
                line = ``;
                say(`^C\r\n${prompt}`);
                return;
            }
            if (key !== `\r`) {
                line += key;
                say(key);
                return;
            }
            const command = line.trim();
            line = ``;
            say(command === `` ? `\r\n${prompt}` : `\r\n`);
            if (command !== ``) {
                run(command);
            }
        };
        const typed = (data: string): void => {
            for (const key of data) {
                (running === undefined ? edit : interrupt)(key);
            }
        };
        socket.addEventListener(`client`, (event) => {
            const said = clientFrame(event);
            if (said.type === `input` && said.data !== undefined) {
                typed(said.data);
            }
            if (said.type === `kill`) {
                end(`${DIM}Killed${RESET}`);
            }
        });
        const pong = setInterval(() => socket.emit(frame({ type: `pong` })), 25_000);
        socket.addEventListener(`close`, () => {
            clearInterval(pong);
            if (running !== undefined) {
                clearInterval(running.printer);
                clearTimeout(running.stopping);
            }
        });
    };

/** The session behind a device terminal's path (`/system/device-terminal/<device>/<session>`), or none. */
export const deviceTerminalSocket = (url: URL): DemoSession | undefined => {
    if (!url.pathname.startsWith(`${DEVICE_TERMINAL_PATH}/`)) {
        return undefined;
    }
    const device = url.pathname.slice(DEVICE_TERMINAL_PATH.length + 1).split(`/`)[0] ?? ``;
    return deviceTerminalSession(!device.includes(`wsl`));
};
