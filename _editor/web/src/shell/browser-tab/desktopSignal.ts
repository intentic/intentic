import { localPath } from "@intentic/sandbox-contract/app-routes";
import { t } from "@intentic/ui/i18n";
import { attentionReason } from "../../models/agent-status/agentStatus-attention";
import { agentDisplayTitle } from "../../models/agent-status/agentStatus-meta";
import type { AgentStanding } from "../../models/agent-status/agentStatus-standing";
import { fleet } from "../../models/fleet/useAgents-fleet";
import { heldWakes } from "../../models/fleet/useAgents-registry";
import { localFace } from "../../app/environments/local";
import { here, hereIn, page } from "../../lib/routes/links";
import { clearDesktopNotices, type DesktopNotice, desktopNotices, postDesktopNotice, withdrawDesktopNotice } from "../../app/environments/desktopNotices";
import { CHIME_GAP_MS } from "../../workbench/browser-tab/chimes";
import { noticeAsks, noticeFinished } from "../../workbench/browser-tab/tabPreferences";
import type { NewsItem } from "./fleetNews";

// The tab's news as the desktop app's notifications (desktop-app notice.rs): the one way this window reaches a reader
// who is in another app, since no push reaches it. The same news the chimes ring for (browserTab.ts), for the same
// reader, and nothing else:
// - one notification per agent that needs the reader, and per turn somebody started that finished, while they are away;
// - a burst (a workflow's agents all finishing together) is one notification counting them, not a column of them;
// - the system's sound for the first one only, never again within the chimes' own gap, and none at all when a chime
//   rings for it (the reader chose that sound);
// - an ask answered, or an ending read, elsewhere (the phone, another tab) is taken down, and everything is taken down the moment the reader
//   is back in the app, where the board says it all.
// Rejected (2026-10-02): a notification while the reader is in the app (the board and the tab already show it there),
// one for work starting, and one for an automation's or a subagent's turn finishing, which nobody is waiting on.

// Past this many at once, one notification counts them.
export const BURST = 3;

/** What one notification says, read off the fleet: an agent that needs the reader, or one whose turn finished. */
export interface NoticeSubject {
    readonly title: string;
    // The line under the title: what it needs, or that it finished.
    readonly line: string;
    readonly path: string;
}

export interface NoticeChoice {
    readonly asks: boolean;
    readonly finished: boolean;
    // A chime rings for this news (browserTab.ts), so no notification makes a sound of its own.
    readonly chimed: boolean;
    // Whether the system's sound may play now, outside the gap since the last one.
    readonly sound: boolean;
}

// The notifications for this news, in the order they go up: what needs the reader first.
export const noticesFor = (
    items: readonly NewsItem[],
    describe: (item: NewsItem) => NoticeSubject | undefined,
    choice: NoticeChoice,
): readonly DesktopNotice[] => {
    const notices: Omit<DesktopNotice, `silent`>[] = [];
    const group = (kind: DesktopNotice[`kind`], many: (count: number) => string): void => {
        const keyed = items.flatMap((item) => {
            const subject = item.kind === kind ? describe(item) : undefined;
            return subject === undefined ? [] : [[noticeKey(item), subject] as const];
        });
        if (keyed.length > BURST) {
            notices.push({ key: `${kind}:many`, kind, title: many(keyed.length), body: keyed.map(([, subject]) => subject.title).join(` · `), path: boardPath() });
            return;
        }
        for (const [key, subject] of keyed) {
            notices.push({ key, kind, title: subject.title, body: subject.line, path: subject.path });
        }
    };
    if (choice.asks) {
        group(`asks`, (count) => t(`shell.desktopSignal.manyAsks`, { count }, count));
    }
    if (choice.finished) {
        group(`finished`, (count) => t(`shell.desktopSignal.manyFinished`, { count }, count));
    }
    const sounds = choice.sound && !choice.chimed;
    return notices.map((notice, index) => ({ ...notice, silent: !sounds || index > 0 }));
};

const noticeKey = (item: NewsItem): string => `news:${item.id}`;

/** The notifications this page has up for news that stands no more: answered elsewhere, let go, or read on a phone. */
export const settledNotices = (posted: ReadonlySet<string>, standing: readonly NewsItem[]): readonly string[] => {
    const up = new Set(standing.map(noticeKey));
    return [...posted].filter((key) => key.startsWith(`news:`) && !up.has(key));
};

/* WHAT AN AGENT'S NOTIFICATION SAYS, read off the fleet as the board draws it. */

// Where a press opens it: the workspace, by the address a phone's push uses too; for an agent on this computer, the board
// of the window that said so, which the app brings back there (notice.rs).
export const conversationPath = (sandbox: string, id: string): string =>
    localFace() === undefined ? `/?${new URLSearchParams({ sandbox, conversation: id }).toString()}` : localPath(`agents`, {}, { query: { focus: id } });
const boardPath = (): string => (localFace() === undefined ? here(page.agents()) : localPath(`agents`));

// What the ask's line says: the reason the board's card gives (attentionReason), behind "Needs you".
const askLine = (agent: AgentStanding): string => {
    const reason = attentionReason(agent);
    return reason === undefined || reason === t(`agents.agentStatus.needsYou`) ? t(`shell.desktopSignal.needsYou`) : t(`shell.desktopSignal.needsYouFor`, { reason });
};

const describe = ({ source, kind, sandbox, about }: NewsItem): NoticeSubject | undefined => {
    if (source === `wake`) {
        const wake = heldWakes.value.find((entry) => entry.id === about);
        return wake === undefined
            ? undefined
            : { title: t(`shell.desktopSignal.heldTitle`), line: wake.title ?? t(`shell.desktopSignal.heldLine`), path: hereIn(sandbox, page.agents()) };
    }
    const agent = fleet.value.find((entry) => entry.id === about);
    if (agent === undefined) {
        return undefined;
    }
    return {
        title: agentDisplayTitle(agent),
        line: kind === `asks` ? askLine(agent) : t(`shell.desktopSignal.finished`),
        path: conversationPath(sandbox, about),
    };
};

/* WHAT IS UP, so what is settled can be taken down and the reader's return clears only what there is. */

// The notifications this page asked the app for, by key: one set per window, whichever sandbox each is about.
const posted = new Set<string>();
// When a notification of this page's last made a sound.
let soundedAt = Number.NEGATIVE_INFINITY;
// Whether this page has cleared once, which also clears what a page before it left up.
let clearedOnce = false;

/** Tells the desktop app this news, for a reader who is away. */
export const tellDesktop = (items: readonly NewsItem[], chimed: boolean, now: number = Date.now()): void => {
    if (!desktopNotices()) {
        return;
    }
    const notices = noticesFor(
        items,
        describe,
        { asks: noticeAsks.value, finished: noticeFinished.value, chimed, sound: now - soundedAt >= CHIME_GAP_MS || now < soundedAt },
    );
    for (const notice of notices) {
        if (!notice.silent) {
            soundedAt = now;
        }
        posted.add(notice.key);
        postDesktopNotice(notice);
    }
};

/** Takes down the notifications for news that is not among `standing` any more. */
export const settleDesktop = (standing: readonly NewsItem[]): void => {
    for (const key of settledNotices(posted, standing)) {
        posted.delete(key);
        withdrawDesktopNotice(key);
    }
};

/** The reader is back: everything this page put up goes. The first time, whatever a page before it left up goes too. */
export const readerBack = (): void => {
    if (posted.size === 0 && clearedOnce) {
        return;
    }
    clearedOnce = true;
    posted.clear();
    clearDesktopNotices();
};

/** Settings' "Send a test": one notification now, here or not, taken down with the rest once the reader is back. */
export const sendTestNotice = (): void => {
    const key = `test`;
    posted.add(key);
    postDesktopNotice({ key, kind: `asks`, title: t(`shell.desktopSignal.testTitle`), body: t(`shell.desktopSignal.testLine`), silent: false });
};
