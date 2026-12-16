import { Frames, refuse, type StreamSink } from "@intentic/contract-serve";
import type { DeviceBatchAsk, DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import type { Doors } from "../doors";
import { sandboxFlow } from "../machine/deviceFlows";

// ONE VERB OVER SEVERAL OF THE DEMO'S SANDBOXES (contracts/device-batches.contract.ts), for the device page's batch bar:
// each sandbox's own demo flow in turn (machine/deviceFlows.ts), paced as a single press is, so the fleet's next reading
// shows each one as it went. The demo keeps no batch past its stream: a reload finds none running.

const batchOf = (ask: DeviceBatchAsk): Frames<DeviceBatchLine> =>
    new Frames((sink) => {
        const settled: string[] = [];
        const refused: { slug: string; message: string }[] = [];
        let stopFlow = (): void => undefined;
        const next = (index: number): void => {
            const slug = ask.slugs[index];
            if (slug === undefined) {
                sink.emit({ kind: `done`, settled, refused });
                sink.close();
                return;
            }
            sink.emit({ kind: `started`, slug, index, count: ask.slugs.length });
            // The flow's own terminal line is the sandbox's answer. Its close moves the batch on once, and stops the
            // flow's pacing the way a served stream's end would.
            let over = false;
            const flow: StreamSink<DeviceFlowLine> = {
                get closed() {
                    return sink.closed;
                },
                emit: (line) => {
                    if (line.kind === `result`) {
                        settled.push(slug);
                        sink.emit({ kind: `settled`, slug, message: line.message });
                    } else if (line.kind === `error`) {
                        refused.push({ slug, message: line.message });
                        sink.emit({ kind: `refused`, slug, message: line.message });
                    }
                },
                close: () => {
                    if (over) {
                        return;
                    }
                    over = true;
                    stopFlow();
                    next(index + 1);
                },
            };
            const stop = sandboxFlow(slug, ask.op, undefined, ask.id).start(flow);
            if (over) {
                stop();
            } else {
                stopFlow = stop;
            }
        };
        sink.emit({ kind: `begun`, batch: { batchId: `demo-${Date.now()}`, ...ask, startedAt: Date.now() } });
        next(0);
        return () => stopFlow();
    });

export const deviceBatchesDoors = {
    start: (ask) => batchOf(ask),
    running: () => ({ batches: [] }),
    follow: () => refuse(`The demo keeps no batch past its own stream.`, 404),
} satisfies Doors<`deviceBatches`>;
