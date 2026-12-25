import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { APPROVAL_HOLD_MS } from "@intentic/sandbox-contract/policy/approvals-execution";
import { withApprovalHold } from "./approvals.routes.js";

const NOW = 1_700_000_000_000;

test.each<[PostApprovalSummary["status"], number | undefined, number | undefined]>([
    ["approved", undefined, NOW + APPROVAL_HOLD_MS],
    // A date somebody chose stands: a post an hour late is not made a minute later still.
    ["approved", NOW + 86_400_000, NOW + 86_400_000],
    ["approved", NOW - 3_600_000, NOW - 3_600_000],
    ["proposed", undefined, undefined],
    ["failed", undefined, undefined],
])("an item saved as %s, dated %p, goes at %p", (status, scheduledAt, goes) => {
    expect(withApprovalHold({ id: "p", kind: "post", platform: "x", content: "hello", status, scheduledAt }, NOW).scheduledAt).toBe(goes);
});
