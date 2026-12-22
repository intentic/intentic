import type { Services } from "../../composition.js";
import { automationExpired } from "../../push/notifications.js";
import { automationAudience } from "../../push/push-audience.js";
import type { AutomationRecord } from "../automations-store.js";
import { tellConversation } from "./assistant-target.js";

// WHAT AN AUTOMATION DOES AT ITS END DATE: switch itself off, and say so where it would have fired.

// Its end date reached: switched off, its history says so, and whoever it was for hears it, since a watch that stops
// without a word reads exactly like one still waiting. Only the call that switches it off says so: one already off has
// ended (or was switched off by hand) and been told, and a "Run now" pressed on it must not tell anybody again. False
// when this call ended nothing.
export const expireAutomation = async (services: Services, automation: AutomationRecord): Promise<boolean> => {
    if ((await services.automations.setEnabled(automation.id, false)) !== "changed") {
        return false;
    }
    const fired = automation.watch?.firedAt !== undefined;
    const ended = new Date(automation.expiresAt ?? Date.now()).toISOString();
    await services.automations.recordRun(automation.id, {
        at: Date.now(),
        outcome: "skipped",
        detail: fired
            ? `Reached its end date (${ended}) and switched itself off.`
            : `Reached its end date (${ended}) without firing, and switched itself off.`,
    });
    const target = automation.target ?? { kind: "agent" as const };
    if (target.kind === "conversation" || target.kind === "assistant") {
        const told = await tellConversation(services, automation, target, "timeout", {}, String(automation.expiresAt));
        if (!told.ok) {
            services.logger.warn({ automation: automation.id, error: told.error }, "automation expiry could not be told to its conversation");
        }
        return true;
    }
    const notice = automationExpired(automation, fired);
    const to = automationAudience((id) => services.agents.entry(id), automation.createdBy);
    void (target.kind === "notify" ? services.pushSender.notify(notice, to) : services.pushSender.notifyIfAway(notice, to));
    return true;
};

// Past its end date a fire does nothing but end the automation; true when that is what happened.
export const endedInstead = async (
    services: Services,
    automation: AutomationRecord,
    cleared: "approval" | "both" | undefined,
    stream: { readonly failed: (reason: string) => void } | undefined,
): Promise<boolean> => {
    if (automation.expiresAt === undefined || automation.expiresAt > Date.now() || cleared === "both") {
        return false;
    }
    // Ended before (a press of "Run now" on it): nobody is told again, but the press is answered in its history.
    if (!(await expireAutomation(services, automation)) && cleared === "approval") {
        await services.automations.recordRun(automation.id, {
            at: Date.now(),
            outcome: "skipped",
            detail: `It reached its end date (${new Date(automation.expiresAt).toISOString()}): move the end date to run it again.`,
        });
    }
    stream?.failed("this automation reached its end date");
    return true;
};
