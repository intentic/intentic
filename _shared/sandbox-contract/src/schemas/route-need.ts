import { z } from "zod";
import { PASS_SCOPES } from "../protocol/doors/pass-scopes.js";

// The `route` need (schemas/needs.ts), in a module of its own so needs.ts stays under its size.

// A person's leave for this sandbox to route as them into another one (docs/architecture/account-routing.md, 2026-11-24):
// every scope but a report needs the pairing secret that person minted at the target and handed here, so the platform's
// pass alone opens nothing but an inbox. Only that person can press it: their editor, signed in to both sandboxes, mints
// the secret over there and stores it here. Met once this sandbox holds a secret for (target, person).
export const RouteNeedSchema = z.object({
    kind: z.literal("route"),
    target: z.string().min(1).max(40).describe("The target sandbox's tunnel id."),
    targetName: z.string().max(120).describe("Its name, as the platform gave it."),
    person: z.string().min(1).max(254).describe("The one person this sandbox would route as, and the only one who can allow it."),
    scopes: z.array(z.enum(PASS_SCOPES)).min(1).describe("What the routing is for: drop, read or task."),
    address: z.string().max(400).optional().describe("The target's address, as the platform gave it, which the card reaches it at."),
    from: z.string().max(40).optional().describe("This sandbox's own tunnel id, which the target keys the pairing on."),
});
export type RouteNeed = z.infer<typeof RouteNeedSchema>;
