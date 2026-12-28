import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";

// POST /system/memory/reclaim, the composer's "Free memory": what a press does is host-reclaim.test.ts's.

// An agent asks for it as itself and never by its token alone: manage/manage-gate.ts puts it to the owner's guardrails, or to
// the owner where the agent works for anybody else.
test("only the owner presses it, never a maintainer, a panel or a control token", () => {
    expect(memberRefusal({ tier: "maintainer" }, "POST", "/system/memory/reclaim")).toEqual({ error: "owner access required", floor: "owner", reason: "floor" });
    expect(memberRefusal({ tier: "owner" }, "POST", "/system/memory/reclaim")).toBeUndefined();
    expect(routeAccess("POST", systemContract.reclaimMemory["~orpc"].meta)).toMatchObject({
        auth: "session",
        floor: "owner",
        guest: false,
        agent: "managed",
        panel: false,
        control: "never",
    });
});
