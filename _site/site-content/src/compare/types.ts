import type { FaqEntry } from "../structured-data";

export interface CompareRow {
    label: string;
    intentic: string;
    them: string;
    /** A genuine reason to prefer the other product, not a numerical score. */
    theirs?: boolean;
}

export interface CompareSection {
    title: string;
    body: string;
    /** Where to set it up, shown beside the section's first sentence. */
    link?: { label: string; href: string };
}

export interface ComparePage {
    slug: string;
    name: string;
    url: string;
    navLabel: string;
    /** The card's one line on the hub and under "Next comparison": what the other tool is, in 12 words or fewer. */
    menuBlurb: string;
    family: string;
    heading: string;
    /** The verdict in one sentence, shown under the heading; `verdict`, `sub` and `theirPitch` fold under it. */
    shortAnswer: string;
    sub: string;
    /** A factual summary, not a quotation attributed to the vendor. */
    theirPitch: string;
    verdict: string[];
    overlap: CompareSection;
    differences: CompareSection[];
    table: CompareRow[];
    together?: CompareSection;
    pickThem: string;
    faq: FaqEntry[];
    /** Official pages actually opened for this revision. */
    sources: { label: string; url: string }[];
    /** Source-review date; distinct from publication and git modification dates. */
    verifiedOn: string;
    meta: { title: string; description: string; datePublished: string };
}
