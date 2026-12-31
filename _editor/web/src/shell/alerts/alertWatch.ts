import { type Alert, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import type { Disposable } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { writeClipboard } from "@intentic/ui";
import { onScopeDispose, watch } from "vue";
import { postDesktopNotice, withdrawDesktopNotice } from "../../app/environments/desktopNotices";
import { nativeSaysShell } from "../../app/environments/nativeApp";
import { useAuth } from "../../client/auth/useAuth";
import { ALERT_RINGS_AGAIN_AFTER, alertNews } from "../../models/alerts/alertDesk";
import { alertEdited, alertFolded, alertTouched, alertWords, goToAlert, keepAlertDrafts } from "../../models/alerts/alertDrafts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import { ringOnce } from "../../workbench/browser-tab/chimes";
import { readerHere } from "../../workbench/browser-tab/readerHere";
import { chimeAlerts, noticeAsks } from "../../workbench/browser-tab/tabPreferences";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { type NotificationInput, useNotifications } from "../../workbench/notifications/notifications";
import AlertCard from "./AlertCard.vue";
import MissedAlerts from "./MissedAlerts.vue";

// How an alert reaches somebody at a screen: its card over whatever they are doing, a sound
// though they are here, once more if they leave it alone, and the desktop app's own notification while they are in another
// app. A phone, and a reader away from every screen, is the daemon's push. What came of it is a receipt, since by then
// nothing is asked of anyone. One whose time ran out with nobody here stands until it is put away (MissedAlerts.vue).

const noticeKey = (id: string): string => `alert:${id}`;

// The app rings itself, over whichever of its screens is up; this page stays loaded behind them.
const ring = (): void => {
    if (chimeAlerts.value && !nativeSaysShell()) {
        void ringOnce(`alert`);
    }
};

// The shortcut exists while there is a card for it to go to, so its key is the page's own the rest of the time. Answers
// what takes it away again.
const bindShortcut = (standing: () => Alert | undefined): (() => void) => {
    let command: Disposable | undefined;
    watch(
        () => standing() !== undefined,
        (stands) => {
            command?.dispose();
            command = stands
                ? registerBuiltin(`alerts.goTo`, () => {
                      const alert = standing();
                      if (alert !== undefined) {
                          goToAlert(alert);
                      }
                  })
                : undefined;
        },
        { immediate: true },
    );
    return () => command?.dispose();
};

// Folded it is one line, so it takes a line's room; its frame is one through every state it goes through.
const cardOf = (alert: Alert): NotificationInput => ({
    kind: `alert`,
    title: alert.title,
    body: AlertCard,
    wide: !(isOpenAlert(alert) && alertFolded(alert)),
    story: `alert-${alert.id}`,
});

const missedCard = (count: number): NotificationInput => ({
    kind: `alert`,
    title: t(`alerts.missed.title`, { count }, count),
    body: MissedAlerts,
    story: `alerts-missed`,
});

export const startAlertWatch = (): void => {
    const { read, front, missed, ahead, putAway } = useAlertDesk();
    const { hold, report } = useNotifications();
    const { user } = useAuth();

    const stopHolding = hold(`alert`, () =>
        front.value !== undefined ? cardOf(front.value) : missed.value.length > 0 ? missedCard(missed.value.length) : undefined,
    );

    const unbindShortcut = bindShortcut(() => (front.value !== undefined && isOpenAlert(front.value) ? front.value : undefined));

    const again = new Map<string, ReturnType<typeof setTimeout>>();
    const quiet = (id: string): void => {
        clearTimeout(again.get(id));
        again.delete(id);
        withdrawDesktopNotice(noticeKey(id));
    };
    const raised = (alert: Alert, now: number): void => {
        ring();
        if (!readerHere.value && noticeAsks.value) {
            const quote = alert.source?.quote;
            postDesktopNotice({ key: noticeKey(alert.id), kind: `asks`, title: alert.title, silent: chimeAlerts.value, ...(quote === undefined ? {} : { body: quote }) });
        }
        const due = alert.raisedAt + (alert.expiresAt - alert.raisedAt) * ALERT_RINGS_AGAIN_AFTER - now;
        // allow(product-polling): one ring a third of the way through an alert's time, which no event marks for the page
        again.set(alert.id, setTimeout(() => !alertTouched(alert) && ring(), Math.max(0, due)));
    };
    const ended = (alert: Alert): void => {
        quiet(alert.id);
        // It ran out in front of the reader: its card said so to the second, and what came of it is said when it is known.
        if (alert.missed === true && readerHere.value) {
            putAway([alert]);
        }
        // Its time ran out under somebody's hands: what they typed is theirs to use still.
        if (alert.state === `lapsed` && alertEdited(alert)) {
            const words = alertWords(alert);
            report({ tone: `problem`, title: t(`alerts.news.ranOut`), detail: alert.title, actions: [{ label: t(`ui.action.copy`), run: async () => void (await writeClipboard(words)) }] });
        }
    };
    // Its raiser's own word for what came of it: to whoever answered, and to everyone here for one nobody did. A failure
    // stays on the card instead, with the words that did not go out, and so does whatever came of a missed one.
    const settled = (alert: Alert): void => {
        const { outcome, answer } = alert;
        const mine = answer?.by === undefined || answer.by === user.value?.email;
        if (outcome?.ok !== true || !mine || missed.value.some(({ id }) => id === alert.id)) {
            return;
        }
        const { url } = outcome;
        report({
            title: outcome.words,
            detail: alert.title,
            story: `alert-${alert.id}`,
            ...(url === undefined ? {} : { actions: [{ label: t(`ui.action.open`), run: () => void window.open(url, `_blank`, `noopener`) }] }),
        });
    };
    watch(
        read,
        (after, before) => {
            if (after === undefined) {
                return;
            }
            const now = Date.now() + ahead.value;
            const news = alertNews(before, after, now);
            for (const alert of news.raised) {
                raised(alert, now);
            }
            for (const alert of news.ended) {
                ended(alert);
            }
            for (const alert of news.settled) {
                settled(alert);
            }
            keepAlertDrafts(new Set(after.map((alert) => alert.id)));
        },
        { immediate: true },
    );

    // Back in the app, where the card itself stands.
    watch(readerHere, (here) => {
        if (here) {
            for (const id of again.keys()) {
                withdrawDesktopNotice(noticeKey(id));
            }
        }
    });

    onScopeDispose(() => {
        stopHolding();
        unbindShortcut();
        for (const id of again.keys()) {
            quiet(id);
        }
    });
};
