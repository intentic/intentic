import { t } from "@intentic/ui/i18n";
import { computed, effectScope, watch } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { openDesktopLink } from "../../../app/environments/desktop";
import { linkOf } from "../../../lib/routes/links";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { startAgent } from "../../../models/fleet/agentActions";
import { drawsChat } from "../../../models/conversations/run/chatEcho";
import { conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { rememberTaskSent, takeTaskHandoff } from "./localTaskHandoff";

// The shell's root, or its workspace in either frame (an address from before frames names it too).
const inShell = (path: string): boolean => path === `/` || linkOf(path)?.page === `workspace`;

const SENT_DEADLINE_MS = 30_000;

const reportSent = (id: string): void => {
    rememberTaskSent(id);
    openDesktopLink(`intentic://first-task?do=sent&id=${encodeURIComponent(id)}`);
};

const reportFailed = (id: string, reason: string): void => {
    openDesktopLink(`intentic://first-task?do=failed&id=${encodeURIComponent(id)}&reason=${encodeURIComponent(reason)}`);
};

/** Wait until the conversation shows a turn in flight, errors, or the deadline passes. */
const waitForTurnStarted = (conversationId: string): Promise<boolean> =>
    new Promise((resolve) => {
        const conversation = conversations.value.find((entry) => entry.conversationId === conversationId);
        if (conversation === undefined) {
            resolve(false);
            return;
        }
        // A scope, not the watch's own stop: the message is usually drawn before startAgent returns, so the watch settles
        // this while it is still being made.
        const waiting = effectScope(true);
        const settle = (started: boolean): void => {
            window.clearTimeout(deadline);
            waiting.stop();
            resolve(started);
        };
        const deadline = window.setTimeout(() => settle(false), SENT_DEADLINE_MS);
        waiting.run(() =>
            watch(
                () =>
                    conversation.turn.streaming.value ||
                    conversation.status.value === `error` ||
                    conversation.turn.outbox.entries.value.length > 0 ||
                    conversation.transcript.messages.value.some((message) => message.role === `user`),
                (started) => {
                    if (started) {
                        settle(conversation.status.value !== `error`);
                    }
                },
                { immediate: true },
            ),
        );
    });

const runTask = async (handoff: { readonly id: string; readonly text: string }): Promise<void> => {
    const { warn } = useNotifications();
    // allow(agent-runs): written and sent on the desktop app's first screen, before this window opened
    const conversationId = startAgent(handoff.text);
    const started = await waitForTurnStarted(conversationId);
    if (started) {
        reportSent(handoff.id);
        return;
    }
    const reason = t(`local.firstTaskSendFailed`);
    warn(reason);
    reportFailed(handoff.id, reason);
};

let ready: (() => boolean) | undefined;

const tryRun = (): void => {
    if (ready?.() !== true) {
        return;
    }
    const handoff = takeTaskHandoff();
    if (handoff !== undefined) {
        void runTask(handoff);
    }
};

/** Sends the kept first task once this window can show a chat. Idempotent. `currentPath` is the router's to answer. */
export const startLocalTask = (currentPath: () => string): void => {
    if (ready === undefined) {
        const { user } = useAuth();
        const { activeSandboxId, reachable } = useSandbox();
        const canShow = computed(
            () =>
                user.value !== null &&
                activeSandboxId.value !== undefined &&
                reachable.value &&
                drawsChat.value &&
                inShell(currentPath()),
        );
        ready = () => canShow.value;
        watch(canShow, tryRun);
    }
    tryRun();
};
