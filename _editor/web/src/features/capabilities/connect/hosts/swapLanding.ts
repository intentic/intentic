import type { RunningSandbox, SwapVerdict } from "@intentic/sandbox-contract/state/sandbox-build";
import { swapVerdict } from "@intentic/sandbox-contract/state/sandbox-build";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";

// What the sandbox answering right now runs, read fresh rather than from the page's cached reads, which predate the swap:
// its build and the moment its daemon started (/info `running`). HostRecreate reads it at the press and again while it
// follows, and the contract's swapVerdict says whether the swap landed, so a checkout build, whose version is 0.0.0
// before and after, lands like any other.

/** What answers now: its build, and when it booted. Undefined from an older daemon run without a name or an image. */
export const answering = async (): Promise<RunningSandbox | undefined> => (await sandboxRpc.system.info()).running;

/**
 * Where a swap aimed at `overlay` (a rebuild) or away from what answered at the press (`from`) stands by what answers
 * now, `wentDown` where the sandbox has been out of reach since. Where nothing read at the
 * press, or nothing said now, can tell, answering again after going quiet is the only sign there is.
 */
export const swapStanding = (
    aim: { readonly from: RunningSandbox | undefined; readonly overlay: string | undefined },
    running: RunningSandbox | undefined,
    wentDown: boolean,
): SwapVerdict => {
    if (running !== undefined && (aim.overlay !== undefined || aim.from !== undefined)) {
        return swapVerdict(aim, running);
    }
    return wentDown ? `landed` : `waiting`;
};
