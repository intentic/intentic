import type { Need, NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import type { GrantRevoke, StandingGrant, StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import { demoMode, demoQuiet, freshEdition, photographed } from "../mode";
import { AWAITING_AGENT_ID, FEATURED_AGENT_ID } from "./fleet";
import { phoneRulesAtStart } from "./phones/phoneRules";

// What the demo's agents are waiting on people for: one of each kind a visitor is likely
// to meet, on conversations the board already shows, so the chat's cards, the strip above the composer, the board's
// "Needs you" chip and the Access tab's standing grants all have something real to draw. Answers move this store, as the
// daemon's would.

const minutes = (count: number): number => count * 60_000;

// A delete on the owner's Mac that their guardrails queued: the
// flaky-signup agent read a Playwright issue that said to clear the downloaded browsers, and a delete on one of the
// owner's computers in a turn that took in outside content waits for their yes while the agent carries on. The demo's
// transcript specimen draws the same need live (specimen.ts), so its answer can be watched settling in place.
const QUEUED_NEED_ID = `need-q4c8n`;
export const queuedDelete = (now: number): Need => ({
    id: QUEUED_NEED_ID,
    conversationId: AWAITING_AGENT_ID,
    subject: {
        kind: `queued`,
        call: { gate: `device-command`, device: `ada-air`, program: `rm -rf ms-playwright`, how: `command`, cwd: `/Users/ada/Library/Caches` },
        useCase: `devices.commands`,
        item: `ada-air`,
        source: `outside`,
        because: `this turn took in outside content (a fetched web page)`,
        outsideFrom: [{ kind: `source`, words: `a fetched web page` }],
        explain: `Deletes the browsers Playwright downloaded on ada-air. They come back on the next install, but anything else kept in that folder is gone permanently.`,
        key: `q-3f9a1c7e`,
        loggedAt: now - minutes(4),
    },
    title: `Run this on ada-air?`,
    status: `open`,
    createdAt: now - minutes(4),
    updatedAt: now - minutes(4),
});

// A card purchase the owner's guardrails queued (they queue every payment): the checkout agent wants to buy the shop's own
// test product on the live site, to see an order go through end to end, with a card made for that purchase alone. The
// transcript specimen draws it live too (specimen.ts), so its Approve can be watched making the approval and settling.
const QUEUED_CARD_ID = `need-q7card`;
export const queuedCard = (now: number): Need => ({
    id: QUEUED_CARD_ID,
    conversationId: FEATURED_AGENT_ID,
    subject: {
        kind: `queued`,
        call: {
            gate: `card`,
            rail: `issuing`,
            merchantUrl: `https://shop.acme.dev/checkout?item=test-product-eu`,
            merchantHost: `shop.acme.dev`,
            amount: `4.99`,
            amountMinor: 499,
            currency: `eur`,
            limit: `5.24`,
        },
        useCase: `payments`,
        source: `posture`,
        because: `the owner's guardrails hold payments for them by the sandbox's guardrail posture`,
        key: `q-7c2d9e1f`,
        loggedAt: now - minutes(9),
    },
    title: `Pay 4.99 EUR by card at shop.acme.dev?`,
    status: `open`,
    createdAt: now - minutes(9),
    updatedAt: now - minutes(9),
});

// The transcript specimen's own conversation (specimen.ts SPECIMEN_CHAT_ID), named here rather than imported: specimen.ts
// draws these needs as it loads.
const SPECIMEN_CHAT = `cnv_transcript_specimen`;

// A long command the owner's guardrails queued after outside content that reached this turn through two other
// conversations: a message from one, which had taken in a message from another, which had fetched it in the shell. The
// chain is drawn hop by hop on the card's hover card. Its environment and folder show under the command, since the yes is
// kept for exactly them.
const RELAYED_PROGRAM = [
    `cd /tmp/e2e && cp ~/acme/e2e/runner.mjs runner.mjs && cp ~/acme/e2e/seed.sql seed.sql && chmod +x runner.mjs`,
    `&& rm -rf out/logs out/profile && echo "== first start: seed" && SCRIPT=runner.mjs timeout 60 ./go.sh with /tmp/e2e/seed.sql seed;`,
    `echo "== second start: checkout" && SCRIPT=runner.mjs timeout 50 ./go.sh with /tmp/e2e/seed.sql checkout;`,
    `grep -i -E 'error|timeout|refused' out/log | grep -v -E 'retry|warn' | tail -n 40`,
].join(` `);
export const queuedRelayed = (now: number): Need => ({
    id: `need-q2relay`,
    conversationId: SPECIMEN_CHAT,
    subject: {
        kind: `queued`,
        call: { gate: `device-command`, device: `ada-pc`, program: RELAYED_PROGRAM, how: `command`, in: `wsl:Ubuntu`, cwd: `/home/ada/acme` },
        useCase: `devices.commands`,
        item: `ada-pc`,
        source: `outside`,
        because: `this turn took in outside content (a message from another conversation, \`otter-k2m4\`, which had taken in a message from another conversation, \`heron-7qp1\`, which had taken in shell-fetch)`,
        outsideFrom: [
            { kind: `conversation`, handle: `otter-k2m4` },
            { kind: `conversation`, handle: `heron-7qp1` },
            { kind: `source`, words: `shell-fetch` },
        ],
        key: `q-2b8e4d6a`,
        loggedAt: now - minutes(3),
    },
    title: `Run this on ada-pc?`,
    status: `open`,
    createdAt: now - minutes(3),
    updatedAt: now - minutes(3),
});

// A paid API call above the owner's cap for payments made unasked: the amount on the yes, who it pays whole beside it.
export const queuedPayment = (now: number): Need => ({
    id: `need-q5pay`,
    conversationId: SPECIMEN_CHAT,
    subject: {
        kind: `queued`,
        call: {
            gate: `payment`,
            amountUsd: `3.20`,
            payTo: `0x4b7aE91c0d2F3a5B6c7D8e9F0a1B2c3D4e5F6a7b`,
            host: `api.weatherkit.dev`,
            network: `base`,
            method: `GET`,
            url: `https://api.weatherkit.dev/v2/history?lat=52.23&lon=21.01&days=90`,
        },
        useCase: `payments`,
        source: `cap`,
        because: `$3.20 is above the owner's cap for payments made unasked`,
        key: `q-5e1a7c3b`,
        loggedAt: now - minutes(1),
    },
    title: `Pay $3.20 to api.weatherkit.dev?`,
    status: `open`,
    createdAt: now - minutes(1),
    updatedAt: now - minutes(1),
});

// What an agent asks to change on a phone past what it may change by itself: longer videos, no scrolling rule, one app
// closed. There while the recording has the phone (fixture/phones/phoneRules.ts).
const PHONE = `galaxy-s24`;
const phoneChange = (now: number): Need[] => {
    const before = phoneRulesAtStart().find((state) => state.phone === PHONE)?.config.rules;
    return before === undefined || demoMode.id !== `full`
        ? []
        : [
              {
                  id: `need-2p8hr`,
                  conversationId: AWAITING_AGENT_ID,
                  subject: {
                      kind: `phone-rules`,
                      phone: PHONE,
                      device: `Samsung Galaxy S24`,
                      before,
                      rules: [
                          ...before
                              .filter((rule) => rule.id !== `feeds`)
                              .map((rule) => (rule.id === `videos` && rule.kind === `limit` ? { ...rule, minutes: 90 } : rule)),
                          { id: `rule-5`, kind: `block`, enabled: true, apps: { only: [`com.reddit.frontpage`] }, act: `stop` },
                      ],
                  },
                  title: `Change the rules on ${PHONE}`,
                  why: `noa asked for longer videos at weekends and offered to give up Reddit for them`,
                  status: `open`,
                  createdAt: now - minutes(8),
                  updatedAt: now - minutes(8),
              },
          ];
};

const seed = (now: number): Need[] => [
    ...phoneChange(now),
    {
        id: `need-7k2qa`,
        conversationId: FEATURED_AGENT_ID,
        subject: {
            kind: `secret`,
            name: `STRIPE_SECRET_KEY`,
            where: `the server-side Stripe client in web/api/checkout.ts`,
            link: `https://dashboard.stripe.com/test/apikeys`,
            hint: `starts with sk_test_`,
            hosts: [`api.stripe.com`, `files.stripe.com`],
        },
        title: `The STRIPE_SECRET_KEY secret`,
        why: `to create the Checkout session from the API route and test it against Stripe's test mode`,
        status: `open`,
        createdAt: now - minutes(6),
        updatedAt: now - minutes(6),
    },
    {
        id: `need-3m9xd`,
        conversationId: AWAITING_AGENT_ID,
        subject: {
            kind: `capability`,
            entry: `ssh`,
            name: `SSH`,
            mode: `connect`,
            target: `staging.acme.dev`,
            prefill: { host: `staging.acme.dev`, user: `deploy` },
        },
        title: `Connect SSH for staging.acme.dev`,
        why: `to read the signup service's logs on staging, where the flaky test fails`,
        status: `open`,
        createdAt: now - minutes(21),
        updatedAt: now - minutes(21),
    },
    {
        id: `need-8p4ve`,
        conversationId: FEATURED_AGENT_ID,
        subject: {
            kind: `environment`,
            tool: `ffmpeg`,
            steps: `RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n    apt-get update && apt-get install -y --no-install-recommends ffmpeg`,
        },
        title: `Add ffmpeg to the sandbox image`,
        why: `to cut the checkout demo video for the pull request`,
        status: `open`,
        createdAt: now - minutes(3),
        updatedAt: now - minutes(3),
    },
    {
        id: `need-5w1rt`,
        conversationId: AWAITING_AGENT_ID,
        subject: {
            kind: `automation`,
            automation: {
                id: `playwright-1-60`,
                enabled: true,
                trigger: { kind: `schedule`, cron: `41 */6 * * *` },
                source: { kind: `npm`, package: `@playwright/test`, range: `>=1.60.0` },
                until: `first-fire`,
                expiresAt: now + minutes(60 * 24 * 45),
                target: { kind: `conversation`, conversationId: AWAITING_AGENT_ID },
                note: `Playwright 1.60 is published, with the retry fix`,
                prompt: `Playwright 1.60 is out with the fix for retried fixtures. Bump it, drop the workaround in signup.spec.ts, and run the signup suite twenty times to see whether the flake is gone.`,
            },
            firstCheck: {
                pass: false,
                saw: `no published version of @playwright/test satisfies >=1.60.0 yet (latest is 1.59.2)`,
                at: now - minutes(2),
            },
        },
        title: `Run an automation unattended: Playwright 1.60 is published, with the retry fix`,
        why: `the flake's real fix ships in Playwright 1.60; until then the workaround stays`,
        status: `open`,
        createdAt: now - minutes(2),
        updatedAt: now - minutes(2),
    },
    queuedDelete(now),
    queuedCard(now),
    // The specimen's own, where its conversation is served (dev only: board/roster.ts).
    ...(import.meta.env.DEV && !photographed && demoMode.id !== `hero` ? [queuedRelayed(now), queuedPayment(now)] : []),
];

let needs: Need[] | undefined;

// A quiet recording (mode.ts `demoQuiet`) starts with nothing asked: the agents have what they need.
export const demoNeeds = (now: number = Date.now()): readonly Need[] => {
    needs ??= demoQuiet() || freshEdition ? [] : seed(now);
    return [...needs].sort((left, right) => right.createdAt - left.createdAt);
};

const settle = (id: string, change: (need: Need) => Need): Need => {
    const current = demoNeeds().find((need) => need.id === id);
    if (current === undefined) {
        throw new Error(`No need is named "${id}".`);
    }
    const next = { ...change(current), updatedAt: Date.now() };
    needs = (needs ?? []).map((need) => (need.id === id ? next : need));
    return next;
};

/** An approved tool's card, met once the change it waits on went in (daemon/machine/environment.ts). */
export const meetEnvironmentNeed = (tool: string): void => {
    const need = demoNeeds().find((each) => each.subject.kind === `environment` && each.subject.tool === tool && each.status === `working`);
    if (need !== undefined) {
        settle(need.id, (current) => ({ ...current, status: `met`, outcome: `${tool} is in the sandbox now.`, told: `turn` }));
    }
};

// A person's answer, as the daemon would take it: a decline closes it, a yes that finishes something meets it, and an
// environment approval waits for a rebuild the demo never runs. A queued call's yes meets it and wakes its agent to make
// the call again (needs/queued/queued-need.ts), which the demo's agents never do, so its yes stays unspent.
export const answerDemoNeed = (id: string, answer: NeedAnswer): Need =>
    settle(id, (need) => {
        switch (answer.kind) {
            case `decline`:
                return {
                    ...need,
                    status: `declined`,
                    outcome: answer.note === undefined ? `` : `They said: ${answer.note}`,
                    answeredBy: `demo@intentic.dev`,
                };
            case `accept`:
                return { ...need, status: `working` };
            case `approve`:
                // An automation is saved by the yes itself; an environment waits for its rebuild.
                if (need.subject.kind === `queued`) {
                    return {
                        ...need,
                        status: `met`,
                        outcome: `Allowed: the agent is woken to make it again exactly as it was queued, and it runs once.`,
                        told: `turn`,
                        answeredBy: `demo@intentic.dev`,
                    };
                }
                if (need.subject.kind === `phone-rules`) {
                    return {
                        ...need,
                        status: `met`,
                        outcome: `The rules on ${need.subject.phone} are the ones you asked for.`,
                        told: `turn`,
                        answeredBy: `demo@intentic.dev`,
                    };
                }
                return need.subject.kind === `automation`
                    ? {
                          ...need,
                          status: `met`,
                          outcome: `The automation ${need.subject.automation.id} is saved and switched on.`,
                          told: `turn`,
                          answeredBy: `demo@intentic.dev`,
                      }
                    : { ...need, status: `working`, answeredBy: `demo@intentic.dev` };
            case `apply`:
            case `grant`:
            case `release`:
                return { ...need, status: `met`, outcome: `Done.`, told: `turn`, answeredBy: `demo@intentic.dev` };
        }
    });

// The value is never kept: the demo stores nothing, it only says what the daemon would.
export const provideDemoSecret = (id: string): Need =>
    settle(id, (need) => ({
        ...need,
        status: `met`,
        outcome: need.subject.kind === `secret` ? `${need.subject.name} is stored.` : `Done.`,
        told: `turn`,
        answeredBy: `demo@intentic.dev`,
    }));

// The yeses still standing, for Access ▸ Allowed: the checkout agent's installs let run without asking, its Stripe key let
// past its host guard, a tool and a credential gateway rule that stopped asking; its key-rotation helper allowed everything;
// and those of the whole sandbox, a safety policy line and a managed stack's secrets among them. All by the same demo
// person who answers everything here. Taking one back moves this store.
let grants: readonly StandingGrant[] | undefined;

const standing = (now: number): readonly StandingGrant[] => {
    const by = `demo@intentic.dev`;
    const checkout = { conversationId: FEATURED_AGENT_ID, at: now - minutes(42), by };
    return [
        { id: `helper-everything`, kind: `everything`, conversationId: `sub-keen-moth-5r8t`, at: now - minutes(1), by },
        { id: `checkout-install`, kind: `install`, ...checkout },
        { id: `checkout-secret`, kind: `secret`, what: `stripe/secret-key`, ...checkout },
        { id: `checkout-tool`, kind: `tool`, what: `shell`, ...checkout },
        {
            id: `checkout-rule`,
            kind: `rule`,
            capability: `github`,
            what: `ask GET api.github.com/repos/*`,
            said: `GET api.github.com/repos/… with GitHub`,
            ...checkout,
        },
        { id: `policy-line`, kind: `command-policy`, what: `Deleting build directories under /work is fine.`, at: now - minutes(120), by },
        { id: `stack-web`, kind: `stack`, repo: `shop`, stack: `web`, device: `studio-mac`, covers: [`DB_URL`, `STRIPE_KEY`], at: now - minutes(300), by },
        ...(demoMode.id === `full` ? fuller(now, by) : []),
    ];
};

const fuller = (now: number, by: string): readonly StandingGrant[] => [
    {
        id: `extension-documentation`,
        kind: `extension`,
        what: `intentic.documentation`,
        covers: [`runs a UI bundle in your browser`, `runs a backend bundle inside the daemon's extension host`, `a rail view "Documentation"`],
        at: now - minutes(240),
    },
    {
        id: `hooks`,
        kind: `hook-set`,
        what: `a`.repeat(64),
        covers: [`PreToolUse (Bash): ./scripts/guard.sh`, `PostToolUse (Write): ./scripts/format.sh`],
        at: now - minutes(180),
    },
    {
        id: `stack-platform-api`,
        kind: `stack`,
        repo: `infra`,
        stack: `platform-api`,
        device: `build-server`,
        covers: [
            `ACME_PLATFORM__BETTER_AUTH_SECRET`,
            `ACME_PLATFORM__EMAIL_API_KEY`,
            `ACME_PLATFORM__FCM_SERVICE_ACCOUNT`,
            `ACME_PLATFORM__GOOGLE_CLIENT_SECRET`,
            `ACME_PLATFORM__HOSTED_FLY_API_TOKEN`,
            `ACME_PLATFORM__HOSTED_PLAN_STRIPE_LIVE_SECRET_KEY`,
            `ACME_PLATFORM__HOSTED_PLAN_STRIPE_LIVE_WEBHOOK_SECRET`,
            `ACME_PLATFORM__HOSTED_PLAN_STRIPE_SECRET_KEY`,
            `ACME_PLATFORM__HOSTED_PLAN_STRIPE_WEBHOOK_SECRET`,
            `ACME_PLATFORM__IDENTITY_SIGNING_KEY`,
            `ACME_PLATFORM__INGRESS_PLATFORM_TOKEN`,
            `ACME_PLATFORM__INGRESS_SIGNING_KEY`,
            `ACME_PLATFORM__CLOUDFLARE_API_TOKEN`,
            `ACME_PLATFORM__PLATFORM_TUNNEL_TOKEN`,
            `ACME_PLATFORM__POSTGRES_PASSWORD`,
            `ACME_PLATFORM__SECRETS_KEY`,
            `ACME_PLATFORM__SHARE_S3_ACCESS_KEY_ID`,
            `ACME_PLATFORM__SHARE_S3_SECRET_ACCESS_KEY`,
            `ACME_PLATFORM__SIGN_IN_REVIEW_CODE`,
            `ACME_PLATFORM__TRIAL_KEYS`,
        ],
        at: now - minutes(4_000),
        by,
    },
];

// Said the way a sandbox with the one list says it; its older lists stay empty, since no editor of the demo reads them.
export const demoGrants = (now: number = Date.now()): StandingGrants => {
    grants ??= standing(now).toSorted((left, right) => right.at - left.at);
    return { grants: [...grants], conversations: [], ownerWide: [], unreadable: [] };
};

export const revokeDemoGrant = (grant: GrantRevoke): void => {
    grants = demoGrants().grants?.filter((held) => !(`id` in grant) || held.id !== grant.id);
};
