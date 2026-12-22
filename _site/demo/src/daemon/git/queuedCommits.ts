import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { QueuedCommit, QueuedCommits } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { landedCommitMessage } from "@intentic/sandbox-contract/state/landed-commit";
import { refuse } from "@intentic/contract-serve";
import { listeners, OWNER, roster } from "../board/roster";
import { pushRuntime } from "../runtimePush";
import { graphOf } from "./gitGraph";
import { commit, gitChanges, stage } from "./gitIndex";
import { inGitView, viewKey } from "./gitView";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS, as the daemon keeps it (git/ops/queued-commits.ts), held for this page's
// life: one per copy, a press in a copy replacing the one waiting there. It commits with the demo's own commit the moment
// its conversation's landed message is written, read off the board as the daemon reads its card, and is withdrawn when
// that conversation writes none or is gone. Every move is pushed as the `intents` domain.

type Ending = Pick<QueuedCommit, `state`> & Partial<Pick<QueuedCommit, `why` | `message`>>;

const held = new Map<string, QueuedCommit>();
let pressed = 0;

const copyOf = (view: GitView | undefined): string => inGitView(view, viewKey);
const known = (id: string): boolean => roster.agents.some((agent) => agent.id === id);

const end = (record: QueuedCommit, ending: Ending): void => {
    held.set(record.id, { ...record, ...ending, settledAt: Date.now() });
};

// Commits what each of its repositories has staged, in the copy it was pressed in; refused over an unmerged path, as git is.
const commitIn = (record: QueuedCommit, message: string): Ending =>
    inGitView(record.view, () => {
        const listed = gitChanges().repos.filter((repo) => record.repos.includes(repo.repo));
        if (listed.some((repo) => repo.conflicted.length > 0)) {
            return { state: `refused`, why: `conflicts` };
        }
        const made = record.repos.map((repo) => commit(repo, message, undefined).committed);
        return made.includes(true) ? { state: `committed`, message } : { state: `refused`, why: `nothing-staged` };
    });

// Moves a waiting one on: it keeps waiting while its message is being written, else it commits or is withdrawn. True
// when it moved.
const step = (record: QueuedCommit): boolean => {
    const card = roster.agents.find((agent) => agent.id === record.origin);
    if (card === undefined || (record.view?.agent !== undefined && !known(record.view.agent))) {
        end(record, { state: `withdrawn`, why: `gone` });
        return true;
    }
    if (card.landedMessageDraft !== undefined && card.landedMessageDraft.outcome === undefined) {
        return false;
    }
    end(record, card.landedMessage === undefined ? { state: `withdrawn`, why: `unwritten` } : commitIn(record, landedCommitMessage(card.landedMessage)));
    return true;
};

// The board moved (a message written, a conversation gone): each waiting one is read again, after the move that
// called for it, as the daemon follows its events.
listeners.add((event) => {
    if (event.kind !== `agents`) {
        return;
    }
    queueMicrotask(() => {
        const moved = [...held.values()].filter((record) => record.state === `waiting`).map(step);
        if (moved.includes(true)) {
            pushRuntime(`intents`);
        }
    });
});

export const queueCommit = (view: GitView | undefined, origin: string, repos: readonly string[], message?: string): QueuedCommit => {
    for (const repo of repos) {
        inGitView(view, () => graphOf(repo));
    }
    if (!known(origin)) {
        return refuse(`Unknown conversation.`, 404);
    }
    const copy = copyOf(view);
    for (const record of held.values()) {
        if (copyOf(record.view) === copy) {
            held.delete(record.id);
        }
    }
    pressed += 1;
    const record: QueuedCommit = {
        id: `demo-queued-commit-${String(pressed)}`,
        origin,
        repos: [...new Set(repos)],
        queuedAt: Date.now(),
        by: OWNER.email,
        state: `waiting`,
    };
    if (view !== undefined) {
        record.view = view;
    }
    held.set(record.id, record);
    if (message === undefined) {
        step(record);
    } else {
        end(record, commitIn(record, message));
    }
    pushRuntime(`intents`);
    return held.get(record.id) ?? record;
};

// The demo's lands are over as they are pressed, so work "still landing" is here already: its files are staged as its chip
// stages them, and the commit waits on its message as any other, or goes at once with the reader's own.
export const queueLandingCommit = (view: GitView | undefined, origin: string, message: string | undefined): QueuedCommit => {
    const repos = inGitView(view, () => {
        for (const { repo } of gitChanges().repos) {
            stage(repo, { chip: origin });
        }
        return gitChanges().repos.flatMap(({ repo, staged, origins }) => (staged.some((row) => origins?.[row.path]?.includes(origin) === true) ? [repo] : []));
    });
    return queueCommit(view, origin, repos, message);
};

export const queuedCommits = (): QueuedCommits => ({ commits: [...held.values()] });

/** Takes back one still waiting, or puts away how one ended; an id it does not hold is already gone. */
export const dropQueuedCommit = (id: string): void => {
    if (held.delete(id)) {
        pushRuntime(`intents`);
    }
};
