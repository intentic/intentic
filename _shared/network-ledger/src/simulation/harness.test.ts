import { Random, T0 } from "./kit.js";
import type { Msg } from "./messages.js";
import { runScenario } from "./scenario.js";
import { type Actor, type Faults, World } from "./world.js";

/* THE HARNESS ITSELF: the world replays a seed exactly, delivers in time order, and loses what faults say it loses. */

const calm: Faults = { gst: T0, dropRate: 0, delayMin: 1, delayMax: 10, spikeRate: 0, spikeMax: 0, partitions: [], crashes: [], calmMax: 5 };

class Recorder implements Actor<Msg> {
    public readonly heard: string[] = [];
    public constructor(public readonly id: string) {}
    public async receive(from: string, msg: Msg): Promise<void> {
        this.heard.push(`${from}:${msg.kind === "status" ? String(msg.epoch) : msg.kind}`);
        await Promise.resolve();
    }
}

describe("the simulated world", () => {
    it("runs events in time order and stops when asked", async () => {
        const world = new World<Msg>(new Random(1), calm, T0);
        const order: number[] = [];
        world.at(T0 + 30, () => {
            order.push(3);
        });
        world.at(T0 + 10, () => {
            order.push(1);
        });
        world.at(T0 + 20, () => {
            order.push(2);
        });
        world.at(T0 + 20, () => {
            order.push(2.5);
        });
        await world.run(T0 + 25, () => false, 100);
        expect(order).toEqual([1, 2, 2.5]);
    });

    it("loses messages across a partition and to a crashed party, and fires a crashed party's timers when it is back", async () => {
        const faults: Faults = { ...calm, gst: T0 + 1000, partitions: [{ from: T0, to: T0 + 100, groups: [["a"], ["b"]] }], crashes: [{ party: "c", from: T0, to: T0 + 500 }] };
        const world = new World<Msg>(new Random(2), faults, T0);
        const [a, b, c] = ["a", "b", "c"].map((id) => new Recorder(id));
        for (const actor of [a, b, c]) {
            if (actor !== undefined) {
                world.add(actor);
            }
        }
        world.send("a", "b", { kind: "status", epoch: 1 });
        world.send("a", "c", { kind: "status", epoch: 2 });
        let fired = 0;
        world.after("c", 10, () => {
            fired = world.now;
        });
        world.at(T0 + 200, () => {
            world.send("a", "b", { kind: "status", epoch: 3 });
        });
        await world.run(T0 + 2000, () => false, 100);
        expect({ b: b?.heard, c: c?.heard, fired }).toEqual({ b: ["a:3"], c: [], fired: T0 + 500 });
    });

    it("replays a seed exactly", async () => {
        const first = await runScenario(7);
        const second = await runScenario(7);
        expect(second.summary).toBe(first.summary);
        expect(second.observer.decisions.map((decision) => decision.root)).toEqual(first.observer.decisions.map((decision) => decision.root));
        expect(first.violations).toEqual([]);
    });
});
