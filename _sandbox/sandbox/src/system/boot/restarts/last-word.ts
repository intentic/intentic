import { errorMessage } from "@intentic/base/errors";
import type { GoingReason } from "@intentic/api-contract/ingress";
import type { Logger } from "pino";
import type { Config } from "../../../env.config.js";
import { callIngress } from "../../platform-client.js";
import type { ReadIntent } from "./restart-record.js";

/* THE SANDBOX'S LAST WORD (2026-12-31). The platform tells an owner whose sandbox went silent (api sandbox/silence/), so
 * a sandbox that stops because somebody or something meant it to says that first, over its connect token. One killed, or
 * whose computer lost its power, says nothing, which is what the message is for. */

// How long the word may take: it runs beside the teardown and never holds the exit longer than this.
const LAST_WORD_MS = 3_000;

const COMES_BACK: ReadonlySet<string> = new Set(["update", "swap", "recreate", "rebuild", "reshape"]);

/**
 * Why it goes, from what the stop was asked for. The daemon's own `stop` is its idle-stop (platform-presence.ts); a stop
 * nobody named is `docker stop` or the computer going down in order, which reads as a stop.
 */
export const goingReasonOf = (intent: Pick<ReadIntent, "by" | "action"> | undefined): GoingReason => {
    if (intent === undefined) {
        return "stop";
    }
    if (intent.action === "restart") {
        return "restart";
    }
    if (COMES_BACK.has(intent.action)) {
        return "update";
    }
    return intent.by === "daemon" ? "sleep" : "stop";
};

/** Says the last word, once, within LAST_WORD_MS. Never throws: a platform that cannot be reached is not waited for. */
export const sayLastWord = async (config: Config, why: GoingReason, logger: Pick<Logger, "info">): Promise<void> => {
    if (config.platform.url === "" || config.connectToken === "") {
        return;
    }
    try {
        await callIngress(config, { route: "sandboxGoing", input: { why }, signal: AbortSignal.timeout(LAST_WORD_MS) });
    } catch (error) {
        logger.info({ why, reason: errorMessage(error) }, "shutdown: the platform could not be told that this stop is meant");
    }
};
