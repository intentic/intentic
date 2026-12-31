import {
    ACCESS_WALL_CHAT_ID,
    accessWallTranscript,
    REPEATED_FAILURE_CHAT_ID,
    repeatedFailureTranscript,
    SPECIMEN_CHAT_ID,
    SPECIMEN_TRANSCRIPT,
    RUNNER_UNFIT_CHAT_ID,
    runnerUnfitTranscript,
    WORKSPACE_BROKEN_CHAT_ID,
    workspaceBrokenTranscript,
} from "./specimen";
import { CONTACT_TASK_CHAT_ID, contactTaskTranscript } from "./specimens/contactTask";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { handedOnTranscript } from "./home/handedOn";
import { homeStoryOf } from "./home/recording";
import type { HomeSandbox } from "./home/sandboxes";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { producedDocumentPaths } from "@intentic/sandbox-contract/text/documents";
import type { SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { SUPPORT_SWEEP_PATH } from "./browserShots";
import { DESK_REVIEW_ID, SEPTEMBER_AFTER, SEPTEMBER_BEFORE, SEPTEMBER_PAGE, SEPTEMBER_PAGE_PATH, SEPTEMBER_PRINT_PATH } from "./desk";
import {
    API_MAIN_FIXER_ID,
    HELD_AGENT_ID,
    KEY_EXPIRE_PROGRAM,
    REVIEW_AGENT_ID,
    SOFT_DELETES_JOBS,
    SOFT_E2E_JOB,
    SOFT_TYPECHECK_JOB,
    WEB_MAIN_FIXER_ID,
} from "./fleet";
import { dated } from "./chats/dated";
import { MAYA_CHAT_ID, OWEN_CHAT_ID, PRIYA_CHAT_ID } from "./openChats";
import { ROUTINE_NOTE, ROUTINE_NOTE_PATH } from "./notes";
import { PAYOUTS_PAGE } from "./pages";
import { demoQuiet, homeRecording } from "../mode";

// Transcript route body: messages plus the session id, provider, harness and account they're bound to. A reopened tab
// needs all three to decide whether its next message resumes this session.
interface AgentTranscript {
    readonly sessionId?: string;
    readonly provider?: AgentProvider;
    readonly harness?: AgentHarness;
    readonly account?: string;
    readonly messages: TranscriptRow[];
}

// /agents/{id}/transcript returns the restored transcript for a finished agent; other cards return empty, honestly.
// Diffs match the review panel's. Fixtured: the finished-delta agent, main's two CI fix agents, the desk's review and
// one per role; role chats touch no files, only their accounts.

const SCHEMA_BEFORE = `export const users = pgTable("users", {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});
`;

const SCHEMA_AFTER = `export const users = pgTable("users", {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    // Soft delete: rows are retired, never removed, every read filters on this.
    deletedAt: timestamp("deleted_at"),
});

export const liveUsers = () => db.select().from(users).where(isNull(users.deletedAt));
`;

const USERS_ROUTE_BEFORE = `export const deleteUser = async (id: string) => {
    await db.delete(users).where(eq(users.id, id));
    return { ok: true };
};
`;

const USERS_ROUTE_AFTER = `export const deleteUser = async (id: string) => {
    // Retire, never remove: the row stays, every read filters it out (see liveUsers).
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, id));
    return { ok: true };
};
`;

// The row a background job's start leaves, from the same job the roster reports live (fleet.ts).
const jobRow = (id: string): TranscriptRow => {
    const job = SOFT_DELETES_JOBS(Date.now()).find((entry) => entry.id === id)!;
    return {
        role: `notice`,
        text: `Background job: ${job.label}`,
        backgroundJob: { id, label: job.label, command: job.command, startedAt: job.startedAt },
    };
};

// Where the soft-deletes run's second act starts: the owner asking Claude Code's reviewer over the branch.
const CODE_REVIEW_PROMPT = `/code-review high`;

const SOFT_DELETES: AgentTranscript = {
    sessionId: `ses_01j9soft`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `Migrate the users table to soft deletes. Nothing should hard-delete a user row again, reads filter the retired ones out.`,
        },
        {
            role: `assistant`,
            text: `Three places touch users directly: the schema, the delete route, and the web client's typed row. I'll start with the schema and let the rest follow from it.`,
            thinking: `A soft delete is only safe if every read path filters it. Better to add one exported helper the routes share than to sprinkle isNull() at each call site, the next route that forgets is the bug.`,
            tools: [
                {
                    id: `tc_soft_read`,
                    name: `Read`,
                    category: `read`,
                    status: `completed`,
                    target: `api/src/db/schema.ts`,
                    locations: [{ path: `api/src/db/schema.ts`, line: 1 }],
                    content: [{ type: `text`, text: `31 lines · users, sessions and orders; no deleted_at anywhere yet.` }],
                },
                {
                    id: `tc_soft_grep`,
                    name: `Grep`,
                    category: `search`,
                    status: `completed`,
                    target: `db.delete(users)`,
                    content: [{ type: `text`, text: `2 matches\napi/src/routes/users.ts:14\napi/src/jobs/purge.ts:38` }],
                },
            ],
        },
        // Shell calls in the shapes the chat reads them in (tools/shell/shellOutput.ts): file slices cut at an `echo ----`, a
        // search's hits, a status, a log, and a failed run with its exit code.
        {
            role: `assistant`,
            text: `Before touching the schema, a look at what already reads users and how the last migration was written.`,
            tools: [
                {
                    id: `tc_soft_status`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `cd /work/shop && git status --short | head`,
                    description: `Show working tree status`,
                    content: [{ type: `text`, text: ` M api/src/routes/users.ts\n?? api/src/db/migrations/0007_soft_deletes.ts\n` }],
                },
                {
                    id: `tc_soft_slices`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `cd /work/shop && sed -n 8,30p api/src/routes/users.ts; echo ----; sed -n 1,12p api/src/db/migrations/0006_orders.ts`,
                    description: `Read the users route and the last migration`,
                    startedAt: 1_700_000_000_000,
                    endedAt: 1_700_000_001_400,
                    content: [
                        {
                            type: `text`,
                            text: [
                                `import { Router } from "express";`,
                                `import { db } from "../db/client";`,
                                `import { users } from "../db/schema";`,
                                `import { eq } from "drizzle-orm";`,
                                ``,
                                `export const usersRoute = Router();`,
                                ``,
                                `usersRoute.delete("/:id", async (req, res) => {`,
                                `    const id = Number(req.params.id);`,
                                `    if (!Number.isInteger(id)) {`,
                                `        return res.status(400).json({ error: "bad id" });`,
                                `    }`,
                                `    await db.delete(users).where(eq(users.id, id));`,
                                `    res.status(204).end();`,
                                `});`,
                                ``,
                                `usersRoute.get("/", async (_req, res) => {`,
                                `    const rows = await db.select().from(users);`,
                                `    res.json(rows);`,
                                `});`,
                                ``,
                                `usersRoute.get("/:id", async (req, res) => {`,
                                `    const [row] = await db.select().from(users).where(eq(users.id, Number(req.params.id)));`,
                                `----`,
                                `import { sql } from "drizzle-orm";`,
                                `import type { Migration } from "./types";`,
                                ``,
                                `// Orders gain a status column; old rows read as "placed".`,
                                `export const migration: Migration = {`,
                                `    id: "0006_orders",`,
                                `    up: async (db) => {`,
                                `        await db.execute(sql\`ALTER TABLE orders ADD COLUMN status text NOT NULL DEFAULT 'placed'\`);`,
                                `    },`,
                                `    down: async (db) => {`,
                                `        await db.execute(sql\`ALTER TABLE orders DROP COLUMN status\`);`,
                                `    },`,
                            ].join(`\n`),
                        },
                    ],
                },
                {
                    id: `tc_soft_rg`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `cd /work/shop && rg -n "from\\(users\\)|delete\\(users\\)" api web`,
                    description: `Find every query on the users table`,
                    content: [
                        {
                            type: `text`,
                            text: [
                                `api/src/routes/users.ts:20:    await db.delete(users).where(eq(users.id, id));`,
                                `api/src/routes/users.ts:25:    const rows = await db.select().from(users);`,
                                `api/src/routes/users.ts:30:    const [row] = await db.select().from(users).where(eq(users.id, Number(req.params.id)));`,
                                `api/src/jobs/purge.ts:38:    await db.delete(users).where(isNotNull(users.deletedAt));`,
                                `web/src/admin/loadUsers.ts:9:    return db.select().from(users).orderBy(users.createdAt);`,
                            ].join(`\n`),
                        },
                    ],
                },
                {
                    id: `tc_soft_log`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `git log --format='%h %ad %s' --date=short -n 4 -- api/src/db`,
                    description: `Recent schema history`,
                    content: [
                        {
                            type: `text`,
                            text: `b826bdf 2026-10-20 feat(db): order status column\n1f0a9c2 2026-10-14 fix(db): index sessions by user\n7c3e511 2026-10-02 feat(db): sessions table\n04aa7d9 2026-09-28 chore(db): drizzle 0.36`,
                        },
                    ],
                },
                {
                    id: `tc_soft_baseline`,
                    name: `Bash`,
                    category: `execute`,
                    status: `failed`,
                    target: `pnpm -C api test users 2>&1 | tail -6`,
                    description: `Run the users tests before changing anything`,
                    startedAt: 1_700_000_010_000,
                    endedAt: 1_700_000_014_200,
                    content: [
                        {
                            type: `text`,
                            text: `Exit code 1\n FAIL  api/tests/users.spec.ts > deleteUser keeps the row\nAssertionError: expected undefined to be defined\n ❯ api/tests/users.spec.ts:41:27\n\n Test Files  1 failed (1)\n      Tests  1 failed | 5 passed (6)`,
                        },
                    ],
                },
            ],
        },
        {
            role: `assistant`,
            text: `Schema first, the column plus a \`liveUsers()\` helper, so filtering is one import rather than a rule everyone has to remember.`,
            tools: [
                {
                    id: `tc_soft_schema`,
                    name: `Edit`,
                    category: `edit`,
                    status: `completed`,
                    target: `api/src/db/schema.ts`,
                    locations: [{ path: `api/src/db/schema.ts`, line: 5 }],
                    content: [{ type: `diff`, path: `api/src/db/schema.ts`, oldText: SCHEMA_BEFORE, newText: SCHEMA_AFTER }],
                },
                {
                    id: `tc_soft_migration`,
                    name: `Write`,
                    category: `edit`,
                    status: `completed`,
                    target: `api/src/db/migrations.ts`,
                    locations: [{ path: `api/src/db/migrations.ts` }],
                    content: [{ type: `text`, text: `+62 lines · adds deleted_at (nullable) and a partial index on the live rows.` }],
                },
                {
                    id: `tc_soft_route`,
                    name: `Edit`,
                    category: `edit`,
                    status: `completed`,
                    target: `api/src/routes/users.ts`,
                    locations: [{ path: `api/src/routes/users.ts`, line: 14 }],
                    content: [{ type: `diff`, path: `api/src/routes/users.ts`, oldText: USERS_ROUTE_BEFORE, newText: USERS_ROUTE_AFTER }],
                },
            ],
        },
        jobRow(SOFT_TYPECHECK_JOB),
        {
            role: `assistant`,
            text: `The purge job is the one place a hard delete still belongs, it runs on rows retired more than 30 days ago, so I left it alone and covered it with a test instead.`,
            tools: [
                {
                    id: `tc_soft_tests`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `pnpm -C api test users`,
                    content: [
                        {
                            type: `text`,
                            text: `✓ api/tests/users.spec.ts (7)\n  ✓ deleteUser retires the row\n  ✓ liveUsers hides retired rows\n  ✓ purge removes rows retired over 30 days\n\nTest Files  1 passed (1)\n     Tests  7 passed (7)\n  Duration  3.41s`,
                        },
                    ],
                },
            ],
        },
        jobRow(SOFT_E2E_JOB),
        {
            role: `assistant`,
            text: `Done, **4 files, +210 / −55**, held on \`agent/soft-deletes\`.\n\nOne thing to decide when you read it: the API still returns retired users to admin tokens (that's what the \`includeRetired\` flag does). If you'd rather they were invisible everywhere, say so and I'll drop the flag.`,
        },
        // Claude Code's own reviewer over the branch, its findings drawn as the chat's review card (events/review.ts).
        { role: `user`, text: CODE_REVIEW_PROMPT },
        {
            role: `assistant`,
            text: `Reviewed the branch at high effort: two findings survived verification, and one is worth fixing before this lands.`,
            tools: [
                {
                    id: `tc_soft_review`,
                    name: `ReportFindings`,
                    category: `other`,
                    status: `completed`,
                    content: [{ type: `text`, text: `3 findings reported` }],
                },
            ],
            review: {
                id: `review-soft-deletes`,
                source: `claude`,
                level: `high`,
                findings: [
                    {
                        file: `api/src/jobs/purge.ts`,
                        line: 38,
                        summary: `The purge job still selects every user, so a row retired yesterday is hard-deleted with the month-old ones.`,
                        title: `Purge ignores the 30-day window`,
                        scenario: `A user retired at 09:00 is gone by the 02:00 purge run: \`purgeRetired()\` filters on \`deletedAt IS NOT NULL\` and never compares it with now − 30 days.`,
                        category: `correctness`,
                        verdict: `CONFIRMED`,
                    },
                    {
                        file: `web/src/api/users.ts`,
                        line: 22,
                        summary: `The client's typed row lacks \`deletedAt\`, so the admin list renders retired users as live.`,
                        scenario: `An admin token lists users with \`includeRetired\`; the row arrives with \`deletedAt\` set and the table, typed without it, shows no "retired" badge.`,
                        category: `correctness`,
                        verdict: `PLAUSIBLE`,
                    },
                    {
                        file: `api/src/routes/users.ts`,
                        line: 14,
                        summary: `\`deleteUser\` answers ok for an id that does not exist.`,
                        category: `correctness`,
                        verdict: `PLAUSIBLE`,
                        outcome: `no_change_needed`,
                    },
                ],
            },
        },
    ],
};

// Role chat; browser capture is one compact artifact, enough evidence without becoming a dashboard.
const MAYA_SUPPORT: AgentTranscript = {
    sessionId: `ses_01j9maya`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `Morning, Maya. Clear the overnight support queue. Use your judgment on refunds under $150, and only bring me something that genuinely needs a decision.`,
        },
        {
            role: `assistant`,
            text: `On it. I found 18 new conversations: 14 routine, three that need a personal reply, and one renewal at risk. I'm handling the routine queue first, then I'll check the renewal in its account context.`,
        },
        {
            role: `assistant`,
            text: `Seventeen are handled, 11 replies sent, four duplicates merged, and two refunds issued for **$68 total**.\n\nThe one judgment call is Northwind's renewal. Their SSO rollout is blocked on SCIM mapping. I drafted a reply, but held it because it offers hands-on setup time.`,
        },
        {
            role: `user`,
            text: `Send it. Offer a 20-minute setup session tomorrow, book it yourself, and make sure we follow up after they try the fix.`,
        },
        {
            role: `assistant`,
            tools: [
                {
                    id: `tc_maya_support_sweep`,
                    name: `Browser take screenshot`,
                    category: `other`,
                    status: `completed`,
                    target: `Inbox cleared · follow-up booked`,
                    content: [{ type: `image`, path: SUPPORT_SWEEP_PATH }],
                },
            ],
            text: `Done. Jordan booked **10:30 tomorrow**. I attached their SSO logs to the account and scheduled a Friday check-in. The queue is clear; there's nothing else you need to decide.`,
        },
    ],
};

// Shorter than Maya's on purpose: writing, posted through the role's own accounts.
const OWEN_LAUNCH: AgentTranscript = {
    sessionId: `ses_01j9owen`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `2.4 ships Thursday. Draft the launch thread, lead with soft deletes, keep it to five posts, and don't announce a date for the audit log.`,
        },
        {
            role: `assistant`,
            text: `Drafted five posts. The first opens on the restore, not the schema, "delete a customer, change your mind, get them back" tested better in the 2.2 thread than any feature framing did.\n\nNo date on the audit log; it's one line saying it's next.`,
        },
        {
            role: `user`,
            text: `Good. Queue it for 09:00 Thursday and cross-post the first one to LinkedIn.`,
        },
        {
            role: `assistant`,
            text: `Queued for **Thursday 09:00**, and the opener is scheduled on LinkedIn for the same minute. I'll hold the replies for you rather than answering as the brand.`,
        },
    ],
};

// Ends on a question, not a result: not every role chat should read as finished.
const PRIYA_PAYOUTS: AgentTranscript = {
    sessionId: `ses_01j9priya`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `Reconcile August payouts against the ledger and tell me what doesn't match.`,
        },
        // The page answers first, where the reading is; the words after it say only what the page does not.
        {
            role: `assistant`,
            text: ``,
            tools: [
                {
                    id: `tc_priya_page`,
                    name: `Show document`,
                    category: `other`,
                    status: `completed`,
                    content: [{ type: `text`, text: `Shown to the user as "${PAYOUTS_PAGE.title}".` }],
                },
            ],
            page: PAYOUTS_PAGE,
        },
        {
            role: `assistant`,
            text: `All three are the same shape: a refund issued after the payout closed, so August paid out on revenue September took back. Only Northwind's is worth a conversation.`,
        },
        {
            role: `assistant`,
            text: `I can net the three against September's payout, or open a credit note for each. Netting is one line and hides the reversal; credit notes leave a trail your accountant can follow.\n\nWhich way do you want them?`,
        },
    ],
};

// The desk recording's finished draft: a document moved into a template, the same edit the review page draws as
// tracked changes. Reads the template first, so the plan is the template's and not the assistant's.
const SEPTEMBER_TEMPLATE: AgentTranscript = {
    sessionId: `ses_desk_september`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `Move the September newsletter into the new template: a short opening, three items with headings, the usual sign-off. Keep everything that was in it.`,
        },
        {
            role: `assistant`,
            text: `The template wants two lines up top and three headed items. September has three things in it already, the ceramics, the market and the pottery evenings, so nothing has to be cut, only shaped.`,
            thinking: `The one line worth keeping whole is the golden afternoon light: it is the only sentence in there that sounds like her. Everything else can be tightened.`,
            tools: [
                {
                    id: `tc_desk_template`,
                    name: `Read`,
                    category: `read`,
                    status: `completed`,
                    target: `newsletter/template.md`,
                    locations: [{ path: `newsletter/template.md`, line: 1 }],
                    content: [{ type: `text`, text: `19 lines · a greeting, one or two lines of opening, three headed items, the sign-off.` }],
                },
                {
                    id: `tc_desk_september`,
                    name: `Read`,
                    category: `read`,
                    status: `completed`,
                    target: `newsletter/september.md`,
                    locations: [{ path: `newsletter/september.md`, line: 1 }],
                    content: [
                        { type: `text`, text: `17 lines · five paragraphs, no headings; the ceramics, the Harbour Market, the pottery evenings.` },
                    ],
                },
            ],
        },
        {
            role: `assistant`,
            text: `Done. The opening is the one line about the light, the three items have the template's headings, and the sign-off is the studio's usual one. Nothing that was in it is gone.`,
            tools: [
                {
                    id: `tc_desk_edit`,
                    name: `Edit`,
                    category: `edit`,
                    status: `completed`,
                    target: `newsletter/september.md`,
                    locations: [{ path: `newsletter/september.md`, line: 1 }],
                    content: [{ type: `diff`, path: `newsletter/september.md`, oldText: SEPTEMBER_BEFORE, newText: SEPTEMBER_AFTER }],
                },
            ],
        },
        {
            role: `user`,
            text: `Can you make a Word copy I can print for the counter, and put it on the website as its own page?`,
        },
        {
            role: `assistant`,
            text: `Two copies of the same issue: a Word file for printing, and a page in the shop's own style.`,
            tools: [
                // The command's card names the file it wrote, as the sandbox records it for any command.
                {
                    id: `tc_desk_print`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `pandoc newsletter/september.md -o newsletter/september.docx`,
                    locations: [{ path: SEPTEMBER_PRINT_PATH }],
                    content: [{ type: `text`, text: `` }],
                },
                {
                    id: `tc_desk_page`,
                    name: `Write`,
                    category: `edit`,
                    status: `completed`,
                    target: SEPTEMBER_PAGE_PATH,
                    locations: [{ path: SEPTEMBER_PAGE_PATH }],
                    content: [{ type: `diff`, path: SEPTEMBER_PAGE_PATH, newText: SEPTEMBER_PAGE }],
                },
            ],
        },
        {
            role: `assistant`,
            text: `Both are ready. The Word copy fits on one page, and the web page uses the shop's colours and links back to the About page.`,
        },
    ],
};

// The one fix agent the sandbox put on `web`'s failing main line (fixture/ci.ts), in the words the daemon composes for a CI
// failure (ci/ci-fix.ts), then the next failed run on main sent to the same conversation. Both rows carry the errand they
// are, so the chat shows them as the sandbox's brief rather than as something a person typed.
const WEB_MAIN_FIX: AgentTranscript = {
    sessionId: `ses_01j9cifixweb`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            errand: `ci-fix`,
            text: [
                `The CI pipeline for the workspace repo "web" failed on branch main (https://github.com/acme/shop-web/actions/runs/4818). Investigate and fix it.`,
                `Failed jobs: unit.`,
                `The logs below are the evidence — read them first; they are usually enough to name the cause.`,
                `You are in an isolated worktree: commit your fix and it goes through review.`,
                [
                    `--- failed job logs (tails) ---`,
                    ` FAIL  src/pages/changelog.test.ts > lists every release under its own heading`,
                    `TypeError: Cannot read properties of undefined (reading 'version')`,
                    ` ❯ src/pages/changelog.ts:41:19`,
                ].join(`\n`),
            ].join(`\n\n`),
        },
        {
            role: `assistant`,
            text: `The release notes renamed \`version\` to \`tag\` in each entry of the changelog, but \`Release\` still types it as \`version\`, so the page drops every heading and every link. Re-running the two changelog tests on their own before touching the type.`,
        },
        {
            role: `user`,
            errand: `ci-fix-nudge`,
            text: `Main failed again on web (https://github.com/acme/shop-web/actions/runs/4822): typecheck, unit. It is the same failure, and this conversation has it until a run of main passes.`,
        },
    ],
};

// `api`'s fix agent: it read the logs, found the failure outside the code, and said so rather than change anything.
const API_MAIN_FIX: AgentTranscript = {
    sessionId: `ses_01j9cifixapi`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            errand: `ci-fix`,
            text: [
                `The CI pipeline for the workspace repo "api" failed on branch main (https://gitlab.com/acme/shop-api/-/pipelines/90314). Investigate and fix it.`,
                `Failed jobs: test:integration.`,
                `The logs below are the evidence — read them first; they are usually enough to name the cause.`,
                `You are in an isolated worktree: commit your fix and it goes through review.`,
                [
                    `--- failed job logs (tails) ---`,
                    `Error: connect ECONNREFUSED 10.0.14.7:5432`,
                    `    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1607:16)`,
                    `FATAL: sorry, too many clients already`,
                ].join(`\n`),
            ].join(`\n\n`),
        },
        {
            role: `assistant`,
            text: `Nothing to change in the code: every test:integration failure is the CI database refusing connections ("too many clients already"), and the Stripe SDK bump touches none of the database code. The runner's Postgres service needs a higher max_connections, or the suite a smaller pool; both are settings on your CI, not in this repository.`,
        },
    ],
};

// A finished turn, then a message the sandbox turned away at the door for low memory. A turn that ran nothing is never
// recorded, so the record ends on the last turn that ran: the words wait in the queue and the card says why (fleet.ts).
const SUPPORT_CARD: AgentTranscript = {
    sessionId: `ses_01j9supportcard`,
    provider: `claude`,
    harness: `claude-code`,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: `Give the overnight sweep a summary card: how many conversations came in, how many were routine, and what still needs a person.`,
        },
        {
            role: `assistant`,
            text: `Added \`SweepSummaryCard\` under \`web/src/support/\`: three counts from the sweep's own record, and a pill that turns green once nothing needs a person. It reads the same record the sweep writes, so it can't drift from it.`,
            // What no repository says, written down for the next agent that meets it: the note under the answer.
            tools: [
                {
                    id: `tc_routine_note`,
                    name: `Bash`,
                    category: `execute`,
                    status: `completed`,
                    target: `kb new "A routine email needs no person" --type term`,
                    locations: [{ path: ROUTINE_NOTE_PATH }],
                    content: [{ type: `text`, text: ROUTINE_NOTE }],
                },
            ],
        },
        { role: `notice`, text: `Finished: ready to apply from this agent's review.` },
    ],
};

// A helper the checkout agent spawned on Codex, mid-way: what its chat shows under the subagent bar.
const WEBHOOK_TESTS: AgentTranscript = {
    sessionId: `ses_sub-brisk-otter-4k2m`,
    provider: `codex`,
    harness: `native`,
    messages: [
        {
            role: `user`,
            text: `Write tests for the Stripe webhook handler in api/src/webhooks: a valid signature is accepted, a tampered one is refused with 400, and a replayed event is acknowledged without being processed twice.`,
        },
        {
            role: `assistant`,
            text: `The handler verifies with \`constructEvent\` and records processed event ids in \`processed_events\`. I'll sign fixtures with the test secret rather than mocking the verifier, so the tests exercise the real check.`,
            tools: [
                { id: `call_w1`, name: `Read`, category: `read`, status: `completed`, target: `api/src/webhooks/stripe.ts` },
                { id: `call_w2`, name: `Edit`, category: `edit`, status: `completed`, target: `api/src/webhooks/stripe.test.ts` },
                { id: `call_w3`, name: `Bash`, category: `execute`, status: `in_progress`, target: `pnpm -C api test src/webhooks` },
            ],
        },
    ],
};

// The helper parked on a permission (fleet.ts `sub-keen-moth-5r8t`): a host guard card it already got past with a
// conversation-wide yes, frozen as such, and the one waiting now, whose Allow carries the wider yeses behind its caret.
const EARLIER_SEND = `curl -s -u "{{secret:stripe/secret-key}}:" https://api.stripe.com/v1/api_keys | jq -r '.data[].id'`;
const KEY_ROTATION: AgentTranscript = {
    sessionId: `ses_sub-keen-moth-5r8t`,
    messages: [
        { role: `user`, text: `Rotate the Stripe test keys: list the live ones, expire the old pair, and put the new pair in .env.test.` },
        {
            role: `assistant`,
            text: `Listing the keys first.`,
            permission: {
                requestId: `perm_keys_list`,
                toolName: `Bash`,
                title: `Send stripe/secret-key where its host guard can't check?`,
                displayName: `Send secret`,
                program: { text: EARLIER_SEND, language: `bash`, truncated: false, spans: [{ start: 12, end: 40 }] },
                status: `everything`,
            },
        },
        {
            role: `assistant`,
            text: `Three keys are older than the new pair. Expiring them in one loop.`,
            permission: {
                requestId: `perm_keys_expire`,
                toolName: `Bash`,
                title: `Send stripe/secret-key where its host guard can't check?`,
                displayName: `Send secret`,
                explain: `stripe/secret-key's host guard lets it go unasked only to api.stripe.com, and where this command sends it cannot be read from it: it runs \`for\`, and where that sends things is not in the command's text.`,
                program: KEY_EXPIRE_PROGRAM,
                alwaysLabel: `Allow stripe/secret-key anywhere in this conversation`,
                status: `pending`,
            },
        },
    ],
};

const RECORDED: Record<string, AgentTranscript> = {
    [`sub-brisk-otter-4k2m`]: WEBHOOK_TESTS,
    [`sub-keen-moth-5r8t`]: KEY_ROTATION,
    [REVIEW_AGENT_ID]: SOFT_DELETES,
    [WEB_MAIN_FIXER_ID]: WEB_MAIN_FIX,
    [API_MAIN_FIXER_ID]: API_MAIN_FIX,
    [HELD_AGENT_ID]: SUPPORT_CARD,
    [DESK_REVIEW_ID]: SEPTEMBER_TEMPLATE,
    [MAYA_CHAT_ID]: MAYA_SUPPORT,
    [OWEN_CHAT_ID]: OWEN_LAUNCH,
    [PRIYA_CHAT_ID]: PRIYA_PAYOUTS,
    [SPECIMEN_CHAT_ID]: SPECIMEN_TRANSCRIPT,
    [ACCESS_WALL_CHAT_ID]: accessWallTranscript(),
    [WORKSPACE_BROKEN_CHAT_ID]: workspaceBrokenTranscript(),
    [RUNNER_UNFIT_CHAT_ID]: runnerUnfitTranscript(),
    [REPEATED_FAILURE_CHAT_ID]: repeatedFailureTranscript(),
    [CONTACT_TASK_CHAT_ID]: contactTaskTranscript(Date.now()),
};
const TRANSCRIPTS: Record<string, AgentTranscript> = Object.fromEntries(
    Object.entries(RECORDED).map(([id, transcript]) => [id, { ...transcript, messages: dated(transcript.messages) }]),
);

// A quiet recording (mode.ts `demoQuiet`) ends the soft-deletes run on the agent's own report, which is what a review
// opens on: the reviewer's findings after it are a second act, and they argue against the Land now beside them. It
// also drops the rows for the commands still running past their calls, as a quiet card drops its `jobs`.
const quietly = (id: string, transcript: AgentTranscript): AgentTranscript => {
    if (id !== REVIEW_AGENT_ID || !demoQuiet()) {
        return transcript;
    }
    const secondAct = transcript.messages.findIndex((message) => message.role === `user` && message.text === CODE_REVIEW_PROMPT);
    const firstAct = secondAct > 0 ? transcript.messages.slice(0, secondAct) : transcript.messages;
    return { ...transcript, messages: firstAct.filter((message) => message.backgroundJob === undefined) };
};

// Each recording is one whole page: it starts at the record's first message, and nothing older precedes it. A home
// conversation is the one sandbox's it was asked of (fixture/home/sandboxes.ts): what was said before the turn it plays,
// and nothing at all in a sandbox the visitor made, which has had no conversation yet.
export const transcriptFor = (id: string, sandbox: HomeSandbox): SandboxHandlerOutput<`agents`, `transcript`> => {
    if (homeRecording && isHomeConversationId(id)) {
        const story = homeStoryOf(sandbox);
        return story === undefined
            ? { messages: [], from: 0, more: false }
            : {
                  sessionId: `ses_demo_home_${sandbox}`,
                  provider: `claude`,
                  harness: `claude-code`,
                  account: `acc_claude_demo`,
                  messages: story.history,
                  from: 0,
                  more: false,
              };
    }
    const handed = homeRecording ? handedOnTranscript(id, Date.now()) : undefined;
    if (handed !== undefined) {
        return { provider: `claude`, harness: `claude-code`, account: `acc_claude_demo`, messages: handed, from: 0, more: false };
    }
    const transcript = TRANSCRIPTS[id];
    return { ...(transcript === undefined ? { messages: [] } : quietly(id, transcript)), from: 0, more: false };
};

// The documents a recorded conversation's calls wrote, as the daemon lists them for its owner (agents.documents).
export const documentsFor = (id: string): string[] => producedDocumentPaths(TRANSCRIPTS[id]?.messages ?? []);
