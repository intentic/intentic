import type { Services } from "../../composition.js";
import { onRuntimeChange } from "../../seams/runtime-feed.js";
import { nudgedPass } from "../../workload/nudged-pass.js";

// What moves a phone's rules with nobody asking: an organisation's rules arriving or changing, and a managed phone nobody
// has heard from. Each is an event or an instant already known (its last word plus the time it is given), so an idle
// sandbox wakes for neither.

/** Starts both; answers their stop. */
export const startPhoneRules = (services: Pick<Services, "phoneRules" | "phoneHub" | "orgPolicy" | "logger">): (() => void) => {
    const { phoneRules, logger } = services;
    const failed =
        (what: string) =>
        (err: Error): void =>
            logger.warn({ err }, `phone rules: ${what}`);
    const silent = nudgedPass((_now, due) => phoneRules.watchSilent(due), { failed: failed("looking for phones that went silent failed; it is tried again") });
    const stops = [
        services.orgPolicy.onChange(() => phoneRules.reissue()),
        services.phoneHub.watch((event) => {
            // Its last word is the moment it hung up, not the moment it dialled in.
            if (event.kind === "disconnected") {
                phoneRules.dropped(event.id).then(silent.nudge, failed("when a phone was last heard from could not be kept"));
            }
        }),
        onRuntimeChange((domains) => {
            if (domains.includes("phones")) {
                silent.nudge();
            }
        }, logger),
    ];
    silent.start();
    silent.nudge();
    return () => {
        silent.stop();
        for (const stop of stops) {
            stop();
        }
    };
};
