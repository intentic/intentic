import type { Ref } from "vue";
import { definePreference } from "@intentic/ui/preference";

// The reader's say over what the browser tab does, per browser like every display preference: a laptop that rings
// and a desktop that does not is a choice somebody makes on purpose. Only the default is ever left unwritten.
const onUnlessOff = (key: string): Ref<boolean> =>
    definePreference<boolean>({ key, read: (raw) => raw !== `off`, write: (value) => (value ? null : `off`) });
const offUnlessOn = (key: string): Ref<boolean> =>
    definePreference<boolean>({ key, read: (raw) => raw === `on`, write: (value) => (value ? `on` : null) });

// On unless turned off: a count in a tab's title is what every mail and chat app does, and asks nothing of anyone.
export const tabStatus = onUnlessOff(`ui-tab-status`);

// Off unless turned on: a page that makes noise nobody asked for is the fastest way to be muted for good.
export const chimeAsks = offUnlessOn(`ui-chime-asks`);

export const chimeFinished = offUnlessOn(`ui-chime-finished`);

// On unless turned off, unlike the two above: an alert is raised only for what is over in minutes, so one nobody hears is
// one that did nothing. It plays while the reader is here too (shell/alerts/alertWatch.ts).
export const chimeAlerts = onUnlessOff(`ui-chime-alerts`);

// The desktop app's own notifications (desktopSignal.ts): on unless turned off, the other way round from the chimes. In
// the app they are the only way news reaches a reader in another app, since no push reaches its window, and the system
// already holds the say over when not to: its Do Not Disturb, and its own switch for this app's notifications.
export const noticeAsks = onUnlessOff(`ui-notice-asks`);

export const noticeFinished = onUnlessOff(`ui-notice-finished`);
