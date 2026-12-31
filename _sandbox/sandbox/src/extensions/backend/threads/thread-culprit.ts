import inspector from "node:inspector";
import { z } from "zod";
import { RUNNING_UNIT } from "./thread-wire.js";
import { ownerOfPath, pathOfUrl, type UnitPaths } from "./unit-paths.js";

/* WHOSE CODE A THREAD RUNS WHILE IT LETS NOTHING ELSE RUN. The main thread attaches the debugger to it, which V8 lets in
 * between two instructions of a loop, reads the paused frames and lets go again. 260 ms measured with the attaching.
 * A thread inside a native call pauses only once that call ends, and answers nothing here. */

const NAMED_WITHIN_MS = 1_000;

const AttachedSchema = z.object({ sessionId: z.string(), workerInfo: z.object({ workerId: z.string() }) });
const ReceivedSchema = z.object({ sessionId: z.string(), message: z.string() });
const MessageSchema = z.object({ id: z.number().optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() });
const ScriptSchema = z.object({ scriptId: z.string(), url: z.string() });
const PausedSchema = z.object({ callFrames: z.array(z.object({ callFrameId: z.string(), location: z.object({ scriptId: z.string() }) })) });
const EvaluatedSchema = z.object({ result: z.object({ value: z.string().optional() }) });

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
            const message = MessageSchema.parse(JSON.parse(raw));
            if (message.method === "Debugger.scriptParsed") {
                const script = ScriptSchema.parse(message.params);
                scripts.set(script.scriptId, script.url);
            } else if (message.method === "Debugger.paused") {
                const { callFrames } = PausedSchema.parse(message.params);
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
            } else if (message.id === ASK) {
                named(EvaluatedSchema.safeParse(message.result).data?.result.value);
            }
        };
        session.on("NodeWorker.attachedToWorker", ({ params }) => {
            const attached = AttachedSchema.parse(params);
            if (attached.workerInfo.workerId === String(threadId)) {
                target = attached.sessionId;
                send(ENABLE, "Debugger.enable");
                send(PAUSE, "Debugger.pause");
            }
        });
        session.on("NodeWorker.receivedMessageFromWorker", ({ params }) => {
            const received = ReceivedSchema.parse(params);
            if (received.sessionId === target) {
                heard(received.message);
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
