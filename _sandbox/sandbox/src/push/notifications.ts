import { legacyPathOf, page, topPath } from "@intentic/sandbox-contract/app-routes";
import { commandRunOutcome } from "@intentic/sandbox-contract/policy/command-run";
import { listenerChatId, type ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import type { ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { FINISHED_TAG, type PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { plainWords } from "@intentic/base/plain-words";
import type { BackupTrouble } from "@intentic/sandbox-contract/schemas/backup-trouble";
import type { CiDiskTrouble } from "@intentic/sandbox-contract/schemas/ci-disk";
import { DOUBT_NO_WORKSPACE } from "@intentic/sandbox-contract/schemas/device-backups";
import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";

// Every notification's fixed wording, kept out of the subsystems that trigger it so the vocabulary a user can receive
// lives in one place.
// - `tag` collapses a replacement onto its predecessor: one per waiting card or need, so two waiting at once both stay on
//   screen; one per conversation for a finished turn, per automation or repository for the rest.
// - `requireInteraction` is set only while the agent is blocked waiting on an answer.
// - `url` is built by the editor's own table (@intentic/sandbox-contract/app-routes). A page of the sandbox is written in
//   the form addresses had before frames (`legacyPathOf`), which every editor opens in the sandbox its reader had open
//   last; the sender names this sandbox in it once it knows its own id (push.ts `placedIn`).

// Trims a prompt to fit a lock screen without cutting mid-word.
const summarize = (prompt: string, limit = 90): string => {
    const flat = prompt.replace(/\s+/g, " ").trim();
    if (flat.length <= limit) {
        return flat;
    }
    const cut = flat.slice(0, limit);
    const lastSpace = cut.lastIndexOf(" ");
    return `${lastSpace > limit / 2 ? cut.slice(0, lastSpace) : cut}…`;
};

// Must match the route the web client uses to open a conversation: the bare address with `?conversation=`, which the
// editor's conversation-link guard reads (router/conversationLink.ts) and the Android app parses for its own screen.
export const conversationUrl = (conversationId: string, extra: { readonly need?: string } = {}): string =>
    topPath(`root`, {}, { conversation: conversationId, need: extra.need });

export const turnFinished = (conversationId: string, prompt: string, outcome: { ok: boolean; error?: string }): PushNotification => ({
    title: outcome.ok ? "Turn finished" : "Turn failed",
    body: outcome.ok ? summarize(prompt) : summarize(outcome.error ?? prompt),
    url: conversationUrl(conversationId),
    tag: `turn-${conversationId}`,
});

// Names a lock screen has room for, opened out.
const NAMED = 5;

/**
 * The chats that finished while their reader was away, as one notification (push/pace/pace.ts): the ones they asked for by
 * name, how many more only carried on by themselves, and how many are still at work. One tag, so it is rewritten rather
 * than joined by another.
 */
export const finishedSummary = (chats: readonly { readonly id: string; readonly title: string; readonly awaited: boolean }[], going: number): PushNotification => {
    const asked = chats.filter((chat) => chat.awaited);
    // With nothing they asked for among them, the names of what there is.
    const named = asked.length === 0 ? chats : asked;
    const more = named.length - NAMED;
    const aside = chats.length - named.length;
    const [only] = chats;
    const lines = [
        ...named.slice(0, NAMED).map(({ title }) => summarize(title === "" ? "Untitled chat" : title, 60)),
        ...(more > 0 ? [`and ${String(more)} more`] : []),
        ...(aside > 0 ? [`and ${String(aside)} that carried on by ${aside === 1 ? "itself" : "themselves"}`] : []),
        ...(going > 0 ? [`${String(going)} still running`] : []),
    ];
    return {
        title: chats.length === 1 ? "1 chat finished" : `${String(chats.length)} chats finished`,
        body: lines.join("\n"),
        url: chats.length === 1 && only !== undefined ? conversationUrl(only.id) : legacyPathOf(page.agents()),
        tag: FINISHED_TAG,
    };
};

// What a conversation left waiting on a person with no card of its own to answer, by why its card in Attention says it is
// there (sandbox-contract schemas/agent-board.ts BoardWhy); one that failed is `turnFinished`'s, in the failure's words.
const LEFT_WAITING = {
    held: { title: "A message is waiting for memory", named: "a message is waiting for memory", body: "The sandbox was short of memory and kept it back." },
    conflict: { title: "Changes could not land", named: "its changes could not land", body: "They clash with the workspace. Open it to settle them." },
    edits: { title: "Changes could not land", named: "your edits block its changes", body: "Your own uncommitted edits are in the way." },
    couldntLand: { title: "Changes could not land", named: "its changes could not land", body: "Landing them broke. Open it to see why." },
    leftOpen: { title: "Something was left for you", named: "something left for you", body: "It finished and left something only you can do or answer." },
    needsInput: { title: "A command needs your input", named: "a command needs your input", body: "It is waiting at a prompt." },
    none: { title: "An agent needs you", named: "needs you", body: "It stopped and is waiting on you." },
} as const;
export type LeftWaiting = keyof typeof LEFT_WAITING;
export const isLeftWaiting = (why: string): why is LeftWaiting => Object.hasOwn(LEFT_WAITING, why);

// Under the turn's own tag: it is what that turn came to, so it stands in for the word of its ending.
export const leftWaiting = (conversationId: string, why: LeftWaiting, conversationTitle: string | undefined): PushNotification => {
    const words = LEFT_WAITING[why];
    const who = summarize(conversationTitle ?? "", 40);
    return {
        title: who === "" ? words.title : `${who}: ${words.named}`,
        body: words.body,
        url: conversationUrl(conversationId),
        tag: `turn-${conversationId}`,
    };
};

// Long enough to read a short message whole on a phone that opens the notification out, as it would any chat's.
const SPOKEN_CHARS = 400;

/** What a person's assistant told them, in its own words. */
export const assistantSaid = (conversationId: string, words: string): PushNotification => ({
    title: "Your assistant",
    body: summarize(plainWords(words), SPOKEN_CHARS),
    url: conversationUrl(conversationId),
    tag: `turn-${conversationId}`,
});

// Each kind's words: `title` alone, `named` after the conversation's own title ("Fix the login redirect: permission
// needed"), and `body` for when the card's own line could not be read.
const AWAITING: Record<ParkKind, { readonly title: string; readonly named: string; readonly body: string }> = {
    plan: { title: "Plan ready for review", named: "plan ready for review", body: "The agent proposed a plan and is waiting for your approval." },
    question: { title: "The agent has a question", named: "a question for you", body: "It stopped to ask you something before continuing." },
    permission: { title: "Permission needed", named: "permission needed", body: "The agent is waiting for you to allow a tool it wants to run." },
    browser_help: {
        title: "The agent's browser needs you",
        named: "its browser needs you",
        body: "It hit something only a person can clear, a captcha or a sign-in step.",
    },
    terminal_help: {
        title: "The agent's terminal needs you",
        named: "its terminal needs you",
        body: "A command it started is waiting at a prompt only you can answer.",
    },
    capability_offer: {
        title: "The agent needs something connected",
        named: "something to connect",
        body: "It asked you to connect something it needs and is waiting for your answer.",
    },
    payment_offer: {
        title: "A payment needs your approval",
        named: "a payment to approve",
        body: "The agent wants to pay for something and nothing moves until you answer.",
    },
    card_offer: {
        title: "A card purchase needs your approval",
        named: "a card purchase to approve",
        body: "The agent wants a card for one purchase and none is made until you answer.",
    },
    page_ask: {
        title: "The agent is waiting on a page",
        named: "a page to answer",
        body: "It showed you a page to answer on and is waiting for what you choose.",
    },
    // Reaches the approvers the card names (awaiting-detail.ts), the only people whose press it takes.
    credential_offer: {
        title: "A credential needs a named approver",
        named: "a credential to release",
        body: "The agent is waiting for one of the people named on it to release a credential.",
    },
};

// The waiting card a notification names.
interface AwaitingCard {
    // Tags the notification, so a second waiting card stands beside the first instead of replacing it.
    readonly requestId: string;
    // What exactly it waits on, in one line: the question, the tool, the amount and where it goes. Absent for a card the
    // conversation's run does not show (awaiting-detail.ts).
    readonly detail?: string | undefined;
}

// Says who is waiting (the conversation's title) and on what (the card's line), each falling back to the kind's fixed
// words.
export const turnAwaiting = (conversationId: string, kind: ParkKind, card: AwaitingCard, conversationTitle?: string): PushNotification => {
    const words = AWAITING[kind];
    const who = summarize(conversationTitle ?? "", 40);
    const what = summarize(card.detail ?? "");
    return {
        title: who === "" ? words.title : `${who}: ${words.named}`,
        body: what === "" ? words.body : what,
        url: conversationUrl(conversationId),
        tag: `awaiting-${card.requestId}`,
        requireInteraction: true,
    };
};

// A need an agent raised: named, since "the agent needs something" is not something a
// person can decide about from a lock screen. One tag per need, so two needs from one conversation both stay on screen.
export const needRaised = (need: { readonly id: string; readonly conversationId: string; readonly title: string; readonly why?: string | undefined }, conversationTitle: string | undefined): PushNotification => ({
    title: conversationTitle === undefined || conversationTitle === "" ? `An agent needs: ${need.title}` : `${summarize(conversationTitle, 40)} needs: ${need.title}`,
    body: need.why === undefined || need.why === "" ? "Answer it in the chat, or on Asks." : summarize(need.why),
    url: conversationUrl(need.conversationId, { need: need.id }),
    tag: `need-${need.id}`,
    requireInteraction: true,
});

// A person named another with @ in a message to a conversation (conversations/people/take-part.ts): they take part in it
// from now on, and this says who brought them in and with what words. One tag per conversation, so a second mention there
// replaces the first rather than stacking.
export const mentionedYou = (conversationId: string, by: string, conversationTitle: string | undefined, text: string): PushNotification => ({
    title: conversationTitle === undefined || conversationTitle === "" ? `${by} mentioned you` : `${by} mentioned you in ${summarize(conversationTitle, 40)}`,
    body: summarize(text),
    url: conversationUrl(conversationId),
    tag: `mention-${conversationId}`,
});

// Sent when a push does not go through while the user is elsewhere.
// Title matches commandRunOutcome, the same wording the workspace card uses.
export const pushRefused = (run: PushRun): PushNotification => ({
    title: commandRunOutcome(run, "Push"),
    body: `${run.repo}: ${run.reason ?? run.command}`,
    url: legacyPathOf(page.workspace()),
    // Per repository: a workspace can push several, a new verdict replaces the old one for that repo.
    tag: `push-${run.repo}`,
    requireInteraction: true,
});

// An alert: what happened and how long it is worth answering, then the first words ready to
// go. Persistent, since it is the one push whose whole point is the next few minutes, and taken down when it is over.
export const alertRaised = (alert: Alert): PushNotification => ({
    title: summarize(alert.title, 80),
    body: `${String(Math.max(1, Math.round((alert.expiresAt - Date.now()) / 60_000)))} min left. ${summarize(alert.source?.quote ?? alert.choices[0]?.text ?? "")}`,
    url: alert.conversationId === undefined ? topPath(`root`) : conversationUrl(alert.conversationId),
    tag: `alert-${alert.id}`,
    requireInteraction: true,
});

export const alertEnded = (alert: Alert): PushNotification & { readonly tag: string } => ({
    title: summarize(alert.title, 80),
    body: alert.state === "answered" ? "Answered." : alert.state === "lapsed" ? "Its time ran out." : "No longer waiting.",
    url: alert.conversationId === undefined ? topPath(`root`) : conversationUrl(alert.conversationId),
    tag: `alert-${alert.id}`,
});

const gigabytes = (bytes: number): string => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

// The history volume under 10% or 5% free (system/resources/storage/disk-pressure.ts): how much is left, and what the
// sandbox already removed to make room. One tag, so the 5% word replaces the 10% one.
export const diskLow = (level: "low" | "critical", state: DiskPressure): PushNotification => {
    const percent = state.totalBytes > 0 ? Math.floor((state.freeBytes / state.totalBytes) * 100) : 0;
    const reaped =
        state.reaped === undefined || state.reaped.bytes === 0
            ? "No build output was left to remove."
            : `Removed ${gigabytes(state.reaped.bytes)} of build output from ${String(state.reaped.checkouts)} finished checkout(s).`;
    const limit = state.limitedBy === undefined ? "" : ` Windows drive ${state.limitedBy.drive} under the sandbox's engine has ${gigabytes(state.limitedBy.driveFreeBytes)} free.`;
    return {
        title: level === "critical" ? "The sandbox's disk is almost full" : "The sandbox's disk is getting full",
        body: `${gigabytes(state.freeBytes)} free (${String(percent)}%).${limit} ${reaped} Storage shows what is using the rest.`,
        url: legacyPathOf(page.sandboxSettings()),
        tag: "disk-low",
        requireInteraction: level === "critical",
    };
};

// Work stopped and never landed for a day or more (conversations/recall/fleet-left-off.ts), said once a day at most: one
// tag, so the day's count replaces yesterday's.
export const unlandedWork = (count: number, hours: number): PushNotification => ({
    title: count === 1 ? "A conversation's work was never landed" : `${String(count)} conversations' work was never landed`,
    body: `Stopped for over ${String(hours)} hours with work still on its branch. Land it, or archive what you no longer want.`,
    url: legacyPathOf(page.agents()),
    tag: "unlanded-work",
});

// A key a connection kept in clear in the tracked manifest, moved out of it (capabilities/credentials/tell-exposed.ts): the
// repository's history still has it, which only replacing the key ends. `what` says where it was typed, never its value.
export const connectionKeyExposed = (id: string, what: string): PushNotification => ({
    title: `Replace the key in ${id}`,
    body: `The history of the workspace's repository holds ${what}.`,
    url: legacyPathOf(page.capabilities()),
    tag: `credential-exposed-${id}`,
    requireInteraction: true,
});

// One of the owner's computers is gone (hosts/away/computer-away.ts): it said it was leaving (an uninstall, with what
// started it), or it has been away past the grace period. Persistent, so its return replaces it where it showed
// (`computerBack`, through PushSender.withdraw); one tag per computer, so the second word about it replaces the first.
const computerTag = (id: string): string => `computer-away-${id}`;

export const computerLeft = (id: string, left: { readonly removing: "agent" | "link"; readonly reason: string }): PushNotification => ({
    title: left.removing === "agent" ? `${id} was uninstalled` : `${id} disconnected from this sandbox`,
    body: summarize(left.reason, 160),
    url: legacyPathOf(page.devices()),
    tag: computerTag(id),
    requireInteraction: true,
});

export const computerAway = (id: string, awayForMs: number): PushNotification => ({
    title: `${id} has been away for ${String(Math.floor(awayForMs / 3_600_000))} hours`,
    body: "It may be off, offline or uninstalled. Devices shows it until it connects again.",
    url: legacyPathOf(page.devices()),
    tag: computerTag(id),
    requireInteraction: true,
});

export const computerBack = (id: string): PushNotification & { readonly tag: string } => ({
    title: `${id} is back`,
    body: "It is connected again.",
    url: legacyPathOf(page.devices()),
    tag: computerTag(id),
});

// A computer that hosts CI runners whose disk nothing keeps, or that cannot be kept (hosts/ci-disk/ci-disk-watch.ts). One
// tag per computer, so a worse word about it replaces the one before and its end replaces the last.
const ciDiskTag = (id: string): string => `ci-disk-${id}`;

const ciDiskTitle = (id: string, trouble: CiDiskTrouble): string => {
    switch (trouble.kind) {
        case "unkept":
            return `Nothing keeps ${id}'s CI disk`;
        case "stopped":
            return `${id}'s CI disk upkeep stopped`;
        case "failing":
            return `${id}'s CI disk upkeep is failing`;
        case "short":
            return `${id}'s CI disk stays short of space`;
        case "held":
            return `${id}'s CI runners are stopped: its disk is full`;
    }
};

export const ciDiskTrouble = (id: string, trouble: CiDiskTrouble, leftAlone: readonly string[], now: number): PushNotification => {
    const percent = Math.floor((trouble.freeBytes / Math.max(trouble.totalBytes, 1)) * 100);
    const space = `${trouble.drive} has ${gigabytes(trouble.freeBytes)} free (${String(percent)}%).`;
    const hours = Math.max(1, Math.round((now - trouble.since) / 3_600_000));
    const why = {
        unkept: `Run \`sudo $(command -v intentic-machine) ci-fleet install --user $USER\` where its runners are.`,
        stopped: `Its last report is ${String(hours)} hours old.`,
        failing: trouble.problem ?? "Every pass ends with an error.",
        short: "Everything CI can fetch again is gone already.",
        held: "They start again by themselves once it has room.",
    }[trouble.kind];
    const others = trouble.kind === "short" || trouble.kind === "held" ? leftAlone.slice(0, 2) : [];
    return {
        title: ciDiskTitle(id, trouble),
        body: summarize([space, why, ...(others.length === 0 ? [] : [`Not CI's: ${others.join("; ")}.`])].join(" "), 260),
        url: legacyPathOf(page.devices()),
        tag: ciDiskTag(id),
        requireInteraction: true,
    };
};

export const ciDiskOver = (id: string, drive: string, freeBytes: number): PushNotification & { readonly tag: string } => ({
    title: `${id}'s CI disk is kept again`,
    body: `${drive} has ${gigabytes(freeBytes)} free.`,
    url: legacyPathOf(page.devices()),
    tag: ciDiskTag(id),
});

// This sandbox's own backups on the computer that runs it (hosts/backup-care/backup-care.ts). One tag, so a worse word
// replaces the one before it and its end the last.
const BACKUP_CARE_TAG = "backup-care";

const backupTitle = (id: string, trouble: BackupTrouble): string => {
    switch (trouble.kind) {
        case "outsideNone":
        case "outsideOld":
            return `No recent backup outside ${id}`;
        case "old":
            return `No backup on ${id} for over a week`;
        case "doubted":
            return trouble.doubt === DOUBT_NO_WORKSPACE ? "The newest backup has no workspace in it" : "The newest backup holds less than the one before";
        case "restoreFailed":
            return "The newest backup did not restore";
        case "damaged":
            return trouble.outside === true ? `The backup outside ${id} is damaged` : `The backup on ${id} is damaged`;
    }
};

export const backupTrouble = (id: string, trouble: BackupTrouble, now: number): PushNotification => {
    const days = Math.max(1, Math.floor((now - trouble.since) / (24 * 3_600_000)));
    const why = {
        outsideNone: "Every backup of this sandbox is on that computer.",
        outsideOld: `The newest one is ${String(days)} days old. If that computer's disk fails, the days since are gone.`,
        old: `Daily backups are on there, and the newest is ${String(days)} days old.`,
        doubted: "The good ones before it are kept until you have looked.",
        restoreFailed: "A sample of it was restored to try it out.",
        damaged: "A part of it did not read back. Take a new one onto another drive.",
    }[trouble.kind];
    return {
        title: backupTitle(id, trouble),
        body: summarize([why, ...(trouble.said === undefined ? [] : [`${trouble.said}.`])].join(" "), 260),
        url: legacyPathOf(page.devices()),
        tag: BACKUP_CARE_TAG,
        requireInteraction: true,
    };
};

export const backupsInOrder = (id: string): PushNotification & { readonly tag: string } => ({
    title: "Backups are in order again",
    body: `This sandbox's backups on ${id} are what they should be.`,
    url: legacyPathOf(page.devices()),
    tag: BACKUP_CARE_TAG,
});

// Where every automation's news opens: the Automations view, which is the automations extension's own. Until 2026-11-04
// these pointed at `/automations`, a page the app does not have, so a tap opened nothing in particular.
const AUTOMATIONS_URL = legacyPathOf(page.extension(`automations`));

// An automation has no title of its own; uses its prompt, the same label the Automations page shows.
export const automationPending = (automationId: string, prompt: string): PushNotification => ({
    title: "Automation needs approval",
    body: summarize(prompt),
    url: AUTOMATIONS_URL,
    tag: `approval-${automationId}`,
    requireInteraction: true,
});

// Somebody writes to a source a person answers (a website's visitor, 2026-12-31): one notification per conversation,
// opening it on the Contacts page, by the id its source lists it under there.
export const personAwaited = (message: Pick<ListenerMessage, "provider" | "channelId" | "author" | "content">, automationId: string): PushNotification => ({
    title: `${summarize(message.author.name, 40)} is waiting for an answer`,
    body: summarize(message.content, 200),
    url: legacyPathOf(page.contacts(listenerChatId(message.provider, automationId, message.channelId))),
    tag: `awaited-${automationId}-${message.channelId}`,
    requireInteraction: true,
});

// Many new senders of one service flagged within an hour, so the sandbox starts no agent on anybody new there for a day
// (blocks/blocks-service.ts): said because it also keeps out whoever writes for the first time in good faith.
export const newcomersBlocked = (block: Pick<Block, "id" | "why">, service: string): PushNotification => ({
    title: `New senders on ${service} are paused`,
    body: `${block.why} Nobody new there starts an agent for 24 hours. Open Automations to let them in.`,
    url: AUTOMATIONS_URL,
    tag: `block-${block.id}`,
});

// A watch whose whole answer is this notification (target `notify`): what it watched for, and what its check saw. One tag
// per automation, so a watch that fires again replaces its last word rather than stacking.
export const automationFired = (
    automation: { readonly id: string; readonly note?: string | undefined; readonly prompt: string },
    saw: string | undefined,
): PushNotification => ({
    title: summarize(automation.note ?? `Automation ${automation.id} fired`, 60),
    body: saw === undefined || saw.trim() === "" ? summarize(automation.prompt) : summarize(saw),
    url: AUTOMATIONS_URL,
    tag: `automation-${automation.id}`,
});

// A watch that reached its deadline: said, because a watch that silently stops reads exactly like one still waiting.
export const automationExpired = (
    automation: { readonly id: string; readonly note?: string | undefined; readonly prompt: string },
    fired: boolean,
): PushNotification => ({
    title: fired ? "Watch ended" : "Watch gave up",
    body: `${summarize(automation.note ?? automation.prompt, 70)}: ${fired ? "it reached its end date and is switched off." : "it reached its end date without firing."}`,
    url: AUTOMATIONS_URL,
    tag: `automation-${automation.id}`,
});

// An automation the sandbox switched off itself after a streak of failed runs (run-fire.ts quarantineIfSpinning): which
// one, by the name its row shows, how many times it failed, and the last thing it failed with, since a chore that stops
// without a word reads exactly like one still running. Sent once, by the call that switched it off.
export const automationQuarantined = (automationId: string, failures: number, lastError: string | undefined): PushNotification => ({
    title: summarize(`Automation ${automationId} switched off`, 60),
    body: `It failed ${failures} times in a row.${lastError === undefined || lastError.trim() === "" ? "" : ` Last error: ${summarize(lastError, 120)}`}`,
    url: AUTOMATIONS_URL,
    tag: `automation-${automationId}`,
});

// Withdrawals: an ask that stopped waiting is replaced under its own tag (PushSender.withdraw), only on the devices its
// persistent notification reached. A replacement that shows something rather than a silent close, since browsers
// penalise a push that displays nothing; it carries no detail of the ask, which the lock screen already showed.
export const awaitingResolved = (conversationId: string, requestId: string): PushNotification & { readonly tag: string } => ({
    title: "No longer waiting",
    body: "The agent is not waiting on you anymore.",
    url: conversationUrl(conversationId),
    tag: `awaiting-${requestId}`,
});

export const needResolved = (need: { readonly id: string; readonly conversationId: string }): PushNotification & { readonly tag: string } => ({
    title: "No longer waiting",
    body: "This ask is settled.",
    url: conversationUrl(need.conversationId),
    tag: `need-${need.id}`,
});

// A paired phone. To whoever manages it: that time is asked for, or that it stopped
// being held (released, declined, silent, its access taken away). To whoever carries it: what came of what they asked.
export const phoneTimeAsked = (
    phone: string,
    ask: { readonly id: string; readonly minutes: number; readonly why?: string | undefined; readonly by: string },
    rule: string,
): PushNotification => ({
    title: `${String(ask.minutes)} more minutes asked for on ${phone}`,
    body: summarize(ask.why === undefined ? rule : `${rule}. ${ask.why}`),
    url: legacyPathOf(page.phones(phone)),
    tag: `phone-time-${ask.id}`,
    requireInteraction: true,
});

// An agent's change to a phone's rules, for whoever manages it: opened on Asks, since the conversation it was asked from
// may be private to the person the rules hold. Tagged as any need's, so it leaves the screen as the card settles.
export const phoneChangeAsked = (need: { readonly id: string; readonly why?: string | undefined }, phone: string): PushNotification => ({
    title: `A change to ${phone}'s rules is asked for`,
    body: need.why === undefined || need.why === "" ? "See what would change, and answer it on Asks." : summarize(need.why),
    url: legacyPathOf(page.extension("asks", undefined, { query: { ask: `need:${need.id}` } })),
    tag: `need-${need.id}`,
    requireInteraction: true,
});

export const phoneTimeSettled = (phone: string, ask: string): PushNotification & { readonly tag: string } => ({
    title: "No longer waiting",
    body: `The request for more time on ${phone} is settled.`,
    url: legacyPathOf(page.phones(phone)),
    tag: `phone-time-${ask}`,
});

export const phoneTimeAnswered = (phone: string, ask: { readonly id: string }, rule: string, minutes: number | undefined): PushNotification => ({
    title: minutes === undefined ? "No more time this time" : `${String(minutes)} more minutes`,
    body: summarize(rule),
    url: legacyPathOf(page.phones(phone)),
    tag: `phone-answer-${ask.id}`,
});

export const phoneAlert = (phone: string, what: string): PushNotification => ({
    title: phone,
    body: what,
    url: legacyPathOf(page.phones(phone)),
    // One tag per phone: a later word about it replaces the one before.
    tag: `phone-${phone}`,
});
