import type { AuditActor } from "@intentic/sandbox-contract/schemas/audit";
import type { Actor } from "../auth/actor.js";

// Who a request acts as, for its audit record: the member the daemon verified, else the control token that admitted it.
// Neither is a call from inside the sandbox (the agent's CLIs, a panel, a loopback daemon nobody signs in to), which
// is the sandbox's own credential acting, and is named as such rather than as a person.
export const actorOfCaller = (actor: Actor): AuditActor => {
    switch (actor.kind) {
        case "person":
            return { kind: "member", email: actor.reach.email.toLowerCase(), role: actor.reach.tier };
        case "key":
            return { kind: "token", id: actor.id, label: actor.label };
        default:
            return { kind: "system", reason: "sandbox credential" };
    }
};
