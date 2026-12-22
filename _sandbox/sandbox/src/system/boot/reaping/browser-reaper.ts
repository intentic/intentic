import type { Logger } from "pino";

export interface ReaperBrowsers {
    readonly runningOwners: () => readonly string[];
    readonly idleNames: (now: number, idleMs: number) => readonly string[];
    // `reason` completes "closed because …", which the browser's agent is told on its next call.
    readonly close: (name: string, reason: string) => Promise<void>;
    // Ends the idle browsers no session is listed for, answering how many.
    readonly closeLeft: (idleMs: number, reason: string) => Promise<number>;
    readonly closeFor: (owner: string, idleOnly?: boolean) => Promise<void>;
}

// How long a browser rests at most while memory is short.
const PRESSURED_IDLE_MS = 2 * 60_000;

export const closeIdleBrowsers = async (
    browsers: ReaperBrowsers,
    now: number,
    idleMs: number,
    underPressure: (() => Promise<boolean>) | undefined,
    logger: Pick<Logger, "info">,
): Promise<void> => {
    const pressured = await underPressure?.() ?? false;
    const window = pressured ? Math.min(idleMs, PRESSURED_IDLE_MS) : idleMs;
    const reason = `it had not been used for ${String(Math.round(window / 60_000))} minutes${window < idleMs ? " and the sandbox was short of memory" : ""}`;
    const idle = browsers.idleNames(now, window);
    const [left] = await Promise.all([browsers.closeLeft(window, reason), ...idle.map((name) => browsers.close(name, reason))]);
    if (idle.length + left > 0) {
        logger.info({ count: idle.length + left, sessions: idle.slice(0, 10), left, pressured }, "reaper: closed idle browsers");
    }
};
