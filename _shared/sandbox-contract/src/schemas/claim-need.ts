import { z } from "zod";

// The `claim` need (schemas/needs.ts), in a module of its own so needs.ts stays under its size.

// A project claimed for this sandbox (docs/architecture/account-routing.md): the owner's other sandboxes then report the
// problems they see in it here (`contacts report`), into this sandbox's issues inbox. Only the owner, signed in to the
// platform, writes a claim, so the agent proposes it and the owner's press makes it; one sandbox per project on an
// account, so a claim another sandbox held moves here.
export const ClaimNeedSchema = z.object({
    kind: z.literal("claim"),
    project: z.string().min(1).describe("The project, as its repository: github.com/owner/repo."),
    heldBy: z.string().optional().describe("The sandbox on the owner's account that claims it now, which a yes moves it from."),
});
export type ClaimNeed = z.infer<typeof ClaimNeedSchema>;
