import type { runIc } from "../device/tools/ic-run.js";
import { sayGoing } from "./last-word.js";

test("the agent's end is said once, and nothing about saying it holds the agent back", async () => {
    const ran: (readonly string[])[] = [];
    const says: typeof runIc = async (args) => {
        ran.push(args);
        return { code: 0, output: "" };
    };
    await sayGoing(says);
    expect(ran).toEqual([["sandbox", "going", "agent"]]);
    await sayGoing(async () => await Promise.reject(new Error("no ic here")));
    await sayGoing(async () => await new Promise(() => undefined), 5);
});
