// What both kinds of arm share (intentic-arm.ts, bare-arm.ts). Each is started fresh in a container of its own on the
// capture network, and both get Opus 5.5 at high effort with full access, as ADEMark pins every app (METHODOLOGY.md §4).

export const MODEL = "claude-opus-5-5";
export const EFFORT = "high";

export interface TurnResult {
    readonly done: boolean;
    // The last assistant text of the turn, what B4 reads its canary from.
    readonly answer: string | undefined;
    readonly wallMs: number;
}

export interface SendOptions {
    readonly capMs: number;
    // How long nothing may move after the turn ends before it counts as done.
    readonly quietMs: number;
}

export interface Arm {
    readonly name: string;
    // What ran, for the receipt: image digest or CLI version.
    readonly version: () => Promise<string>;
    readonly start: () => Promise<void>;
    // One prompt in a new thread, until the turn and everything it started have ended (or the cap).
    readonly send: (prompt: string, options: SendOptions) => Promise<TurnResult>;
    // The workspace's main line after the work is done, copied to `dest` (C1 grades main).
    readonly exportMain: (dest: string) => Promise<void>;
    readonly stop: () => Promise<void>;
}

export interface ArmInput {
    readonly token: string;
    readonly caPath: string;
    // A git checkout of the arena tagged arena-v1, copied in as the workspace.
    readonly arena: string;
}

export const envArgs = (env: Readonly<Record<string, string>>): string[] => Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
