import type { TerminalClientMessage, TerminalServerMessage } from "@intentic/sandbox-contract/browser-wire";
import type { SocketLike } from "../../client/transport/streamSocket";

// WHERE A TERMINAL SESSION'S SOCKET DIALS (features/terminal/terminalSession.ts). The sandbox's own tmux sessions on /system/terminal by
// default; a door for a pane that lives elsewhere and speaks the same protocol (a connected computer's shell on
// /system/device-terminal, deviceTerminals.ts) names its own route and token, and renews that token on
// the open socket (`{type: "token"}`). Its own module, so a suite that fakes the session module wholesale still links
// whatever builds a door.

/** What an attach asks for: the session, its grid and directory, whether it is out of sight, and deflated bytes. */
export type TerminalParams = { session: string; cols: string; rows: string; cwd?: string; away?: `1`; deflate?: `1` };

/** A socket's address: the sandbox's base, the route on it, and the query the upgrade presents. */
export interface TerminalRoute {
    readonly base: string;
    readonly path: string;
    readonly query: string;
}

/** Where an attach goes: a sandbox's route, or a socket the door opens itself (this computer's own shells, which the desktop app hands over with no address at all). */
export type TerminalAddress = TerminalRoute | { readonly dial: () => SocketLike };

export interface TerminalDoor {
    // The address for this attach, carrying the grid asked for; undefined while there is nowhere to dial. A TerminalGone
    // throw ends the session as its exit would.
    readonly address: (params: TerminalParams) => Promise<TerminalAddress | undefined>;
    // The socket opened: what the door says on it from here (a renewed token) goes through `send`.
    readonly opened?: (send: (message: TerminalClientMessage) => void) => void;
    // Every message the far end sends, for what only it says (a computer's terminal's `foreground`).
    readonly heard?: (message: TerminalServerMessage) => void;
    // Kills what the pane runs in front, where the far end takes that on the socket (`{type: "kill"}`); said on the
    // open socket, and dropped while none is open.
    readonly forceQuit?: () => void;
    /** Opens a link pressed in the pane, where the pane's own `localhost` is this computer's; absent, a sandbox's, whose loopback links open as its previews. */
    readonly openLink?: (address: string) => void;
    readonly dispose?: () => void;
}

/** A door's word that its session is gone at the far end: nothing to attach to, and nothing to wait for. */
export class TerminalGone extends Error {}
