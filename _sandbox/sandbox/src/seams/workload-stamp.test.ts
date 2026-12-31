import { createHmac } from "node:crypto";
import { adoptProof, proofDigest, turnProof, provesOwner } from "./workload-stamp.js";

// An agent that outlived its daemon goes on presenting the proof that daemon gave it.
test("a proof of an earlier run is believed for the conversation it was adopted for, and for no other", () => {
    const earlier = "a".repeat(turnProof("conv-a").length);
    const proven = (owner: string) => provesOwner(owner, earlier);
    expect(proven("conv-a")).toBe(false);
    adoptProof("conv-a", createHmac("sha256", "turn-proof").update(earlier).digest("hex"));
    expect(proven("conv-a")).toBe(true);
    expect(proven("conv-b")).toBe(false);
    expect(provesOwner("conv-a", turnProof("conv-a"))).toBe(true);
});

test("the digest left for the next run is of the proof this one gives", () => {
    expect(proofDigest("conv-a")).toBe(createHmac("sha256", "turn-proof").update(turnProof("conv-a")).digest("hex"));
    expect(proofDigest("conv-b")).not.toBe(proofDigest("conv-a"));
});
