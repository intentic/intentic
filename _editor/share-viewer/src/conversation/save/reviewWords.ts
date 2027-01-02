import type { ReviewFinding, ReviewFindings } from "@intentic/sandbox-contract/events/review";
import { findingChips, findingPlace, findingsLabel, reviewerLabel } from "@intentic/web/features/chat/transcript/review/reviewCard";

// A review's card as Markdown: its head, then each finding with its place, its chips and its scenario under it.

const findingWords = (finding: ReviewFinding, index: number): string => {
    const chips = findingChips(finding).map((chip) => chip.label);
    const why = finding.scenario ?? finding.body;
    return [
        `${index + 1}. **${[...chips, findingPlace(finding).full].join(` · `)}**`,
        `   ${finding.summary}`,
        ...(why === undefined ? [] : [``, `   ${why.replaceAll(`\n`, `\n   `)}`]),
    ].join(`\n`);
};

export const reviewWords = (review: ReviewFindings): string =>
    [`**${reviewerLabel(review)} · ${findingsLabel(review)}**`, ...review.findings.map(findingWords)].join(`\n\n`);
