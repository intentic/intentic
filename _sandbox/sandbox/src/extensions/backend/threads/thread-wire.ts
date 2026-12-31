import type { BackendDeviceConfig, BackendHostExtension } from "../backend-host-config.js";

// What the extension host's main thread and the threads it runs extensions on say to each other. The same messages go to
// a process of its own, over its IPC channel, for an extension whose code may not share one (thread-room.ts).

// An extension's declared process (`contributes.processes`) whose manifest names a `module`: the same program as its
// `command`, run by calling the module's `startProcess` with the environment the process would have had.
export interface HostedProgram {
    // Its extension's id, for the sentences said about it.
    readonly extension: string;
    // The extension's directory, and the module inside it.
    readonly dir: string;
    readonly module: string;
    // The module's content digest: a new one is new code under the same path.
    readonly bundle: string;
    readonly env: Readonly<Record<string, string>>;
}

// One thing the host runs: an extension's backend, by the extension's id, or one of its processes, by its service key.
export type ThreadUnit =
    | { readonly id: string; readonly kind: "backend"; readonly backend: BackendHostExtension }
    | { readonly id: string; readonly kind: "process"; readonly program: HostedProgram };

// The variable a process of its own finds its ThreadStart in; a thread is handed it.
export const START_ENV = "INTENTIC_THREAD_START";

export const dirOf = (unit: ThreadUnit): string => (unit.kind === "backend" ? unit.backend.dir : unit.program.dir);

// What a thread is started with.
export interface ThreadStart {
    // The Unix socket it answers its backends' requests on.
    readonly socket: string;
    readonly host: Pick<BackendDeviceConfig, "daemonUrl" | "workspaceRoot" | "hostToken">;
    // Whether it shares its process with others: native code, which can end all of them, is refused then.
    readonly sharesProcess: boolean;
    // Whether extensions share the thread: then none may end it, and what each holds in memory is sampled.
    readonly shared: boolean;
    // What it says of itself where it can still be read once it answers nothing any more, or is over: one number a slot (`TOLD`).
    readonly told: SharedArrayBuffer | undefined;
}

/** The slots of `ThreadStart.told`. Each numbers a unit, in the order the thread was given them, and is 0 for none. */
export const TOLD = {
    // Who is inside a call that stops the thread (blocking-calls.ts).
    inside: 0,
    // Whose requests it has begun and not answered, where they are all of one extension.
    atWork: 1,
} as const;

export type ToThread =
    | { readonly ask: "ping"; readonly n: number }
    | { readonly ask: "start"; readonly units: readonly ThreadUnit[] }
    // Lets these go and keeps the rest: their own deactivate or stop first.
    | { readonly ask: "stop"; readonly ids: readonly string[] }
    // Stops waiting for a start that never ends: closes what the runtime holds for it.
    | { readonly ask: "abandon"; readonly id: string }
    | { readonly ask: "holders" }
    // Lets everything go, then ends.
    | { readonly ask: "end" };

export type FromThread =
    // Listening on its socket. `task` is its number in the kernel's list of this process's threads, on Linux.
    | { readonly say: "ready"; readonly task?: string | undefined }
    | { readonly say: "pong"; readonly n: number }
    | { readonly say: "started"; readonly id: string; readonly stoppable: boolean }
    | { readonly say: "failed"; readonly id: string; readonly detail: string }
    | { readonly say: "stopped"; readonly ids: readonly string[] }
    // An error nobody caught, and whose it is when that is known.
    | { readonly say: "stray"; readonly id?: string | undefined; readonly message: string; readonly stack?: string | undefined }
    // It called process.exit, which on a shared thread would have ended the others too.
    | { readonly say: "exiting"; readonly id?: string | undefined; readonly code: number }
    | { readonly say: "native"; readonly id?: string | undefined; readonly file: string }
    // Bytes of the thread's memory by whose code allocated them, largest first.
    | { readonly say: "holders"; readonly holders: readonly { readonly id: string; readonly bytes: number }[] }
    // A line a hosted process printed, for its own log.
    | { readonly say: "out"; readonly id: string; readonly text: string };

// Where the thread answers "whose code runs now?" to the debugger that paused it (thread-culprit.ts).
export const RUNNING_UNIT = "intentic.extension.running";
