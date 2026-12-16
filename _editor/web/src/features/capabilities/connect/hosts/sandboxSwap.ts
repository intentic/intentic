import type { DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";
import type { SandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { type DeviceSandboxPayload, swapServingSandbox } from "../../../../models/sandbox/devices/useDevices";
import { expectRestart } from "../../../../models/sandbox/live/sandboxRestart";
import { quietOf, type RecreateAction, verbOf, workingWords } from "./recreateWords";
import type { SwapVerdict } from "@intentic/sandbox-contract/state/sandbox-build";
import { noticeFrom, type NoticeModel } from "@intentic/ui/async";
import { operationKey, type RunOptions } from "../../../../workbench/operations/operations";
import { type Answered, answering, olderAnswer, swapStanding } from "./swapLanding";
import { followSwap, type SwapEnd, type SwapProgress, SwapGaveUp } from "./swapFollow";

export const SWAP = operationKey<SwapEnd, NoticeModel, SwapProgress>()((slug: string) => `sandbox/${slug}/swap`);

// What answers now: its build and boot, or what a daemon older than `running` says instead (swapLanding.ts).
const answered = async (overlay: string | undefined): Promise<Answered> => {
    const running = await answering();
    // compat(daemon<1.346.0): `running` on /info
    return running === undefined ? await olderAnswer(overlay) : { running };
};
// What answered when a follow began, read in the background: the build and boot, or the version, a swap is told against.
// Unread, a rebuild is still told by its overlay, and anything else by the sandbox answering again after going quiet.
const pressedOn = (): (() => Answered | undefined) => {
    let from: Answered | undefined;
    void answered(undefined)
        .then((read) => {
            from = read;
        })
        // allow(silent-catch): unread, the landing is told as swapStanding says for a sandbox that said nothing
        .catch(() => undefined);
    return () => from;
};
// Where a swap aimed at `overlay` (a rebuild) or away from what answered at the press stands, asked of what answers now.
export const standing =
    (overlay: string | undefined, pressed = pressedOn()) =>
    async (now: SwapProgress): Promise<SwapVerdict> =>
        swapStanding({ from: pressed(), overlay }, await answered(overlay), now);

const OP: Record<RecreateAction, DeviceSandboxOp> = { Update: `update`, Rebuild: `rebuild`, "Roll back": `rollback` };
export const isAction = (tag: string | undefined): tag is RecreateAction => tag !== undefined && Object.hasOwn(OP, tag);

interface SwapRequest {
    readonly scope: SandboxScope;
    readonly id: string;
    readonly slug: string;
    readonly action: RecreateAction;
    readonly hash: string | undefined;
    readonly resumeTurns: boolean;
    readonly withdraw: (() => Promise<void>) | undefined;
    readonly refresh: () => void;
}

export const swapRequest = ({
    scope,
    id,
    slug,
    action,
    hash,
    resumeTurns,
    withdraw,
    refresh,
}: SwapRequest): RunOptions<SwapEnd, NoticeModel, SwapProgress> => {
    const sandbox = scope.id.value;
    const here = (): boolean => scope.id.value === sandbox && scope.at() === undefined;
    const what = workingWords(action);
    const quiet = quietOf(action);
    const didnt = t(`capabilities.hostRecreate.didntGoThrough`, { action: verbOf(action) });
    return {
        what,
        tag: action,
        progress: { streaming: true, severed: false, wentDown: false },
        failed: (error) => (error instanceof SwapGaveUp ? { tone: `warning`, title: error.message } : noticeFrom(error, didnt)),
        // The device's own words when it answered; a swap that landed is said in the hub row's words.
        done: (end) => (`said` in end ? end.said : undefined),
        task: async (report) => {
            if (sandbox === undefined || !here()) {
                throw new Error(didnt);
            }
            // What this press is made on, read before the swap can move it.
            const follow = followSwap({
                reachable: () => scope.reachable.value,
                here,
                verdict: standing(hash),
                streaming: true,
                progress: report.progress,
            });
            // Armed for the whole op, not just its restart: the machine gives no sign of which minute the swap falls in,
            // and an expectation costs nothing while the sandbox is still answering.
            const working = expectRestart({ sandbox, id: `recreate`, what, quiet });
            try {
                if (withdraw !== undefined) {
                    // allow(silent-catch): a wait that could not be withdrawn is one this rebuild replaces anyway; its restart ends it
                    await withdraw().catch(() => undefined);
                }
                if (!here()) {
                    throw new Error(didnt);
                }
                const payload: DeviceSandboxPayload = {
                    ...(hash === undefined ? {} : { hash }),
                    onLine: (line) => {
                        report.line(line);
                        follow.heard();
                    },
                };
                if (resumeTurns) {
                    payload.resumeTurns = true;
                }
                // The swap's own promise races the follow's, so a stream that never ends lets go once the swap has landed.
                const first = await Promise.race([
                    swapServingSandbox(id, slug, OP[action], payload).then((said): SwapEnd | undefined =>
                        said === undefined ? undefined : { said },
                    ),
                    follow.landed.then((): SwapEnd => ({ landed: true })),
                ]);
                if (first !== undefined && `said` in first) {
                    return first;
                }
                if (first === undefined) {
                    // The stream died with no answer, which may be the cutover. Handed to the sandbox's own return: nothing
                    // here sees the container come up, and that record is what every other surface reads the silence by
                    // until it does.
                    working();
                    expectRestart({ sandbox, id: `recreate`, what, quiet, untilAnswered: true });
                    follow.streamDied();
                    await follow.landed;
                }
                // The open page kept drawing the turns the restart stopped as running: the fleet as the new daemon has it.
                if (here()) {
                    void refresh();
                }
                return { landed: true };
            } finally {
                follow.stop();
                working();
            }
        },
    };
};
