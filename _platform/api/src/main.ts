import { existsSync, readFileSync } from "node:fs";
import { LEAF_CRT, LEAF_KEY } from "@intentic/localhost-https/paths";
import { startOperatorProblems } from "./admin/operator-watch.js";
import { createApp } from "./app.js";
import { CONFIG_SECRETS, loadConfig } from "./config.js";
import { secretsKeyRefusal } from "./crypto.js";
import { hybridKeysRefusal } from "./token-signing/hybrid-keys.js";
import { mask } from "./log.js";
import { createLogger } from "./logger.js";
import { startOrgAskMail } from "./org/org-asks.js";
import { createPrisma } from "./prisma.js";
import { startHostedAbuse } from "./sandbox/hosted/abuse/hosted-abuse.js";
import { startHostedBuilds } from "./sandbox/hosted/build/hosted-build.js";
import { startDomainSweep } from "./sandbox/domain/domain-sweep.js";
import { startEdgeCertificate } from "./sandbox/edge/edge-certificate.js";
import { startEdgeGrantWatch } from "./sandbox/edge/edge-grants.js";
import { startHostedCanary } from "./sandbox/hosted/hosted-canary.js";
import { startHostedCleanup } from "./sandbox/hosted/hosted-cleanup.js";
import { startHostedHealth } from "./sandbox/hosted/hosted-health.js";
import { startHostedMeter } from "./sandbox/hosted/hosted-meter.js";
import { startHostedPlanChanges } from "./sandbox/hosted/plan/hosted-plan-changes.js";
import { startHostedWakeAlarms } from "./sandbox/hosted/wake/hosted-wake-alarm.js";
import { startSleepWatches } from "./sandbox/hosted/sleep-watch/sleep-watch-worker.js";
import { startHostedProbation } from "./sandbox/hosted/hosted-probation.js";
import { startHostedAsleepUpdates } from "./sandbox/hosted/hosted-asleep.js";
import { checkHostedPlanPrices, hostedPlanEnabled } from "./sandbox/hosted/plan/hosted-plan.js";
import { startHostedPool } from "./sandbox/hosted/hosted-pool.js";
import { startSetupFailureMail } from "./sandbox/setup-failure-email.js";
import { startSilenceWatch } from "./sandbox/silence/silence-sweep.js";
import { startWakeSignals } from "./sandbox/local-wake/wake-signals.js";
import { bootIdentityOf, watchPlatformIdentity } from "./sandbox/recovery.js";
import { startRetention } from "./retention.js";
import { startWalletCardSweep } from "./wallet/cards/card-lifecycle.js";
import { shareOriginRefusal } from "./share/share-rules.js";
import { shareStoreRefusal } from "./share/share-store.js";
import { reviewCodeProblem } from "./sign-in/review-code.js";
import { emailSignInEnabled } from "./sign-in.js";
import { startTracing } from "./tracing/setup.js";
import { startBrowsingCatalog } from "./models/model-catalog.js";

// OTEL_* vars come from the environment; dev scripts pass --env-file so the root .env populates them under Bun.
const tracing = startTracing();

// Bun runs this TypeScript directly, no build step in dev; Bun.serve takes Hono's fetch handler as-is.
const config = loadConfig();
const logger = createLogger(config);
logger.info({ config: mask(config, CONFIG_SECRETS) }, `config loaded`);
if (!config.google.clientId || !config.google.clientSecret) {
    logger.warn(`GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET unset: Google sign-in will fail until they are provided`);
}
const secretsRefusal = secretsKeyRefusal(config);
if (secretsRefusal !== undefined) {
    logger.fatal(secretsRefusal);
    process.exit(1);
}
// A mistyped hybrid key is said here, not at the first token nobody could verify (hybrid-keys.ts).
const hybridKeyRefusal = hybridKeysRefusal(config);
if (hybridKeyRefusal !== undefined) {
    logger.fatal(hybridKeyRefusal);
    process.exit(1);
}
// Shared links say at boot whether they are on; a bucket store missing a key stops the boot, not the first upload.
const shareOriginProblem = shareOriginRefusal(config);
if (shareOriginProblem !== undefined) {
    logger.error(`${shareOriginProblem}: shared links are off until it is fixed`);
} else if (config.share.origin !== ``) {
    const storeProblem = shareStoreRefusal(config);
    if (storeProblem !== undefined) {
        logger.fatal(storeProblem);
        process.exit(1);
    }
    logger.info({ origin: config.share.origin, storage: config.share.storage }, `shared links on`);
}
if (!config.secrets.key) {
    logger.warn(`SECRETS_KEY unset: OAuth/sandbox tokens will be persisted in plaintext (production refuses to start like this)`);
}
if (!config.email.apiKey || !config.email.from) {
    logger.warn(`EMAIL_API_KEY/EMAIL_FROM unset: invite links and setup-failure mails will be logged instead of emailed`);
}
// Email sign-in says which way it went at boot, since the login page simply leaves the option out when it is off.
if (config.signIn.email && !emailSignInEnabled(config)) {
    logger.warn(`SIGN_IN_EMAIL is on but EMAIL_API_KEY/EMAIL_FROM are unset: email sign-in is off until mail can be sent`);
} else if (emailSignInEnabled(config) && !config.identity.signingKey) {
    // Not a gap any more (sign-in.ts identitySigningKeyOf), but said, since the key now moves with BETTER_AUTH_SECRET.
    logger.info(`IDENTITY_SIGNING_KEY unset: identity assertions are signed with a key derived from BETTER_AUTH_SECRET`);
}
const reviewProblem = reviewCodeProblem(config);
if (reviewProblem !== undefined) {
    logger.error(`${reviewProblem}; no address has a standing sign-in code`);
} else if (config.signIn.reviewEmail !== ``) {
    logger.info({ email: config.signIn.reviewEmail }, `the store reviewer's account signs in with a standing code`);
}
// A plan on sale with no webhook secret would take payment and refuse activation for every buyer via a 400.
if (hostedPlanEnabled(config) && !config.hostedPlan.stripeWebhookSecret) {
    logger.error(
        `HOSTED_PLAN_STRIPE_WEBHOOK_SECRET unset while the hosted plan is on sale: every payment will be taken and no plan will ever activate`,
    );
}
// Says here whether the price on sale can actually be bought, and in which Stripe mode; not awaited, since serving does
// not depend on the answer.
void checkHostedPlanPrices(config, logger);

const prisma = createPrisma(config);
// Which database this is, decided before anything acts on it: the reapers below would otherwise read a database that
// is not this platform's as a fleet of orphans (recovery.ts). Pinned, a mismatch or an unreadable identity refuses to
// start; unpinned, the identity is logged for an operator to pin, and a database that cannot say is only warned about.
const boot = await bootIdentityOf(prisma, config.database.expectedIdentity);
switch (boot.kind) {
    case `refuse`:
        logger.fatal(boot.reason);
        process.exit(1);
        break;
    case `unknown`:
        logger.warn(boot.reason);
        break;
    case `serve`: {
        const booted = boot.identity;
        logger.info(
            { identity: booted.identity, since: booted.since },
            config.database.expectedIdentity === `` ? `database identity (unpinned: set DATABASE_EXPECTED_IDENTITY to pin it)` : `database identity (pinned)`,
        );
        watchPlatformIdentity(prisma, booted, (now) => {
            logger.fatal({ booted: booted.identity, now: now.identity }, `the database under this platform changed: refusing to serve another registry`);
            process.exit(1);
        });
        break;
    }
}
// The scheduled jobs, and what ends the two that hold something open. Not in an api that only answers (config.ts `api.jobs`).
const startJobs = (): (() => Promise<void>) => {
    const stopBrowsingCatalog = startBrowsingCatalog(prisma, config, logger);
    startHostedCleanup(prisma, config, logger);
    startRetention(prisma, config, logger);
    // Keeps warm hosted machines built ahead of demand, and drains them when the pool is off (hosted-pool.ts).
    startHostedPool(prisma, config, logger);
    // Ends builds whose builder never reported and destroys builders past their timeout (hosted-build.ts).
    startHostedBuilds(prisma, config, logger);
    // Closes the stretch of every stopped machine and stops a free machine whose owner's month is spent.
    startHostedMeter(prisma, config, logger);
    startHostedPlanChanges(prisma, config, logger);
    startHostedWakeAlarms(prisma, config, logger);
    // Holds the Discord bots sleeping hosted sandboxes' owners let it hold, and wakes a sandbox for a message to its bot
    // (sleep-watch-worker.ts); one replica at a time.
    const stopSleepWatches = startSleepWatches(prisma, config, logger);
    // Stops a free machine at full load for a whole window, on the provider's own meter (hosted-abuse.ts).
    startHostedAbuse(prisma, config, logger);
    // Watches the hosted lane against Fly and says so when they disagree; read-only (hosted-health.ts).
    startHostedHealth(prisma, config, logger);
    // Looks at every machine whose new image is on its day of probation and puts the earlier image back when it keeps failing (hosted-probation.ts).
    startHostedProbation(prisma, config, logger);
    // Moves machines asleep for an hour onto today's image, where their owners let updates in by themselves (hosted-asleep.ts).
    startHostedAsleepUpdates(prisma, config, logger);
    // Provisions a sandbox end to end and waits for its daemon, off unless HOSTED_CANARY_MINUTES is set.
    startHostedCanary(prisma, config, logger);
    // Mails the operators the problems no sandbox of theirs has read (admin/operator-problems.ts).
    startOperatorProblems(prisma, config, logger);
    // Orders and renews the edge's certificate, off unless INGRESS_PLATFORM_TOKEN is set (edge-certificate.ts).
    startEdgeCertificate(prisma, config, logger);
    // Finds the DNS records of sandboxes' own domains and orders and renews their certificates (sandbox/domain/domain-sweep.ts).
    startDomainSweep(prisma, config, logger);
    // Mails the owner once when a setup run on their own computer failed and nobody was watching (setup-failure-email.ts).
    startSetupFailureMail(prisma, config, logger);
    // Tells the owner of a sandbox that went silent and is not known to have gone on purpose, and of its return; off unless
    // INGRESS_PLATFORM_TOKEN is set, since the edge is what sees it go (silence/silence-sweep.ts).
    startSilenceWatch(prisma, config, logger);
    // Mails an organisation's admins of requests that arrived just after their last mail (org/org-asks.ts).
    startOrgAskMail(prisma, config, logger);
    // Expires the wallet's cards past their life and cancels them at their rail, off unless a card rail is configured (card-lifecycle.ts).
    startWalletCardSweep(prisma, config, logger);
    return async () => {
        stopBrowsingCatalog();
        await stopSleepWatches();
    };
};
const stopJobs = config.api.jobs ? startJobs() : undefined;
if (stopJobs === undefined) {
    logger.info(`API_JOBS is off: this process only answers requests`);
}
// Asks the edge whether it verifies hybrid grants with this platform's key, which decides the grants minted (edge-grants.ts).
startEdgeGrantWatch(config, logger);
// Tells a machine's held wakes ask that its sandbox was asked for, whichever replica either landed on (wake-signals.ts).
const wakeSignals = startWakeSignals({ config, prisma, logger });
const { app } = createApp(config, prisma, logger, wakeSignals);

// Falls back to the pair pnpm install mints for this user (their own data directory) when the config knobs are unset.
const devPair = (): { key: Buffer; cert: Buffer } | undefined => {
    if (process.env[`NODE_ENV`] === `production` || !existsSync(LEAF_KEY) || !existsSync(LEAF_CRT)) {
        return undefined;
    }
    return { key: readFileSync(LEAF_KEY), cert: readFileSync(LEAF_CRT) };
};
const tls =
    config.api.httpsKey && config.api.httpsCert ? { key: readFileSync(config.api.httpsKey), cert: readFileSync(config.api.httpsCert) } : devPair();

const server = Bun.serve({
    port: config.api.port,
    hostname: config.api.host,
    fetch: app.fetch,
    ...(tls && { tls }),
});

// Bound to loopback but advertised as localhost: the name the dev cert, CORS and Better Auth all trust.
logger.info({ url: `${tls ? `https` : `http`}://localhost:${server.port}` }, `api started (auth at /api/auth, oRPC at /rpc)`);

const shutdown = async () => {
    logger.info(`shutting down`);
    await stopJobs?.();
    await wakeSignals.stop();
    // The requests in flight first, which read the database.
    await server.stop();
    await prisma.$disconnect();
    await tracing?.shutdown();
    process.exit(0);
};

process.on(`SIGTERM`, () => void shutdown());
process.on(`SIGINT`, () => void shutdown());
