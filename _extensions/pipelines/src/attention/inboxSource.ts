import type { InboxFinding, InboxFixPress, InboxMove, InboxSource } from "@intentic/extension-api";
import { ciFixConversationId, ciFixTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { FixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { type Breakage, toneOf } from "./attention";
import { ciBreakages, moveWords, refreshCiAttention } from "./ciAttention";
import { ciRunsQuery } from "../ciRunsQuery";
import { stanceSaid } from "../fixes/fixChip";
import { when } from "../fixes/when";
import { host } from "../host";
import { t } from "../i18n.js";
import { RUN_SIDE_VIEW, runInput } from "../runSide";
import { startCiFix } from "../usePipelines";

/* CI'S BREAKAGES AS THE INBOX'S FINDINGS (2.81.0): each failing branch, failing main line and failed release, read by the
   tile's own rule (attention.ts) for whose move it is, with the fix agent speaking for it. A row opens the failed run's
   graph beside the Inbox (the run side view), which is where a run's detail lives; with the run gone from the board's
   window, the board on its repository. Its press is the board's Fix, on that run. */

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

const clearsWords = ({ release, run, branch }: Breakage): string => {
    if (release) {
        return t(`attention.clearsRelease`);
    }
    return run?.workflow === undefined ? t(`attention.clearsBranch`, { branch }) : t(`attention.clearsWorkflow`, { workflow: run.workflow });
};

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
    return stepOf(breakage) ?? moveWords(breakage);
};

// The step outside the repository its agent left the reader, which is what is left whatever that agent changed.
const stepOf = ({ kind, step }: Breakage): string | undefined => (kind === `outside` ? step : undefined);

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
    const offered = (breakage.kind === `unowned` || breakage.kind === `handed-back`) && breakage.run !== undefined;
    // A main line's one fix agent is named for the first run that failed, which the backend alone knows.
    const starts = breakage.kind === `unowned` && !breakage.main ? breakage.run : undefined;
    return {
        id: breakageId(breakage),
        facet: `ci`,
        title: titleOf(breakage),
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
        fix: offered
            ? {
                  label: stance?.retry === true ? t(`mainFailure.continueFix`) : t(`mainFailure.fixWithAgent`),
                  // The job the press runs as (the backend's board.ts): main's one fix agent's, or a fix's.
                  role: breakage.main ? `pipeline-repair` : `pipeline-fix`,
                  attempt: stance === undefined ? undefined : { summary: stance.label, continuable: stance.retry },
                  loud: toneOf(breakage) === `danger`,
              }
            : undefined,
    };
};

const breakageById = (id: string): Breakage | undefined => ciBreakages().find((breakage) => breakageId(breakage) === id);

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
    fix: async (id: string, press: InboxFixPress): Promise<void> => {
        const api = host();
        const run = breakageById(id)?.run;
        // Gone from the board's window since the row was drawn.
        if (run === undefined) {
            throw new Error(t(`attention.runGone`));
        }
        try {
            await api.chat.launchAgent({ title: ciFixTitle(run), note: t(`pipelinesView.readingLogs`) }, () =>
                startCiFix(api, { run, pick: press.pick, mode: press.resume, booking: press.booking }),
            );
        } finally {
            refreshCiAttention();
        }
    },
    warm: () => [ciRunsQuery()],
});
