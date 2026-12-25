import { moduleFaults } from "@intentic/sandbox-contract/text/app-module";

// AN APP'S MODULE, run (app-module.ts has what it exports). It is instantiated with nothing, so all it can do is read the
// event written into its memory and answer with a screen; this side reads that answer out and believes none of it.
// Only ever called in a worker (appWorker.ts): a module that never comes back would hold the page it ran on.

const ANSWER_MAX_BYTES = 4 * 1024 * 1024;
/** Looked at after each event, since a module's memory grows as it likes while it runs. */
const MEMORY_MAX_BYTES = 256 * 1024 * 1024;

interface ModuleExports {
    readonly memory: WebAssembly.Memory;
    readonly alloc: (length: number) => number;
    readonly handle: (at: number, length: number) => number;
}

/** The module to start with, in base64 as it is filed, then each event as JSON; answered with the screen's own JSON, unread. */
export type ModuleCall = { readonly module: string } | { readonly event: string };

const started = async (filed: string): Promise<(event: string) => string> => {
    const module = await WebAssembly.compile(Uint8Array.from(atob(filed), (byte) => byte.charCodeAt(0)));
    const faults = moduleFaults(WebAssembly.Module.imports(module), WebAssembly.Module.exports(module));
    if (faults.length > 0) {
        throw new Error(faults.join(` `));
    }
    const { exports } = await WebAssembly.instantiate(module, {});
    // SAFETY: moduleFaults found each of these under its name and of its kind.
    const { memory, alloc, handle } = exports as unknown as ModuleExports;
    return (event) => {
        const said = new TextEncoder().encode(event);
        const at = alloc(said.length) >>> 0;
        if (at === 0 || at + said.length > memory.buffer.byteLength) {
            throw new Error(`alloc(${said.length}) gave no room in its memory.`);
        }
        new Uint8Array(memory.buffer, at, said.length).set(said);
        const answer = handle(at, said.length) >>> 0;
        if (memory.buffer.byteLength > MEMORY_MAX_BYTES) {
            throw new Error(`It holds more than ${MEMORY_MAX_BYTES / 1024 / 1024} MB of memory.`);
        }
        const length = answer + 4 > memory.buffer.byteLength ? undefined : new DataView(memory.buffer).getUint32(answer, true);
        if (length === undefined || length > ANSWER_MAX_BYTES || answer + 4 + length > memory.buffer.byteLength) {
            throw new Error(`handle answered with an address that holds no screen.`);
        }
        return new TextDecoder(`utf-8`, { fatal: true }).decode(new Uint8Array(memory.buffer, answer + 4, length));
    };
};

/** One module's whole run: the call that starts it, then one call an event. */
export const moduleRun = (): ((call: ModuleCall) => Promise<string>) => {
    let handle: ((event: string) => string) | undefined;
    return async (call) => {
        if (`module` in call) {
            handle = await started(call.module);
            return ``;
        }
        if (handle === undefined) {
            throw new Error(`No module is running.`);
        }
        return handle(call.event);
    };
};
