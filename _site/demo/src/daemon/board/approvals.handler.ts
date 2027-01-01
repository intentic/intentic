import { refuse } from "@intentic/contract-serve";
import { APPROVAL_HOLD_MS } from "@intentic/sandbox-contract/policy/approvals-execution";
import { type ApprovalSummary, pastLimit, type PostLimit } from "@intentic/sandbox-contract/schemas/approvals";
import { carryOutDemoApprovals, demoApprovalFixes, demoApprovalMakers, demoApprovals, fixDemoApproval, removeDemoApproval, upsertDemoApproval } from "../../fixture/approvals";
import { capabilityList } from "../account/capabilities";
import { pushRuntimeChanged } from "../broadcast";
import { approveHooks, dismissHooks, hookRequests } from "./hooks";
import { type Doors, okAfter } from "../doors";

// What an X post is held to, as the daemon works it out (approvals/post-limits.ts): the social role posts from the brand's
// account, whose card says whether it may post longer. A post naming nobody has no account to raise.
const X_ACCOUNT = `x-brand`;
const limitOf = (item: ApprovalSummary): PostLimit | undefined => {
    if (item.kind !== `post` || item.platform !== `x` || item.status === `done` || item.status === `running`) {
        return undefined;
    }
    const held = { limit: 280, count: `weighted` } as const;
    if (item.actsAs === undefined) {
        return held;
    }
    const longer = capabilityList().capabilities.find((row) => row.id === X_ACCOUNT)?.config[`longPosts`] === `on`;
    return longer ? { ...held, limit: 25_000 } : { ...held, account: X_ACCOUNT };
};

const limits = (): Record<string, PostLimit> =>
    Object.fromEntries(
        demoApprovals().flatMap((item) => {
            const limit = limitOf(item);
            return limit === undefined ? [] : [[item.id, limit]];
        }),
    );

const save = (item: ApprovalSummary): void => {
    const held = limitOf(item);
    if (item.status === `approved` && item.kind === `post` && held !== undefined && pastLimit(item.content, held)) {
        refuse(`this post is past the ${held.limit} characters X takes: shorten it`, 412);
    }
    upsertDemoApproval(item);
    if (item.status === `approved`) {
        setTimeout(carryOut, APPROVAL_HOLD_MS);
    }
};
// The run a yes starts once its hold is over, done as soon as it starts.
const carryOut = (): void => {
    if (carryOutDemoApprovals()) {
        pushRuntimeChanged(`approvals`);
    }
};

export const approvalsDoors = {
    list: () => ({ approvals: [...demoApprovals()], invalid: [], postLimits: limits(), fixes: demoApprovalFixes(), madeIn: demoApprovalMakers() }),
    upsert: (item) => okAfter(() => save(item)),
    fix: ({ id }) => fixDemoApproval(id),
    remove: ({ id }) => okAfter(() => removeDemoApproval(id)),
    // The workspace's own Claude settings declare a formatter hook nobody has approved yet (daemon/hooks.ts).
    hookRequests,
    approveHooks: ({ digest }) => okAfter(() => approveHooks(digest)),
    dismissHooks: ({ digest }) => okAfter(() => dismissHooks(digest)),
} satisfies Doors<`approvals`>;
