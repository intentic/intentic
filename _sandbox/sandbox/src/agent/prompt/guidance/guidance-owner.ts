import type { GuidanceFacts } from "./guidance-facts.js";
export const awayText = ({ away, runtime }: GuidanceFacts): string => {
    const defer = away?.questions === "defer";
    const active =
        away?.minutes === undefined
            ? "The owner said they were leaving, and nobody is at the editor."
            : `The owner is away: nobody has been at the editor for ${String(away.minutes)} minutes.`;
    const questions = defer
        ? "Question cards wait until the owner is back."
        : 'Question cards are answered automatically with the first option or the one marked "(Recommended)" until somebody is back.';
    const plans = runtime.planMode ? (defer ? " Plan approvals wait until the owner is back." : " Plans are approved automatically.") : "";
    return `${active} ${questions}${plans} Permission prompts, held commands and connection requests still wait for the owner.`;
};
export const proceedText = (_facts: GuidanceFacts): string =>
    "The owner has enabled proceeding without questions. This standing authorization excludes destructive and outward-facing actions (publishing, sending as the owner, payments, deploys and pushes).";
const QUEUED = "A queued call has not run. Only the owner can change the guardrails.";
export const postureText = ({ posture }: GuidanceFacts): string =>
    posture === "secure"
        ? `The owner's guardrails are Secure: actions a gate would ask about wait on a card. ${QUEUED}`
        : `The owner's guardrails are Comfort: proposals can apply immediately; steps requiring a person still wait. ${QUEUED}`;
