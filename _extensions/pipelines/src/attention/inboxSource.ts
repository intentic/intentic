import type { InboxFinding, InboxFixPress, InboxMove, InboxShort, InboxSource } from "@intentic/extension-api";
import { ciFixConversationId, ciFixTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { isPipelineInFlight } from "@intentic/sandbox-contract/schemas/ci";
import type { FixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { type Breakage, toneOf } from "./attention";
import { ciBreakages, moveWords, refreshCiAttention, sentAgain } from "./ciAttention";
import { ciRunsQuery } from "../ciRunsQuery";
import { stepToTake } from "../fixes/ciFixes";
import { stanceSaid } from "../fixes/fixChip";
import { when } from "../fixes/when";
import { host } from "../host";
import { t } from "../i18n.js";
import { RUN_SIDE_VIEW, runInput, type RunRef } from "../runSide";
import { maintainer, startCiFix } from "../usePipelines";

/* CI'S BREAKAGES AS THE INBOX'S FINDINGS (2.81.0): each failing branch, failing main line and failed release, read by the
   tile's own rule (attention.ts) for whose move it is, with the fix agent speaking for it. A row opens the failed run's
   graph beside the Inbox (the run side view), which is where a run's detail lives; with the run gone from the board's
   window, the board on its repository. Its press is the board's Fix, on that run; where its agent left a step outside the
   repository (2027-01-01), both ways on from it: an agent takes the step, or the reader did and runs it again. Until then
   such a row had no press at all, only the step to read. The run it opens says the same over its graph, with the same
   presses (RunMove.vue): beside a docked chat the run takes the Inbox's place, so a press on the row alone was gone with it. */

// A repository's stuck queue stands beside whatever fails on the branch its newest run is of.
const breakageId = ({ repo, branch, kind }: Breakage): string =>
    kind === `no-runner` ? `${repo}\n${kind}` : `${repo}\n${branch}`;

// A fix its agent is done with, whose measure is a run: nobody's move, and gone when that run passes.
const clears = ({ kind, fixed, agent }: Breakage): boolean => kind === `handled` && fixed === `measuring` && agent !== undefined;

const moveOf = (breakage: Breakage): InboxMove => (breakage.kind !== `handled` ? `you` : breakage.agent === undefined || clears(breakage) ? `others` : `agent`);

const titleOf = (breakage: Breakage): string => {
    if (breakage.kind === `no-runner`) {
        const count = breakage.queued ?? 1;
        return t(`attention.queueStuck`, { count }, count);
    }
    if (breakage.release) {
        return t(`attention.releaseFails`, { branch: breakage.branch });
    }
    const workflow = breakage.run?.workflow;
    return workflow === undefined ? t(`attention.branchFails`, { branch: breakage.branch }) : t(`attention.workflowFails`, { workflow, branch: breakage.branch });
};

// What fails, then how and where: read down a list, the workflow or the branch tells two rows apart and "fails" does not.
const shortOf = ({ kind, release, branch, repo, run, queued = 1 }: Breakage): InboxShort => {
    if (kind === `no-runner`) {
        return { subject: t(`attention.short.queue`), detail: t(`attention.short.stuck`, { count: queued, repo }, queued) };
    }
    if (release) {
        return { subject: t(`attention.short.release`, { branch }), detail: t(`attention.short.releaseFailed`, { repo }) };
    }
    return run?.workflow === undefined
        ? { subject: branch, detail: t(`attention.short.branchFails`, { repo }) }
        : { subject: run.workflow, detail: t(`attention.short.workflowFails`, { branch, repo }) };
};

const clearsWords = ({ release, run, branch }: Breakage): string => {
    if (release) {
        return t(`attention.clearsRelease`);
    }
    return run?.workflow === undefined ? t(`attention.clearsBranch`, { branch }) : t(`attention.clearsWorkflow`, { workflow: run.workflow });
};

// What the row says without words: its press where nobody is on it, else how its agent stands.
const SAID_BY_ITS_ROW: ReadonlySet<Breakage["kind"]> = new Set([`unowned`, `handed-back`, `answer`, `review`]);

// The reader's move in the tile's words; a step outside the repository in the agent's own; for a fix that is in, what
// takes the row away; for a run that goes again by itself, when.
const owesOf = (breakage: Breakage): string | undefined => {
    if (clears(breakage)) {
        return clearsWords(breakage);
    }
    if (breakage.kind === `handled`) {
        if (breakage.fixed === `failed-again`) {
            return t(`attention.failedAgain`);
        }
        return breakage.rerunAt === undefined ? undefined : t(`attention.runnersRerun`, { when: when(breakage.rerunAt) });
    }
    return stepOf(breakage) ?? (SAID_BY_ITS_ROW.has(breakage.kind) ? undefined : moveWords(breakage));
};

// The step outside the repository its agent left the reader, which is what is left whatever that agent changed.
const stepOf = ({ kind, step }: Breakage): string | undefined => (kind === `outside` ? step : undefined);

// That step, while the reader can have an agent take it.
const stepOffered = (breakage: Breakage): string | undefined => {
    const step = breakage.run === undefined ? undefined : stepToTake(breakage.agent, stepOf(breakage));
    return step !== undefined && maintainer() ? step : undefined;
};

// The press that puts an agent on it, under the job it runs as (the backend's board.ts): main's one fix agent's, or a fix's.
const fixOf = (breakage: Breakage, stance: FixStance | undefined): InboxFinding["fix"] => {
    const role = breakage.main ? `pipeline-repair` : `pipeline-fix`;
    if (stepOffered(breakage) !== undefined) {
        return { label: t(`attention.doStep`), role };
    }
    if (breakage.run === undefined || (breakage.kind !== `unowned` && breakage.kind !== `handed-back`)) {
        return undefined;
    }
    return {
        label: stance?.retry === true ? t(`mainFailure.continueFix`) : t(`mainFailure.fixWithAgent`),
        role,
        attempt: stance === undefined ? undefined : { summary: stance.label, continuable: stance.retry },
        loud: toneOf(breakage) === `danger`,
    };
};

// The agent's stance on its row; "Fix landed" is not the word for a fix a newer run has failed on, nor "Nothing changed" for
// a step it left the reader.
const saidOf = (breakage: Breakage): FixStance | undefined => {
    const { agent, pushed, fixed } = breakage;
    if (agent === undefined) {
        return undefined;
    }
    const stance = stanceSaid(agent, pushed);
    if (stepOf(breakage) !== undefined) {
        return { ...stance, kind: `needs-you`, label: t(`pipelineRunRow.ownerStepChip`), hint: t(`pipelineRunRow.ownerStepNote`) };
    }
    return fixed === `failed-again` ? { ...stance, kind: `waiting`, label: t(`attention.failedAgainChip`), hint: t(`attention.failedAgain`) } : stance;
};

export const findingOf = (breakage: Breakage): InboxFinding => {
    const stance = saidOf(breakage);
    const step = stepOf(breakage);
    // A main line's one fix agent is named for the first run that failed, which the backend alone knows.
    const starts = breakage.kind === `unowned` && !breakage.main ? breakage.run : undefined;
    return {
        id: breakageId(breakage),
        facet: `ci`,
        title: titleOf(breakage),
        short: shortOf(breakage),
        where: breakage.repo,
        ref: breakage.run?.title,
        move: moveOf(breakage),
        owes: owesOf(breakage),
        // Drawn as plain text, so without the marks an agent puts around a name.
        outcome: step === undefined ? undefined : { step: step.replaceAll("`", ``) },
        severity: clears(breakage) ? `info` : toneOf(breakage),
        since: clears(breakage) ? breakage.agent?.updatedAt : breakage.since,
        clearing: clears(breakage) ? true : undefined,
        agent: breakage.agent === undefined || stance === undefined ? undefined : { conversationId: breakage.agent.id, stance: stance.kind, label: stance.label, hint: stance.hint },
        startsAs: starts === undefined ? undefined : ciFixConversationId(starts.repo, starts.runId),
        fix: fixOf(breakage, stance),
        // Once the step is taken, or the runners are back, running it again is what shows so, and what takes the row away.
        done:
            (step !== undefined || breakage.kind === `runners`) && breakage.run !== undefined && !isPipelineInFlight(breakage.run.status)
                ? { label: t(`pipelineRunRow.reRun`) }
                : undefined,
    };
};

const breakageById = (id: string): Breakage | undefined => ciBreakages().find((breakage) => breakageId(breakage) === id);

// The breakage a press acts on, with its run; gone from the board's window since the row was drawn, a refusal in words.
const pressedOn = (id: string): { readonly breakage: Breakage; readonly run: NonNullable<Breakage["run"]> } => {
    const breakage = breakageById(id);
    if (breakage?.run === undefined) {
        throw new Error(t(`attention.runGone`));
    }
    return { breakage, run: breakage.run };
};

/** Puts an agent on a breakage, as its press offered: a fix, or the step its last agent left. */
export const pressFix = async (id: string, press: InboxFixPress): Promise<void> => {
    const api = host();
    const { breakage, run } = pressedOn(id);
    try {
        await api.chat.launchAgent({ title: ciFixTitle(run), note: t(`pipelinesView.readingLogs`) }, () =>
            startCiFix(api, { run, pick: press.pick, mode: press.resume, booking: press.booking, step: stepOffered(breakage) }),
        );
    } finally {
        refreshCiAttention();
    }
};

/** Runs a breakage's run again. */
export const pressRerun = async (id: string): Promise<void> => {
    const { run } = pressedOn(id);
    await host().sandbox.rpc.ci.rerun({ repo: run.repo, runId: run.runId });
    sentAgain(run);
};

/** What a run owes the reader: the breakage whose newest failed run it is, while the next move is theirs. None for a run that
 *  passed, one a newer run speaks for, or one an agent is on. */
export const owedOn = ({ repo, runId }: RunRef): Breakage | undefined =>
    ciBreakages().find(({ kind, run }) => kind !== `handled` && run?.repo === repo && run.runId === runId);

export const pipelinesSource = (): InboxSource => ({
    view: `pipelines`,
    findings: () => ciBreakages().map(findingOf),
    open: (id) => {
        const api = host();
        const breakage = breakageById(id);
        if (breakage?.run !== undefined) {
            api.sideViews.open(RUN_SIDE_VIEW, runInput(breakage.run));
            return;
        }
        api.navigate(api.links.extension(`pipelines`, undefined, { query: { repo: breakage?.repo } }));
    },
    fix: pressFix,
    done: pressRerun,
    warm: () => [ciRunsQuery()],
});
