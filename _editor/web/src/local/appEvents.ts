import { z } from "zod";

// What the desktop app's `window` CustomEvents carry into a local window (app/environments/local.ts names them), read
// back off a detail that crossed a process boundary: a shape this page has no answer for is nothing, never a guess.

const detailOf = <Detail>(event: Event, shape: z.ZodType<Detail>): Detail | undefined =>
    event instanceof CustomEvent ? shape.safeParse(event.detail).data : undefined;

const OpenDetail = z.object({ path: z.string().min(1) });

/** The entry an `intentic:open` names, relative to the window's folder; nothing for a detail of any other shape. */
export const openedPath = (event: Event): string | undefined => detailOf(event, OpenDetail)?.path;

const NavigateDetail = z.object({ path: z.string().startsWith(`/`) });

/** The route an `intentic:navigate` names (`/device`), for the local shell to take; nothing for any other shape. */
export const navigatedPath = (event: Event): string | undefined => detailOf(event, NavigateDetail)?.path;

const OpeningDetail = z.object({ stage: z.enum([`starting`, `shown`]) });

/** How far an `intentic:sandbox-opening` says the folder's sandbox has come; nothing for any other shape. */
export const openingStage = (event: Event): `starting` | `shown` | undefined => detailOf(event, OpeningDetail)?.stage;

const HolderDetail = z.object({ sandbox: z.boolean(), otherAccount: z.boolean(), owner: z.string().nullable() });

/** Whose the folder's sandbox is now, as an `intentic:holder` says; nothing for any other shape. */
export const heldAnew = (event: Event): z.infer<typeof HolderDetail> | undefined => detailOf(event, HolderDetail);
