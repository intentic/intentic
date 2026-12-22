import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import type { CompositionCore } from "../composition.js";
import { alertEnded, alertRaised } from "../push/notifications.js";
import { OPERATORS } from "../push/push-audience.js";
import { defineSlice } from "../seams/slice.js";
import { publishRuntimeMilestone } from "../seams/runtime-feed.js";
import { type AlertStore, createAlertStore } from "./alerts-store.js";

export interface AlertsSlice {
    // What needs a person's hand in the next few minutes (docs/architecture/alerts.md).
    readonly alerts: AlertStore;
}

export const alertsSlice = defineSlice<AlertsSlice>({
    build: ({ whole }: Pick<CompositionCore, "whole">) => ({
        alerts: createAlertStore({
            changed: () => publishRuntimeMilestone("alerts"),
            // The editor's own card reaches whoever is at a screen; the devices are for whoever is not.
            raised: (alert: Alert) => void whole().pushSender.notifyIfAway(alertRaised(alert), OPERATORS),
            // A tab open on a screen nobody looks at counts as present, so the devices hear of it all the same.
            nudged: (alert: Alert) => void whole().pushSender.notify(alertRaised(alert), OPERATORS),
            ended: (alert: Alert) => void whole().pushSender.withdraw(alertEnded(alert)),
        }),
    }),
    stop: ({ alerts }) => alerts.close(),
});
