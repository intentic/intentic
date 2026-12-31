import inspector from "node:inspector";
import { RUNNING_UNIT } from "./thread-wire.js";
import { ownerOfPath, pathOfUrl, type UnitPaths } from "./unit-paths.js";

/* WHOSE CODE A THREAD RUNS WHILE IT LETS NOTHING ELSE RUN. The main thread attaches the debugger to it, which V8 lets in
 * between two instructions of a loop, reads the paused frames and lets go again. 260 ms measured with the attaching.
 * A thread inside a native call pauses only once that call ends, and answers nothing here. */

const NAMED_WITHIN_MS = 1_000;

// What the attached thread says, of what is asked of it here.
type Said =
    | { readonly method: "Debugger.scriptParsed"; readonly params: inspector.Debugger.ScriptParsedEventDataType }
    | { readonly method: "Debugger.paused"; readonly params: inspector.Debugger.PausedEventDataType }
    | { readonly method?: undefined; readonly id: number; readonly result?: Partial<inspector.Debugger.EvaluateOnCallFrameReturnType> };

const ENABLE = 1;
const PAUSE = 2;
const ASK = 3;
const RESUME = 4;

/** The unit whose code the thread runs now: by the frames under its directory, else by what started them. */
export const unitRunningOn = (threadId: number, units: readonly UnitPaths[]): Promise<string | undefined> => {
    const session = new inspector.Session();
    const scripts = new Map<string, string>();
    let target: string | undefined;
    const send = (id: number, method: string, params?: object): void => {
        session.post("NodeWorker.sendMessageToWorker", { sessionId: target ?? "", message: JSON.stringify({ id, method, params }) });
    };
    return new Promise<string | undefined>((resolve) => {
        const deadline = setTimeout(() => resolve(undefined), NAMED_WITHIN_MS);
        const named = (owner: string | undefined): void => {
            clearTimeout(deadline);
            send(RESUME, "Debugger.resume");
            resolve(owner);
        };
        const heard = (raw: string): void => {
            // SAFETY: V8's own inspector in this process wrote it. No schema: they would be the most this thread holds.
            const message = JSON.parse(raw) as Said;
            if (message.method === "Debugger.scriptParsed") {
                scripts.set(message.params.scriptId, message.params.url);
            } else if (message.method === "Debugger.paused") {
                const { callFrames } = message.params;
                for (const { location } of callFrames) {
                    const path = pathOfUrl(scripts.get(location.scriptId) ?? "");
                    const owner = path === undefined ? undefined : ownerOfPath(units, path);
                    if (owner !== undefined) {
                        named(owner);
                        return;
                    }
                }
                // No frame of an extension's own: whose work this is, as the thread itself carries it.
                send(ASK, "Debugger.evaluateOnCallFrame", {
                    callFrameId: callFrames[0]?.callFrameId,
                    expression: `globalThis[Symbol.for(${JSON.stringify(RUNNING_UNIT)})]?.()`,
                    returnByValue: true,
                });
            } else if (message.method === undefined && message.id === ASK) {
                const value: unknown = message.result?.result?.value;
                named(typeof value === "string" ? value : undefined);
            }
        };
        session.on("NodeWorker.attachedToWorker", ({ params }) => {
            if (params.workerInfo.workerId === String(threadId)) {
                target = params.sessionId;
                send(ENABLE, "Debugger.enable");
                send(PAUSE, "Debugger.pause");
            }
        });
        session.on("NodeWorker.receivedMessageFromWorker", ({ params }) => {
            if (params.sessionId === target) {
                heard(params.message);
            }
        });
        session.connect();
        session.post("NodeWorker.enable", { waitForDebuggerOnStart: false }, (error) => {
            if (error !== null) {
                clearTimeout(deadline);
                resolve(undefined);
            }
        });
    }).finally(() => session.disconnect());
};
