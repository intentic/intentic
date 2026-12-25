import type { EnvironmentComposition } from "@intentic/sandbox-contract/schemas/environment";
import { type LiveApplyFacts, liveApplyVerdict } from "./live-apply.js";

/* Whether the approved overlay can go into the running container without a restart, as the overlays alone tell it: blocks
   only appended, no runtime flag changed. The device's ic compares the builds' layers afterwards. */

type Block = EnvironmentComposition["blocks"][number];
const block = (name: string, hash: string): Block => ({ name, hash });
const record = (hash: string, ...blocks: Block[]): EnvironmentComposition => ({ hash, at: 1, blocks });

const CAP = block("", "cap-a");
const FFMPEG = block("ffmpeg", "f1");
const RUNNING = record("run", CAP, FFMPEG);
const verdict = (more: Partial<LiveApplyFacts> = {}) =>
    liveApplyVerdict({
        vm: false,
        composeManaged: false,
        named: true,
        composed: { hash: "new", content: "FROM base\nRUN apt-get install -y ffmpeg\n" },
        running: "run",
        compositions: [RUNNING, record("new", CAP, FFMPEG, block("gimp", "g1"))],
        grantedRuntime: "",
        ...more,
    });
const wanting = (...blocks: Block[]): Partial<LiveApplyFacts> => ({ compositions: [RUNNING, record("new", ...blocks)] });
const TUN = { composed: { hash: "new", content: "FROM base\n# intentic:runtime --device=/dev/net/tun\nRUN true\n" } };

test.each<[string, Partial<LiveApplyFacts>]>([
    ["a block appended after the ones the container carries", {}],
    ["the first overlay of a stock container, which carries none", { running: undefined }],
    ["the same blocks under a new hash: ic finds no new layer", wanting(CAP, FFMPEG)],
    ["a runtime flag the container was created with", { ...TUN, grantedRuntime: "--device=/dev/net/tun" }],
])("live: %s", (_what, facts) => {
    expect(verdict(facts)).toEqual({ eligible: true });
});

test.each<[string, Partial<LiveApplyFacts>, string]>([
    ["a block edited", wanting(CAP, block("ffmpeg", "f2"), block("gimp", "g1")), "changed or taken out"],
    ["a block taken out", wanting(CAP), "changed or taken out"],
    ["a capability's fragment arriving between blocks the container has", wanting(CAP, block("", "cap-b"), FFMPEG), "capability"],
    ["a runtime flag the container was not created with", TUN, "intentic:runtime"],
    ["one it would lose", { grantedRuntime: "--cap-add=NET_ADMIN" }, "intentic:runtime"],
    ["a build nobody recorded", { compositions: [] }, "no longer on record"],
    ["a hosted machine", { vm: true }, "hosted machine"],
    ["a Compose container", { composeManaged: true }, "Docker Compose"],
    ["an unnamed one", { named: false }, "by name"],
])("a rebuild: %s", (_what, facts, reason) => {
    expect(verdict(facts)).toEqual({ eligible: false, reason: expect.stringContaining(reason) });
});

test("nothing waiting for a rebuild answers nothing", () => {
    expect(verdict({ composed: { hash: "run", content: "" } })).toBeUndefined();
    expect(verdict({ composed: undefined })).toBeUndefined();
});
