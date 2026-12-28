import { environment, has } from "../run.js";

/** Whether this desktop is sway, and answers `swaymsg`: how its windows are listed and its pointer moved. */
export const swayRunning = async (): Promise<boolean> =>
    (environment()["SWAYSOCK"] !== undefined || environment()["I3SOCK"] !== undefined) && (await has("swaymsg"));
