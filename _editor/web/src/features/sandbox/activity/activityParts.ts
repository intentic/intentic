import { here, page } from "../../../lib/routes/links";

// Activity's three parts, by who can read each: the turns are the Activity extension's view, which a member sees
// narrowed to their own conversations; every command the judge checked and every request the privacy shield handled are
// a maintainer's, as the daemon refuses their logs below. In the query, as the Agent tab's parts are, so a settings page
// links straight to its record; the first writes no param. The audit trail was a fourth part from 2026-10-17 to
// 2026-12-20; it is a part of Records of its own now, and `?section=audit` here lands on it (SandboxActivity.vue).
export const ACTIVITY_PARTS = [`turns`, `commands`, `personal`] as const;
export type ActivityPart = (typeof ACTIVITY_PARTS)[number];

/** One part of Activity by address, in the reader's own frame and sandbox. */
export const activityPart = (part: ActivityPart): string =>
    here(page.sandboxSettings(`activity`, { query: { section: part === `turns` ? undefined : part } }));
