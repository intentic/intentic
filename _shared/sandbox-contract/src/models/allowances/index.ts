// An account's allowance groups and their windows (schemas/providers/allowances.ts): how readers build them, how ids are
// named, how a reading is walked and changed, and how a reading from before groups is placed in them.
export { allowanceGroups, type GroupSpec, type MeterSpec, nestGroup, spendsInto } from "./build.js";
export { byGroup, GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, idWords, PLAN_GROUP, periodToken, windowId } from "./ids.js";
export { legacyUsage, legacyWindowId, usageEventGroups, windowFor } from "./flat-readings.js";
export { groupOfWindow, mapWindows, placedWindows, windowById, windowDepth, windowsAbove, windowsOf, withWindows } from "./walk.js";
