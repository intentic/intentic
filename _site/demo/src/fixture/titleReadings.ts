import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";

// What the daemon's naming pass read in the recording's titles (title-namer.ts): its work word, the subject and what about
// it. Kept by title and read as the roster goes out, so a card renamed on the page loses the reading with the words it
// described, as a real one does. A title not here is one the pass has not read, which the board draws whole.
const READINGS: Readonly<Record<string, readonly [action: string, subject: string, detail?: string]>> = {
    "Add Stripe checkout to the pricing page": [`add`, `Stripe checkout`, `on the pricing page`],
    "Fix the flaky signup e2e test": [`fix`, `Signup e2e test`, `flaky`],
    "Refactor the auth middleware onto the new session store": [`rewrite`, `Auth middleware`, `onto the session store`],
    "Investigate the p99 latency spike on /checkout": [`audit`, `/checkout latency`, `p99 spike`],
    "Soft-delete the users table": [`rewrite`, `Users table`, `soft delete`],
    "Draft the release notes for 2.4": [`add`, `Release notes`, `for 2.4`],
    "Nightly dependency audit": [`audit`, `Dependencies`, `nightly audit`],
    "Fix CI: Draft the release notes for 2.4": [`fix`, `CI on the 2.4 notes`, `failing`],
    "Fix CI: Bump the Stripe SDK to 17": [`fix`, `CI on Stripe SDK 17`, `failing`],
    "Code review: Nightly dependency audit": [`audit`, `Dependencies`, `Code review`],
    "Test: Nightly dependency audit": [`audit`, `Dependencies`, `Test`],
    "Code review: Draft the release notes for 2.4": [`audit`, `Release notes`, `Code review`],
    "Summary card for the support dashboard": [`add`, `Support dashboard`, `summary card`],
    "Document the new checkout in the user guide": [`add`, `User guide`, `the new checkout`],
    "Review the checkout change for performance regressions": [`audit`, `Checkout change`, `performance`],
    "Review the checkout change for security holes": [`audit`, `Checkout change`, `security`],
    "Write the webhook handler tests": [`add`, `Webhook handler`, `tests`],
    "Port the pricing copy to the new plans": [`rewrite`, `Pricing copy`, `to the new plans`],
    "Map the existing billing tables": [`explain`, `Billing tables`, `a map of them`],
    "Add the Stripe SDK to web": [`add`, `Stripe SDK`, `in web`],
    "Rotate the Stripe test keys": [`rewrite`, `Stripe test keys`, `rotation`],
    "Carrier delay summary for the weekly digest": [`add`, `Weekly digest`, `carrier delays`],
    "Collect the merged PRs since 2.3": [`explain`, `Merged PRs`, `since 2.3`],
    "Summarise the breaking changes": [`explain`, `Breaking changes`, `summary`],
    "Translate the release notes into German": [`add`, `Release notes`, `in German`],
    "Add the shared agents font to the site": [`add`, `Site font`, `the shared agents one`],
    "Rewrite the compare pages' content": [`rewrite`, `Compare pages`, `new content`],
    "Audit access denial UX patterns": [`audit`, `Access denial`, `UX patterns`],
    "Add an icon to the shared agent header": [`add`, `Agent header`, `an icon`],
    "Research workspace file search performance": [`audit`, `File search`, `performance`],
    "Audit mocks and hardcoded values": [`audit`, `Mocks`, `and hardcoded values`],
    "Redesign the sandbox environment section with chips": [`redesign`, `Environment section`, `as chips`],
    "Fix the flaky upload test on main": [`fix`, `Upload test`, `flaky on main`],
    "Fix the unapproved listener imports in the chat daemon": [`fix`, `Chat daemon`, `unapproved imports`],
    "Give the export endpoint its own rate limit": [`add`, `Export endpoint`, `its own rate limit`],
    "Audit the phone app, view by view": [`audit`, `Phone app`, `view by view`],
    "Let admins resend expired invites": [`add`, `Expired invites`, `admins resend them`],
    "Translate the onboarding checklist": [`add`, `Onboarding checklist`, `translations`],
    "Rebuild the search index after the schema change": [`rewrite`, `Search index`, `after the schema change`],
    "Reconcile the October invoices": [`audit`, `October invoices`, `reconciled`],
    "Write the changelog for 4.2": [`add`, `Changelog`, `for 4.2`],
    "Redesign capability integration testing": [`redesign`, `Capability tests`, `integration`],
    "Generate the docs sitemap": [`add`, `Docs sitemap`],
    "Serve member avatars from the CDN": [`rewrite`, `Member avatars`, `from the CDN`],
    "Stream large CSV exports": [`rewrite`, `CSV exports`, `streamed when large`],
    "Retry webhook deliveries with backoff": [`add`, `Webhook deliveries`, `retry with backoff`],
    "Rewrite the empty states on Reports": [`rewrite`, `Reports`, `empty states`],
    "Show invoice dates in the reader's time zone": [`rewrite`, `Invoice dates`, `in the reader's zone`],
    "Drop the unused billing fixtures": [`remove`, `Billing`, `unused fixtures`],
    "Add keyboard shortcuts to the inbox": [`add`, `Inbox`, `keyboard shortcuts`],
    "Cut the pricing page's first paint in half": [`rewrite`, `Pricing page`, `first paint in half`],
};

/** The card with its title's reading on it, where there is one and nobody renamed it since. */
export const withTitleReading = (agent: AgentSummary): AgentSummary => {
    const reading = agent.title === undefined ? undefined : READINGS[agent.title];
    if (reading === undefined) {
        return agent;
    }
    const [titleAction, subject, detail] = reading;
    return { ...agent, titleAction, titleShort: { subject, ...(detail === undefined ? {} : { detail }) } };
};
