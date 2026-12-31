import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { TOLD } from "./thread-wire.js";

/* WHO STOPS A THREAD FROM OUTSIDE JAVASCRIPT. A thread inside a synchronous native call answers nothing, not even the
 * debugger that names a loop, so the calls that wait for something say whose they are as they start: a command run to
 * its end, and a wait on shared memory. The main thread reads the slot while the thread cannot be asked. */

const BLOCKING = ["spawnSync", "execSync", "execFileSync"] as const;

// `running` numbers the unit whose code runs now, 0 for none.
export const markBlockingCalls = (told: Int32Array, running: () => number): void => {
    const marked =
        <Args extends readonly unknown[], Answer>(call: (...args: Args) => Answer) =>
        (...args: Args): Answer => {
            const before = Atomics.exchange(told, TOLD.inside, running());
            try {
                return call(...args);
            } finally {
                Atomics.store(told, TOLD.inside, before);
            }
        };
    for (const name of BLOCKING) {
        const call: unknown = marked(childProcess[name] as (...args: unknown[]) => unknown);
        Object.defineProperty(childProcess, name, { value: call, configurable: true, writable: true, enumerable: true });
    }
    // Named imports of a builtin read the module's own bindings, which follow its object only when told to.
    syncBuiltinESMExports();
    Atomics.wait = marked(Atomics.wait) as typeof Atomics.wait;
};
