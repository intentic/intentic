import { accessFence, type Fence, fenceAllows } from "@intentic/sandbox-contract/policy/fence-paths";
import type { MemberSelf } from "@intentic/sandbox-contract/schemas/members";
import { type MemberTier, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";

// WHERE THE SIGNED-IN PERSON MAY CHANGE FILES BY HAND, as folders: the daemon's own answer (the sandbox's
// auth/caller-fence.ts `callerEditFence`) over the same facts, so a write verb is offered exactly where it will be
// taken. A writer's `edit` names folders, and a folder grants its whole subtree.
// Undefined is everywhere the person sees (the tree already lists nothing else); `[]` is nowhere.

/**
 * The edit fence for a tier and the person's own access answer. One not known yet answers nowhere, so a write verb stays
 * out until it is.
 */
export const editFenceOf = (tier: MemberTier, self: Pick<MemberSelf, "edit"> | undefined): Fence => {
    if (tierAtLeast(tier, `maintainer`)) {
        return undefined;
    }
    if (!tierAtLeast(tier, `writer`) || self === undefined || self.edit === `none`) {
        return [];
    }
    if (self.edit === `all`) {
        return undefined;
    }
    // compat(daemon<1.481.0): an older sandbox names areas, whose folders only it knows: offered, and refused where it is.
    return self.edit.some((entry) => !entry.endsWith(`/`)) ? undefined : accessFence(self.edit);
};

/** Whether the fence lets the person change `path` (workspace-relative; "" is the root) or anything under it. */
export const fenceWrites = (fence: Fence, path: string): boolean => fenceAllows(fence, path);

/** Whether the fence lets the person change anything at all. */
export const writesSomewhere = (fence: Fence): boolean => fence === undefined || fence.length > 0;
