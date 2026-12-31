import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { waitWords } from "../fields/waitWords";
import { visitorAnswersOf } from "../useAutomationForm";
import { isVisitorChat } from "../useAutomations";
import { t } from "../i18n.js";

export interface VisitorChatSummary {
    readonly origins: readonly string[];
    readonly answers: string;
    readonly access: string;
    readonly botCheck: string;
}

// The Visitor chat settings that decide whether the widget works at all: where it may be embedded, who answers, who
// may talk to it, and what stops a bot. Undefined for any other automation. Mirrors the visitor-chat extension's resolution (its
// public-config.ts): missing keys report as off, matching what is enforced.
export const visitorChatOf = (automation: AutomationSummary): VisitorChatSummary | undefined => {
    const fires = automation.trigger;
    if (fires.kind !== `listener` || !isVisitorChat(automation)) {
        return undefined;
    }
    const config = automation.webchat ?? {};
    const turnstileReady = config.turnstileSiteKey !== undefined && config.turnstileSecret !== undefined;
    return {
        origins: fires.allowedOrigins ?? [],
        answers: {
            agent: t(`automationRow.agentAnswers`),
            either: t(`automationRow.youThenAgent`, { wait: waitWords(config.agentAfterSeconds ?? 0) }),
            person: t(`automationRow.youAnswer`),
        }[visitorAnswersOf(config)],
        access: config.access === `google` ? t(`automationRow.googleSignInRequired`) : t(`automationRow.openToAnyone`),
        botCheck:
            config.antiBot === `turnstile` && turnstileReady
                ? `Turnstile`
                : config.antiBot === `turnstile`
                  ? t(`automationRow.turnstileUnfinished`)
                  : config.antiBot === `pow`
                    ? t(`automationRow.builtInBotCheck`)
                    : t(`automationRow.noBotCheck`),
    };
};
