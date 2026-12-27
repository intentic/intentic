import type { DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { type DeviceSandboxPayload, swapServingSandbox } from "../../../../models/sandbox/devices/useDevices";
import { type DeviceUpdateRun, foldUpdateLine, settleUpdateRun, type StagedVerb, startUpdateRun } from "../../../../models/sandbox/devices/work/deviceUpdateStages";
import { quietOf, type RecreateAction, verbOf, workingWords } from "./recreateWords";
import type { RunningSandbox, SwapVerdict } from "@intentic/sandbox-contract/state/sandbox-build";
import { noticeFrom, type NoticeModel } from "@intentic/ui/async";
import { followReturn, type ReturnAt, type ReturnFollow } from "../../../../workbench/operations/followReturn";
import { operationKey, RestartUnsettled, type RunOptions } from "../../../../workbench/operations/operations";
import { answering, swapStanding } from "./swapLanding";

// ONE SWAP OF THE CONTAINER SERVING THIS PAGE, as a run: pressed from HostRecreate, or started by the sandbox itself once
// its agents went idle (idleRebuildWatch.ts). Either is followed (followReturn.ts) until the sandbox answers on what it
// was swapped onto, by the build and boot that answer (swapLanding.ts).

/** How a swap run from here ended well: the device answered in words, or the sandbox answers on what it was swapped onto. */
export type SwapEnd = { readonly said: string } | { readonly landed: true };

/**
 * Where a swap stands: what its computer says of it, as the steps every surface draws (DeviceUpdateProgress.vue), and the
 * restart it ends in. `run` is absent for one the sandbox started by itself, whose computer narrates to the daemon alone.
 */
export interface SwapAt {
    readonly run?: DeviceUpdateRun | undefined;
    readonly at?: ReturnAt | undefined;
}

export const SWAP = operationKey<SwapEnd, NoticeModel, SwapAt>()((slug: string) => `sandbox/${slug}/swap`);

/** A follow that stopped waiting, carrying the words for not knowing at that point: its restart may still come. */
class SwapGaveUp extends RestartUnsettled {}

// What answered when a follow began, read in the background: the build and boot a swap is told against.
// Unread, a rebuild is still told by its overlay, and anything else by the sandbox answering again after going quiet.
const pressedOn = (): (() => RunningSandbox | undefined) => {
    let from: RunningSandbox | undefined;
    void answering()
        .then((read) => {
            from = read;
        })
        // unread, the landing is told as swapStanding says for a sandbox that said nothing
        .catch(() => undefined);
    return () => from;
};
// Where a swap aimed at `overlay` (a rebuild) or away from what answered at the press stands, asked of what answers now.
export const standing = (overlay: string | undefined): ((at: Pick<ReturnAt, `wentDown`>) => Promise<SwapVerdict>) => {
    const pressed = pressedOn();
    return async (at) => swapStanding({ from: pressed(), overlay }, await answering(), at.wentDown);
};

/** A swap being followed: `landed` rejects with the words for how it did not. */
export interface SwapFollow extends Omit<ReturnFollow<never>, `ended`> {
    readonly landed: Promise<SwapEnd>;
}

/** Follows the swap aimed at `overlay`, or away from what answers now, from here until it landed or did not. */
export const followSwap = (overlay: string | undefined, on: Pick<Parameters<typeof followReturn>[0], `reachable` | `work` | `moved`>): SwapFollow => {
    const stands = standing(overlay);
    const { ended, ...follow } = followReturn<Exclude<SwapVerdict, `waiting`>>({
        ...on,
        landed: async (at) => {
            const verdict = await stands(at);
            // Back on the build it was pressed on is the swap come back without taking, but not while the device still
            // streams: a daemon that restarted mid-download is not the swap's ending.
            return verdict === `waiting` || (verdict === `unmoved` && at.work === `heard`) ? undefined : verdict;
        },
        gaveUp: (at) => {
            throw new SwapGaveUp(at.phase === `leaving` ? t(`capabilities.hostRecreate.lostBeforeRestart`) : t(`capabilities.hostRecreate.returnTimedOut`));
        },
    });
    const landed = ended.then((end): SwapEnd => {
        if (end === `unmoved`) {
            throw new SwapGaveUp(t(`capabilities.hostRecreate.cameBackUnmoved`));
        }
        return { landed: true };
    });
    // whoever awaits it hears the refusal; one raced past already by the device's own answer is no unhandled one
    landed.catch(() => undefined);
    return { ...follow, landed };
};

const OP: Record<RecreateAction, StagedVerb & DeviceSandboxOp> = { Update: `update`, Rebuild: `rebuild`, "Roll back": `rollback` };
// An update handed a recipe goes in as that recipe's rebuild, on the release the computer already downloaded.
const opOf = (action: RecreateAction, hash: string | undefined): StagedVerb & DeviceSandboxOp => (action === `Update` && hash !== undefined ? OP.Rebuild : OP[action]);
export const isAction = (tag: string | undefined): tag is RecreateAction => tag !== undefined && Object.hasOwn(OP, tag);

interface SwapRequest {
    readonly id: string;
    readonly slug: string;
    readonly action: RecreateAction;
    readonly hash: string | undefined;
    readonly resumeTurns: boolean;
    readonly withdraw: (() => Promise<void>) | undefined;
    readonly refresh: () => void;
}

export const swapRequest = ({
    id,
    slug,
    action,
    hash,
    resumeTurns,
    withdraw,
    refresh,
}: SwapRequest): RunOptions<SwapEnd, NoticeModel, SwapAt> => {
    const sandbox = activeSandboxId.value;
    const here = (): boolean => activeSandboxId.value === sandbox;
    const { reachable } = useSandbox();
    const what = workingWords(action);
    const didnt = t(`capabilities.hostRecreate.didntGoThrough`, { action: verbOf(action) });
    return {
        what,
        tag: action,
        progress: { run: startUpdateRun(opOf(action, hash), Date.now()) },
        // Said for the whole op, not just its restart: the machine gives no sign of which minute the swap falls in, and an
        // expectation costs nothing while the sandbox is still answering. The stream dying with no answer may be the
        // cutover, and this is what every other surface reads the silence by until the sandbox is back.
        endsInRestart: { quiet: quietOf(action) },
        failed: (error) => (error instanceof SwapGaveUp ? { tone: `warning`, title: error.message } : noticeFrom(error, didnt)),
        // The device's own words when it answered; a swap that landed is said in the hub row's words.
        done: (end) => (`said` in end ? end.said : undefined),
        task: async (report) => {
            if (sandbox === undefined || !here()) {
                throw new Error(didnt);
            }
            // One more thing known of its steps, folded into where the swap stands.
            const stepped = (next: (run: DeviceUpdateRun) => DeviceUpdateRun): void =>
                report.progress((was) => ({ ...was, run: was?.run === undefined ? undefined : next(was.run) }));
            // What this press is made on, read before the swap can move it.
            const follow = followSwap(hash, {
                reachable: () => (here() ? reachable.value : undefined),
                moved: (at) => report.progress((was) => ({ ...was, at })),
            });
            try {
                if (withdraw !== undefined) {
                    // a wait that could not be withdrawn is one this rebuild replaces anyway; its restart ends it
                    await withdraw().catch(() => undefined);
                }
                if (!here()) {
                    throw new Error(didnt);
                }
                const payload: DeviceSandboxPayload = {
                    ...(hash === undefined ? {} : { hash }),
                    onLine: (text, event) => {
                        report.line(text);
                        stepped((run) => foldUpdateLine(run, { text, event }, Date.now()));
                        follow.heard();
                    },
                };
                if (resumeTurns) {
                    payload.resumeTurns = true;
                }
                // The swap's own promise races the follow's, so a stream that never ends lets go once the swap has landed.
                const first = await Promise.race([
                    swapServingSandbox(id, slug, opOf(action, hash), payload).then((said): SwapEnd | undefined =>
                        said === undefined ? undefined : { said },
                    ),
                    follow.landed,
                ]);
                if (first !== undefined && `said` in first) {
                    stepped((run) => settleUpdateRun(run, true, false, Date.now()));
                    return first;
                }
                if (first === undefined) {
                    // The stream died with no answer, which may be the cutover: waited out by what answers.
                    follow.over();
                    await follow.landed;
                }
                // The open page kept drawing the turns the restart stopped as running: the fleet as the new daemon has it.
                if (here()) {
                    void refresh();
                }
                return { landed: true };
            } catch (error) {
                // Given up on is not known to have failed: its steps stay where they were last heard of.
                stepped((run) => settleUpdateRun(run, error instanceof SwapGaveUp, true, Date.now()));
                throw error;
            } finally {
                follow.stop();
            }
        },
    };
};
