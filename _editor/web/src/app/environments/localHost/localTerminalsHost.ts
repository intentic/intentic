import type { SocketLike } from "../../../client/transport/streamSocket";
import type { TerminalParams } from "../../../models/terminal/terminalDoor";

/* THIS COMPUTER'S OWN SHELLS, AS THE APP KEEPS THEM (2026-12-22; its src-tauri/src/terminals.rs): opened in the window's
   folder, listed and ended only from a window on that folder, and running until their tab is closed or the app quits.
   The page draws them with the editor's own terminal (local/terminal/). */

export interface LocalTerminal {
    readonly name: string;
    /** What its program calls itself, or the shell's name. */
    readonly title: string;
    /** What runs in front of the shell; absent at its prompt, and on Windows, which does not say. */
    readonly command?: string;
    readonly openedAt: number;
}

export interface LocalTerminalsHost {
    /** The window's folder's terminals, oldest first. */
    list(): Promise<readonly LocalTerminal[]>;
    /** Draws the terminal `ask.session`, opened in the window's folder when there is none of that name. */
    open(ask: TerminalParams): SocketLike;
    /** Ends it, with everything its shell started. */
    close(name: string): Promise<void>;
}
