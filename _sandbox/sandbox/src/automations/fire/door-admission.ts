import { join } from "node:path";
import type { Services } from "../../composition.js";
import { rateWindow } from "../../store/rate-window.js";
import { doorDaysDocument, fileDayWindow } from "../../store/start-window.js";

// THE TWO CEILINGS EVERY DOOR A STRANGER CAN KNOCK ON HOLDS: a per-minute window per caller, so a loop on the other side
// cannot hammer it, and a per-day budget per automation, since every wake it lets through is billed to the owner. The
// Visitor chat (public-door.ts), an extension's public doors (extensions/backend/public-door.routes.ts, the bug intake's
// among them), the webhook (fire.routes.ts), channel listeners (listeners.ts) and a workflow's release gate
// (workflows/gate.routes.ts) all spend here, so the order and the counting cannot drift between them. The minute is in
// memory, each door's own; the day is on disk (store/start-window.ts), so no restart hands strangers a fresh one.

const RATE_WINDOW_MS = 60_000;

/** One door's minute, in memory: whether a caller is over it, counting the arrival when not. */
export const doorMinute = (): ((key: string, max: number, now: number) => boolean) => rateWindow(RATE_WINDOW_MS).limited;

/** Spends one from a door's day; true means over, and nothing was spent. `door` names it apart from every other kind's. */
export const overDailyCeiling = async (
    services: Pick<Services, "config">,
    door: `${"webhook" | "listener" | "door" | "gate"}:${string}`,
    max: number,
    now: number,
): Promise<boolean> => !(await fileDayWindow(join(services.config.historyRoot, doorDaysDocument.path)).spend(door, max, now));
