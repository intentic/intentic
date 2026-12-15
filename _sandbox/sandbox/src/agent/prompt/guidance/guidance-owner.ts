import type { GuidanceFacts } from "./guidance-facts.js";
export const nightText = (facts: GuidanceFacts): string => {
    const until = facts.night?.until ?? "morning";
    const questions =
        facts.night?.questions === "defer"
            ? "Question cards wait until morning."
            : 'Question cards are answered automatically with the first option or the one marked "(Recommended)".';
    const plans = facts.runtime.planMode
        ? facts.night?.questions === "defer"
            ? " Plan approvals wait until morning."
            : " Plans are approved automatically."
        : "";
    return `The owner's night hours are active until ${until} on the sandbox's clock. ${questions}${plans} Permission prompts, held commands and connection requests still wait for the owner.`;
};
export const proceedText = (_facts: GuidanceFacts): string =>
    "The owner has enabled proceeding without questions. This standing authorization excludes destructive and outward-facing actions (publishing, sending as the owner, payments, deploys and pushes).";
const QUEUED = "A queued call has not run. Only the owner can change the guardrails.";
export const postureText = ({ posture }: GuidanceFacts): string =>
    posture === "secure"
        ? `The owner's guardrails are Secure: actions a gate would ask about wait on a card. ${QUEUED}`
        : `The owner's guardrails are Comfort: proposals can apply immediately; steps requiring a person still wait. ${QUEUED}`;
