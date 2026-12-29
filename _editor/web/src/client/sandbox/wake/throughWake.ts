import { sleep, within } from "@intentic/base/async";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { unanswered } from "../unheard";
import { whenAnswering } from "./sandboxAway";
import { WAKE_FAST_RETRY_MS } from "./wakeWindow";

// Between two asks where this page has not noticed yet that the sandbox is away: its own next dial is due by then.
const ASK_AGAIN_MS = 1_000;

/**
 * What the open sandbox answers `ask`, which is put to it again for as long as it may be on its way up from sleep. For a page
 * that opens on something of a sandbox that sleeps (2026-12-29): it asks before its first dial has found that out, and the
 * edge's "Request failed (502)" was the last word on an app whose sandbox was up ten seconds later. Only for what is as well
 * asked twice. The last failure once that is too long, or as soon as it is of no use (`isOver`): nobody waits any more, or
 * nothing wakes it. Any other failure at once.
 */
export const throughWake = async <T>(ask: () => Promise<T>, isOver: () => boolean = () => false): Promise<T> => {
    const until = Date.now() + WAKE_FAST_RETRY_MS;
    // allow(product-polling): what is waited for is the connection's own word that the sandbox answers; the pause before it is a retry's, for a page whose connection has not noticed yet
    for (;;) {
        try {
            return await ask();
        } catch (error) {
            if (!unanswered(error, activeSandboxId.value) || Date.now() >= until || isOver()) {
                throw error;
            }
            await sleep(ASK_AGAIN_MS);
            await within(
                whenAnswering(() => undefined, isOver),
                Math.max(0, until - Date.now()),
                undefined,
            );
            if (isOver()) {
                throw error;
            }
        }
    }
};
