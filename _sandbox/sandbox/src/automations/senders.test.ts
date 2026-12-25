import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { automationConfig } from "../harness/route-stores.testing.js";
import { senderLane } from "./senders.js";

const mark = { id: "u-mark", name: "Mark" };
const bob = { id: "u-bob", name: "Bob", groups: ["r-staff"] };

const ROLE = { actsAs: "guest", runAs: "reception" };

// A rule's sender wears the rule's role, no role at all when it names none, and acts as the rule's service, else the
// automation's. Everybody else gets what `others` says, wearing the automation's own.
test.each([
    ["no rules at all", undefined, bob, { ...ROLE, requireApproval: false }],
    ["the first of two rules naming them", { rules: [{ ids: [mark.id], runAs: "staff" }, { ids: [mark.id], actsAs: "staff" }], others: "ignore" }, mark, { actsAs: undefined, runAs: "staff", requireApproval: false }],
    ["a rule by their group", { rules: [{ groups: ["r-staff"], actsAs: "staff" }], others: "ignore" }, bob, { actsAs: "staff", runAs: "reception", requireApproval: false }],
    ["a rule that holds its people", { rules: [{ ids: [mark.id], actsAs: "staff", requireApproval: true }], others: "allow" }, mark, { actsAs: "staff", runAs: "reception", requireApproval: true }],
    // A contact whose sandbox moved: its source vouches for the id it had.
    ["a rule by an id they have gone by", { rules: [{ ids: ["ops-old"], actsAs: "staff" }], others: "ignore" }, { id: "ops-new", name: "ops", aliases: ["ops-old"] }, { actsAs: "staff", runAs: "reception", requireApproval: false }],
    // A stranger wearing a staff member's display name.
    ["others: ignore", { rules: [{ groups: ["r-staff"] }, { ids: [mark.id] }], others: "ignore" }, { id: "u-impostor", name: "Bob" }, undefined],
    ["others: hold", { rules: [{ ids: [mark.id] }], others: "hold" }, bob, { ...ROLE, requireApproval: true }],
    ["others: allow", { rules: [{ ids: [mark.id] }], others: "allow" }, bob, { ...ROLE, requireApproval: false }],
] as [string, Automation["senders"], ListenerMessage["author"], ReturnType<typeof senderLane>][])("the lane of a sender under %s", (_case, senders, author, lane) => {
    expect(senderLane(automationConfig("desk", { ...ROLE, ...(senders === undefined ? {} : { senders }) }), author)).toEqual(lane);
});
