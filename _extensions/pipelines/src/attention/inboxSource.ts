import type { InboxFinding, InboxFixPress, InboxMove, InboxSeverity, InboxSource } from "@intentic/extension-api";
import { ciFixTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Breakage } from "./attention";
import { ciBreakages, refreshCiAttention } from "./ciAttention";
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
export const breakageId = ({ repo, branch, kind }: Pick<Breakage, `repo` | `branch`> & { readonly kind?: Breakage[`kind`] }): string =>
    kind === `no-runner` ? `${repo}\n${kind}` : `${repo}\n${branch}`;

const moveOf = (breakage: Breakage): InboxMove => (breakage.kind !== `handled` ? `you` : breakage.agent === undefined ? `others` : `agent`);

// The tile's tone per row: danger for what is broken with nobody on it, a warning for a step or a stall the reader carries
// and for a breakage an agent is still fixing, the resting tone for a review, an answer or a push.
const severityOf = (breakage: Breakage): InboxSeverity => {
    switch (breakage.kind) {
        case `unowned`:
        case `handed-back`:
            return `danger`;
        case `outside`:
        case `stalled`:
        case `runners`:
        case `no-runner`:
        case `handled`:
            return `warning`;
        default:
            return `info`;
    }
};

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

// The reader's move in the tile's words; a step outside the repository in the agent's own; for a run that goes again by
// itself, when.
const owesOf = (breakage: Breakage): string | undefined => {
    if (breakage.kind === `handled`) {
        return breakage.rerunAt === undefined ? undefined : t(`attention.runnersRerun`, { when: when(breakage.rerunAt) });
    }
    if (breakage.kind === `outside` && breakage.step !== undefined) {
        return breakage.step;
    }
    return breakage.kind === `push` && breakage.release ? t(`attention.releaseAgain`) : t(`attention.${breakage.kind}`);
};

export const findingOf = (breakage: Breakage): InboxFinding => {
    const stance = breakage.agent === undefined ? undefined : stanceSaid(breakage.agent, breakage.pushed);
    const offered = (breakage.kind === `unowned` || breakage.kind === `handed-back`) && breakage.run !== undefined;
    return {
        id: breakageId(breakage),
        facet: `ci`,
        title: titleOf(breakage),
        where: breakage.repo,
        ref: breakage.run?.title,
        move: moveOf(breakage),
        owes: owesOf(breakage),
        severity: severityOf(breakage),
        since: breakage.since,
        agent: breakage.agent === undefined || stance === undefined ? undefined : { conversationId: breakage.agent.id, stance: stance.kind, label: stance.label, hint: stance.hint },
        fix: offered
            ? {
                  label: stance?.retry === true ? t(`mainFailure.continueFix`) : t(`mainFailure.fixWithAgent`),
                  // The job the press runs as (the backend's board.ts): main's one fix agent's, or a fix's.
                  role: breakage.main ? `pipeline-repair` : `pipeline-fix`,
                  attempt: stance === undefined ? undefined : { summary: stance.label, continuable: stance.retry },
                  loud: true,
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
