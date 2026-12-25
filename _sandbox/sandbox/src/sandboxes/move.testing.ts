import type { Device, DeviceFlowLine, DeviceSandbox, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { createMoveLedger, type MoveGateDeps, type RelayEnd } from "./move-gate.js";

// Two linked computers, the sandbox "translations" on rog, and each device flow answered with scripted lines.

export const MOVE = (step: Record<string, unknown>): DeviceFlowLine => ({ kind: "line", text: `intentic-move: ${JSON.stringify(step)}` });
export const SLUG = "sandbox-850b3ad46a90";
export const PLAN = { v: 1, slug: SLUG, bytes: 12_400_000_000, running: true };
export const TARGET_KEY = "dGFyZ2V0LWtleQ";
export const SOURCE_KEY = "c291cmNlLWtleQ";
export const ROUTE = { slug: SLUG, label: "translations", source: "rog", target: "z440" };

export const facts = (features: string[] = ["sandbox-move", "sandbox-move-pq"], over: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: "Arch Linux",
    arch: "x64",
    shell: "/bin/bash",
    home: "/home/r",
    roots: ["/home/r"],
    features,
    ...over,
});
export const WARM = facts(["sandbox-move", "sandbox-move-pq", "sandbox-move-warm"]);

export const box = (slug: string, over: Partial<DeviceSandbox> = {}): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, name: slug, running: true, image: "img", ...over });
export const device = (hostId: string, over: Partial<Device> = {}): Device => ({
    key: hostId,
    label: hostId,
    hostId,
    card: hostId,
    machineId: `${hostId}-machine`,
    online: true,
    facts: facts(),
    sandboxes: [],
    ...over,
});
export const ROG = device("rog", { sandboxes: [box(SLUG, { name: "translations" })] });
export const Z440 = device("z440");

type Flow = (flow: DeviceSandboxFlow) => DeviceFlowLine[] | AsyncIterable<DeviceFlowLine>;
export type Flows = Record<string, Flow>;

export const READY = MOVE({ step: "ready", publicKey: TARGET_KEY, listen: ["192.168.1.40:41234"], port: 41234 });
const plans: Flow = ({ slug }) => [MOVE({ step: "plan", plan: { ...PLAN, slug } }), { kind: "result", message: "planned" }];

/** A move that arrives, keys handed over and all. */
export const MOVED = {
    "move-prepare": () => [READY, MOVE({ step: "receiving", volume: "intentic-workspace-x", done: 5, total: 10 }), MOVE({ step: "moved" })],
    "move-out:send": () => [
        MOVE({ step: "key", publicKey: SOURCE_KEY }),
        MOVE({ step: "connected", via: "direct" }),
        { kind: "line", text: "copying intentic-history-x" },
        MOVE({ step: "stopping" }),
        MOVE({ step: "moved", to: "z440" }),
    ],
} satisfies Flows;

/** The gate's deps over those computers: what was sent to each, and which ends the relay joined and closed. */
export const fakeMoves = (over: Partial<MoveGateDeps> = {}, flows: Flows = {}) => {
    const sent: { readonly id: string; readonly flow: DeviceSandboxFlow }[] = [];
    const relays: [RelayEnd, RelayEnd][] = [];
    const closed: number[] = [];
    const scripted = new Map<string, Flow>(Object.entries({ "move-out:plan": plans, ...flows }));
    const deps: MoveGateDeps = {
        devices: async () => [ROG, Z440],
        manages: async () => true,
        selfSlug: () => "sandbox-aaaaaaaaaaaa",
        ledger: createMoveLedger(),
        async *runFlow(id, flow) {
            sent.push({ id, flow });
            yield* scripted.get(flow.op === "move-out" ? `move-out:${flow.move?.stage}` : flow.op)?.(flow) ?? [{ kind: "result", message: "done" }];
        },
        relay: async (from, to) => {
            relays.push([from, to]);
            return { close: async () => void closed.push(1) };
        },
        ...over,
    };
    return { deps, sent, relays, closed };
};

export const sendOf = (sent: readonly { readonly flow: DeviceSandboxFlow }[]) => sent.find(({ flow }) => flow.move?.stage === "send")?.flow.move;

export const collect = async <T>(lines: AsyncIterable<T>): Promise<T[]> => {
    const all: T[] = [];
    for await (const line of lines) {
        all.push(line);
    }
    return all;
};
