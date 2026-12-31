import inspector from "node:inspector";
import { ownerOfPath, pathOfUrl, type UnitPaths } from "./unit-paths.js";

// Whose memory a shared thread's is. V8 keeps a sample of what is still alive by the stack that allocated it, which
// costs next to nothing and is the one record that tells a leak apart from its neighbours before the thread runs out.

const SAMPLE_EVERY_BYTES = 256 * 1024;

type SampledFrames = inspector.HeapProfiler.SamplingHeapProfileNode;

export interface HeldMemory {
    readonly holders: (units: readonly UnitPaths[]) => Promise<{ id: string; bytes: number }[]>;
}

// What a frame allocated is its nearest extension's: a library called from its code is that extension's too.
const tally = (node: SampledFrames, above: string | undefined, units: readonly UnitPaths[], held: Map<string, number>): void => {
    const path = pathOfUrl(node.callFrame.url);
    const owner = (path === undefined ? undefined : ownerOfPath(units, path)) ?? above;
    if (owner !== undefined) {
        held.set(owner, (held.get(owner) ?? 0) + node.selfSize);
    }
    for (const child of node.children) {
        tally(child, owner, units, held);
    }
};

export const sampleHeldMemory = (): HeldMemory => {
    const session = new inspector.Session();
    session.connect();
    session.post("HeapProfiler.enable");
    session.post("HeapProfiler.startSampling", { samplingInterval: SAMPLE_EVERY_BYTES });
    return {
        holders: (units) =>
            new Promise((resolve) => {
                session.post("HeapProfiler.getSamplingProfile", (error, answer) => {
                    const held = new Map<string, number>();
                    if (error === null) {
                        tally(answer.profile.head, undefined, units, held);
                    }
                    resolve([...held].map(([id, bytes]) => ({ id, bytes })).toSorted((a, b) => b.bytes - a.bytes));
                });
            }),
    };
};
