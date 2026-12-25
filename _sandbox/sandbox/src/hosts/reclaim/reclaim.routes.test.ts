import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";

// POST /system/memory/reclaim, the composer's "Free memory": what a press does is host-reclaim.test.ts's.

test("only the owner reaches it, never a maintainer, an agent's token, a panel or a control token", () => {
    expect(memberRefusal({ tier: "maintainer" }, "POST", "/system/memory/reclaim")).toEqual({ error: "owner access required", floor: "owner", reason: "floor" });
    expect(memberRefusal({ tier: "owner" }, "POST", "/system/memory/reclaim")).toBeUndefined();
    expect(routeAccess("POST", systemContract.reclaimMemory["~orpc"].meta)).toMatchObject({
        auth: "session",
        floor: "owner",
        guest: false,
        agent: false,
        panel: false,
        control: "never",
    });
});
