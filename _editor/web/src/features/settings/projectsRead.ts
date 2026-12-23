import type { Loaded } from "@intentic/extension-api";

// The Projects list waits for both of its reads: said after the claims alone, "No project claimed yet" stood for a moment
// over the very repos it was about to offer, and the form below jumped as they came in (2026-12-23). A sandbox that is
// asleep (`held`) or cannot say what it holds is not waited for, since the claims are the account's own.
export const projectsRead = (claims: Loaded<unknown>, offered: Loaded<unknown>): Loaded<unknown> =>
    claims.state === `ready` && offered.state === `waiting` && offered.held !== true ? offered : claims;
