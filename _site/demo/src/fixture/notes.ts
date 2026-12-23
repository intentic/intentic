import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import {
    AWAITING_AGENT_ID,
    CONFLICT_AGENT_ID,
    DEP_AUDIT_AGENT_ID,
    FEATURED_AGENT_ID,
    LATENCY_AGENT_ID,
    RELEASE_NOTES_AGENT_ID,
    REVIEW_AGENT_ID,
} from "./fleet";

// The notes acme-shop's agents look up: people, projects and decisions no file in a repository records, as the knowledge
// extension keeps them in `knowledge/`. The words are workspace files like any other (fixture/workspace.ts), so opening,
// editing, keeping and deleting one are the workspace's own calls; what stands beside them is what the daemon counts, which
// conversations opened each (daemon/extensions/notes.handler.ts answers with it). They differ on purpose: two that nearly
// every conversation reads, a few read once, one the owner keeps, and one nobody ever opened, about to leave.

export const NOTES_FOLDER = `knowledge`;

/** The extension that keeps them, as its own repository ships it. It has no bundle, so there is nothing of it to vendor. */
export const KNOWLEDGE = {
    id: `intentic.knowledge`,
    commit: `e83b5d1f7a2c4960b8d3e1f5a7c90264bd18f3a6`,
    source: `installed`,
    manifest: {
        publisher: `intentic`,
        name: `knowledge`,
        title: `Knowledge`,
        description: `People, projects and decisions agents look up`,
        version: `2.0.0`,
        category: `knowledge`,
        icon: `sitemap`,
        engines: { intentic: `^2.94.0` },
        contributes: {
            notes: { folder: NOTES_FOLDER, setting: `folder`, reader: `kb read` },
            settings: [
                {
                    key: `folder`,
                    type: `string`,
                    title: `Knowledge folder`,
                    description: `Workspace folder holding the notes. Point it at a folder of notes you already keep if you have one: agents read those, and none is ever removed from it.`,
                    default: NOTES_FOLDER,
                    env: `KB_FOLDER`,
                },
            ],
            bin: `dist/bin`,
            agent: { path: `plugin` },
        },
    },
} satisfies Omit<ExtensionSummary, "enabled">;

/** What the support card's agent wrote down (fixture/transcripts.ts): which emails count as routine is in no repository. */
export const ROUTINE_NOTE_PATH = `${NOTES_FOLDER}/term/routine-email.md`;
export const ROUTINE_NOTE = `---
type: term
title: A routine email needs no person
---

Order status, address changes and invoice copies. A refund is never routine, whatever its amount.
`;

const DAY = 86_400_000;
const KEEP_DAYS = 60;
// What the word for a note's kind and name are read from, as the daemon reads them (notes/note-header.ts).
const field = (text: string, name: string): string | undefined =>
    new RegExp(`^---\\n(?:[^\\n]*\\n)*?${name}:\\s*([^\\n]+)`, `u`).exec(text.split(`\n---`, 1)[0] ?? ``)?.[1]?.trim();

export interface Recorded {
    readonly text: string;
    /** The conversations that opened it, newest first, each this many days ago. */
    readonly opened: readonly (readonly [conversation: string, daysAgo: number])[];
    /** How many more than those named did: conversations the board no longer carries. */
    readonly earlier?: number;
    /** Days of work since it was last opened or written. */
    readonly idle: number;
}

const NOTES: readonly (readonly [path: string, note: Recorded])[] = [
    [
        `decision/soft-delete-everything.md`,
        {
            text: `---
type: decision
title: Rows are retired, never deleted
decided: 2026-03-11
---

Every table carries \`deleted_at\`, and every query filters on it.

A support request arriving four days after a customer deletes an order used to be unanswerable, and a refund we could not
prove we had made cost more than the storage ever will. The rule is about the audit trail, not about undo.
`,
            opened: [
                [REVIEW_AGENT_ID, 0],
                [CONFLICT_AGENT_ID, 0],
                [RELEASE_NOTES_AGENT_ID, 1],
                [DEP_AUDIT_AGENT_ID, 2],
                [LATENCY_AGENT_ID, 4],
            ],
            earlier: 13,
            idle: 0,
        },
    ],
    [
        `term/idempotency-key.md`,
        {
            text: `---
type: term
title: Our idempotency key is not Stripe's
---

Here it means the **client-generated** UUID sent on every checkout mutation. Stripe's own key is derived from it.

Confusing the two is how a duplicate charge happened in 2025: a retry reused Stripe's key across two different carts, and
Stripe correctly returned the first charge for the second cart.
`,
            opened: [
                [FEATURED_AGENT_ID, 0],
                [LATENCY_AGENT_ID, 1],
                [REVIEW_AGENT_ID, 3],
            ],
            earlier: 8,
            idle: 0,
        },
    ],
    [
        `person/ada-okafor.md`,
        {
            text: `---
type: person
title: Ada reviews every schema change
---

Without exception: that is a standing agreement, not a preference. She prefers small pull requests and reviews on Tuesdays
and Thursdays; anything landed on a Friday afternoon is looked at on Monday.
`,
            opened: [
                [REVIEW_AGENT_ID, 0],
                [CONFLICT_AGENT_ID, 1],
            ],
            earlier: 5,
            idle: 0,
        },
    ],
    [
        `project/storefront.md`,
        {
            text: `---
type: project
title: The shop has no client router
---

Server-rendered, for a page whose job is to load fast on a phone. It talks to the checkout API and to nothing else.
`,
            opened: [[AWAITING_AGENT_ID, 2]],
            earlier: 3,
            idle: 2,
        },
    ],
    [`term/routine-email.md`, { text: ROUTINE_NOTE, opened: [], idle: 0 }],
    [
        `person/ravi-menon.md`,
        {
            text: `---
type: person
title: Ravi owns payments
---

The only person who has read Stripe's webhook retry rules end to end. Asks for a diagram before a design conversation.
`,
            opened: [[FEATURED_AGENT_ID, 6]],
            idle: 5,
        },
    ],
    [
        `decision/refunds-by-hand.md`,
        {
            text: `---
type: decision
title: Refunds over €500 are made by hand
keep: true
---

Agreed with the accountant. An agent prepares one and never sends it.
`,
            opened: [[RELEASE_NOTES_AGENT_ID, 20]],
            idle: 17,
        },
    ],
    [
        `project/spring-sale-banner.md`,
        {
            text: `---
type: project
title: The spring sale banner's copy
---

"Everything in the window, a fifth off." Ran for two weeks in April.
`,
            opened: [],
            idle: 53,
        },
    ],
];

/** The notes as the workspace's files, by path. */
export const noteFiles = (): [string, string][] => NOTES.map(([path, note]) => [`${NOTES_FOLDER}/${path}`, note.text]);

const RECORDED = new Map(NOTES.map(([path, note]) => [`${NOTES_FOLDER}/${path}`, note]));

/** What is known of a note besides its words, by its workspace path; undefined for one written in this tab. */
export const recordedNote = (path: string): Recorded | undefined => RECORDED.get(path);
