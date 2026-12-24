import type { Act } from "../actions.js";
import type { Connection } from "../google/accounts.js";
import type { Session } from "../google/session.js";
import type { Seal } from "../staged.js";
import type { Args } from "./args.js";

// What a `gw` subcommand is, as data rather than a switch: what runs, what `--help` prints, which workspace files `gw`
// sends along, and whether a read-only connection refuses it all derive from one list. `writes` is a property of the
// command, not a check inside it, so the refusal happens once (run.ts).

// The workspace, as a command running in the backend reaches it: the files `gw` sent, and those it will save. A path is
// the agent's own words, resolved by `gw` where the agent stands.
export interface CommandIo {
    readonly read: (path: string) => Promise<Buffer>;
    // A sent file by its id among the staged ones, for a request that reads it from disk.
    readonly sealed: (path: string) => Promise<Seal & { readonly file: string }>;
    // Bytes `gw` writes once the command is done.
    readonly save: (path: string, bytes: Uint8Array) => void;
    // A Drive file `gw` fetches piece by piece, so a large one is never held whole.
    readonly download: (path: string, file: { readonly id: string; readonly size: number }) => void;
}

export interface CommandContext {
    readonly args: Args;
    // `--json`: print Google's own response instead of the compact lines, for a field the summary doesn't carry.
    readonly json: boolean;
    readonly out: (line: string) => void;
    readonly connection: Connection;
    readonly session: Session;
    readonly io: CommandIo;
    // The one way to do something someone else sees at once, under the owner's rules (actions.ts).
    readonly act: Act;
}

// What help says of a command.
export interface CommandHelp {
    readonly name: string;
    // One line, shown by `gw <group>`; the usage line shows when the command is used wrongly.
    readonly summary: string;
    readonly usage: string;
}

export interface Command extends CommandHelp {
    readonly writes?: boolean;
    // The workspace files the command reads, by the paths its arguments name.
    readonly reads?: (args: Args) => readonly string[];
    readonly run: (ctx: CommandContext) => Promise<void>;
}

export interface CommandGroup {
    readonly name: string;
    readonly summary: string;
    readonly commands: readonly Command[];
    // What `gw` does itself rather than the backend: listing accounts, and the sign-in that waits on a loopback port.
    readonly local?: readonly CommandHelp[];
}

export const printJson = (ctx: Pick<CommandContext, "out">, value: unknown): void => ctx.out(JSON.stringify(value, undefined, 2));
