import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { onScopeDispose, watch } from "vue";
import { SHARED_SCOPE } from "../../app/workspaceScope";
import { operationsUnder } from "../../workbench/operations/operations";
import { followPushes, heldPushes, PUSH_RUNS, type PushFailure, type PushProgress, type PushSandbox } from "../workspace/push/pushOperation";
import { useChanges } from "./useChanges";
import { heardRefusal, type ReadRepos, restoreVerdict, settleStandingVerdict } from "./usePushFlow";

// A PUSH'S VERDICT, WHEREVER THE READER IS AND WHATEVER BECAME OF THE WINDOW THAT PRESSED IT. The push flow
// (usePushFlow.ts) asks about a refusal of a push it sent; this runner, one per sandbox the reader is on, does the rest:
//
// - a push this window did not send is followed as it starts (pushOperation.ts `followPushes`), from any copy and
//   whoever sent it: another window or computer, or backing up by itself, so Push holds while it goes;
// - one of those that comes back refused raises the same question, filed against its repository in its copy as the
//   flow's own would be, unless backing up sent it: the backup status says those;
// - the refusals the sandbox still holds when the reader arrives (it keeps each copy's last push until the next) come
//   back as the standing verdict, so a reload does not forget a refusal nobody has answered;
// - a standing verdict is settled here, against the copy it is about, read for as long as it stands. It used to be
//   settled by the rail for the shared tree and by the Changes panel only while it showed that copy, so a refusal from an
//   agent's copy kept its badge after the repo was pushed from a terminal, once the reader had left the panel.

// One string per ended push the ledger holds, so the watch below moves when one ends, not whenever the list is rebuilt.
const endedPushes = (): string =>
    operationsUnder<PushRun, PushFailure, PushProgress>(PUSH_RUNS)
        .filter((run) => run.state !== `running`)
        .map((run) => `${run.key}@${run.startedAt}`)
        .join(`\n`);

/** Follows the pushes and verdicts of `sandbox`, for as long as the runner's scope lives. `read` is useChanges. */
export const startPushVerdicts = (sandbox: PushSandbox, read: ReadRepos = useChanges): void => {
    settleStandingVerdict(read);

    // Every push that ended before this runner started has been answered already, by the flow that sent it or by the
    // runner before this one: only the ones that end from here on are news.
    const heard = new Set(endedPushes().split(`\n`));
    watch(
        endedPushes,
        () => {
            for (const run of operationsUnder<PushRun, PushFailure, PushProgress>(PUSH_RUNS)) {
                const id = `${run.key}@${run.startedAt}`;
                if (run.state === `running` || heard.has(id)) {
                    continue;
                }
                heard.add(id);
                const settled = run.failure?.run;
                if (run.state === `failed` && settled !== undefined) {
                    heardRefusal(settled, run.progress?.view ?? SHARED_SCOPE);
                }
            }
        },
        // As the run ends: the push flow's own send is still out then, which is how its refusal is told from another's.
        { flush: `sync` },
    );

    const here = new AbortController();
    onScopeDispose(() => here.abort());
    heldPushes(sandbox).then(
        (held) => {
            if (!here.signal.aborted) {
                restoreVerdict(held);
            }
        },
        (cause: unknown) => console.warn(`push: could not read the verdicts the sandbox holds`, cause),
    );
    void followPushes(sandbox, here.signal);
};
