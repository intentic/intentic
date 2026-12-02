import { HOST_CAPABILITIES } from "@intentic/sandbox-contract/schemas/host-capabilities";
import { type LentDevice, lentCapabilities } from "./lent-capabilities.js";

/* The listing of what the owner's computers lend this sandbox, from facts alone: a row per capability and computer, the
   switch a card left off turned into the command that asks for it, an agent too old to lend one, a computer offline. */

const rog: LentDevice = {
    device: "rog",
    online: true,
    features: ["audio", "camera", "remote"],
    config: { hearOutput: "on", hearMic: "off", seeCamera: "off" },
};
const laptop: LentDevice = { device: "laptop", online: false, features: [], config: { seeCamera: "on" } };
const old: LentDevice = { device: "old-pc", online: true, features: ["remote"], config: { hearOutput: "on", seeCamera: "on" } };

const list = async (devices: readonly LentDevice[], gpu = false) =>
    await lentCapabilities({ gpuHere: () => gpu, hostLabel: () => "rog", devices: async () => devices });

test("a granted switch is lent, an off one says the command that asks for it", async () => {
    const rows = await list([rog]);
    const of = (capability: string) => rows.find((row) => row.capability === capability && row.device === "rog");
    expect(of("sound-output")).toMatchObject({ state: "lent", transport: "device-link" });
    expect(of("microphone")).toMatchObject({
        state: "not-granted",
        reason: "\"Hear its microphone\" is off on rog's card.",
        ask: 'capabilities request rog --set hearMic=on --why "…"',
    });
    expect(of("camera")).toMatchObject({ state: "not-granted", ask: 'capabilities request rog --set seeCamera=on --why "…"' });
    // A card from before `screen` was written down has it on by the schema's default.
    expect(of("screen")).toMatchObject({ state: "lent" });
});

test("the GPU is the sandbox's own: lent when it is in the container, else the Docker switch to ask for", async () => {
    expect((await list([], true))[0]).toMatchObject({ capability: "gpu", transport: "container", device: "rog", state: "lent" });
    expect((await list([], false))[0]).toMatchObject({ capability: "gpu", state: "not-granted", ask: 'capabilities request docker --set gpu=on --why "…"' });
});

test("a computer offline is offline whatever its card says, and an agent without the feature is unsupported", async () => {
    const rows = await list([laptop, old]);
    expect(rows.filter((row) => row.device === "laptop").map((row) => row.state)).toEqual(["offline", "offline", "offline", "offline"]);
    expect(rows.find((row) => row.device === "old-pc" && row.capability === "camera")).toMatchObject({ state: "unsupported" });
    expect(rows.find((row) => row.device === "old-pc" && row.capability === "sound-output")).toMatchObject({ state: "unsupported" });
    // The screen needs no feature: every agent lends it.
    expect(rows.find((row) => row.device === "old-pc" && row.capability === "screen")).toMatchObject({ state: "lent" });
});

test("every capability in the registry is listed for every computer, the GPU once", async () => {
    const rows = await list([rog, old]);
    expect(rows.length).toBe(1 + (HOST_CAPABILITIES.length - 1) * 2);
});
