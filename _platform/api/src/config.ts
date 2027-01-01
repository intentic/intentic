import { SHARE_ACCOUNT_MAX_BYTES, SHARE_FILE_MAX_BYTES, SHARE_MAX_BYTES } from "@intentic/api-contract/ingress";
import { LETS_ENCRYPT_DIRECTORY } from "@intentic/base/acme";
import { FREE_TIER } from "@intentic/constants";
import { CARD_BUFFER_PERCENT_MAX } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { repoRoot } from "@intentic/constants/node";
import { type ConfigDefinition, cliArgs, env, envFile, loadConfig as loadPuristicConfig } from "@puristic/env/index.js";
import { join } from "node:path";
import { z } from "zod";

// Root .env, found by walking up to the workspace marker; independent of cwd and this file's depth.
const rootEnv = join(repoRoot(import.meta.url), ".env");

// @puristic/env maps each dotted path to SCREAMING_SNAKE; .meta({secret:true}) marks a secret field.
export const configSchema = z.object({
    database: z.object({
        url: z.string().min(1).meta({ secret: true }),
        // Per-process pg pool cap: replicas x poolMax must stay under Postgres max_connections with headroom.
        poolMax: z.coerce.number().int().positive().default(10),
        // The identity of the database this deployment serves (platform_identity, logged at every boot). Set, the api
        // refuses to start on any other: a platform reading a database not its own tells every browser its sandboxes are
        // gone and points its reapers at their machines. Empty accepts whatever DATABASE_URL reaches (development).
        expectedIdentity: z.string().default(``),
    }),
    betterAuth: z.object({
        // Also the key material for the hosted-standing hash (HKDF, carried-standing.ts): rotating it signs everyone out
        // AND orphans every deleted account's carried standing, which then expires unread.
        secret: z.string().min(1).meta({ secret: true }),
    }),
    // Key for encrypting persisted secrets at rest (crypto.ts); unset stores those columns as plaintext, which only
    // development may: production refuses to start without it (crypto.ts secretsKeyRefusal).
    secrets: z
        .object({
            key: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // Browser-facing API origin the SPA calls directly; also Better Auth's base and the CORS allow-origin.
    webOrigin: z.url(),
    google: z
        .object({
            clientId: z.string().default(``),
            clientSecret: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // The OAuth client behind the Google Workspace card's Connect Google button (google-connect/), a Web application
    // client of its own, never the sign-in one above: it asks for Gmail and Drive scopes, which put a client through
    // Google's verification and yearly security assessment. Its authorized redirect URI is WEB_ORIGIN + /oauth/google.html.
    // Both empty (the default) and the button's routes 404, so the card offers the owner's own client instead.
    googleWorkspace: z
        .object({
            clientId: z.string().default(``),
            clientSecret: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // Sign-in besides Google (sign-in.ts). `email` offers a code mailed to the address (Better Auth emailOTP), so an
    // address no identity provider vouches for can sign in; production refuses it while mail is unconfigured, since a
    // code nobody receives is a door nobody can use and a logged one is a door anybody reading logs can.
    // `reviewEmail` and `reviewCode` are one account an app store's reviewer signs in to (review-code.ts): its code is
    // always this one and is never mailed. Both or neither; empty (the default) and no address has a standing code.
    signIn: z
        .object({
            email: z.stringbool().default(true),
            reviewEmail: z.string().default(``),
            reviewCode: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // The key this platform signs identity assertions with (sandbox-contract policy/identity-assertion.ts), Ed25519 in
    // PKCS8 PEM; empty signs with a key derived from BETTER_AUTH_SECRET instead (sign-in.ts identitySigningKeyOf).
    // Its own key, never the ingress key, so neither credential can stand in for the other or be rotated with it.
    identity: z
        .object({
            signingKey: z.string().default(``).meta({ secret: true }),
            // Its hsig/1 twin (IDENTITY_SIGNING_KEY_PQ), a 64-byte seed in base64url, signing the version-2 assertion and
            // pass (`pa2`, `sp2`); empty derives one from BETTER_AUTH_SECRET instead (hybrid-keys.ts).
            signingKeyPq: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // Comma-separated admin emails, deployment config rather than a row; empty disables /admin entirely.
    admin: z
        .object({
            emails: z.string().default(``),
            // How an admin must have proven their address: `google` (a Google account linked to theirs) or `any` (an
            // emailed code will do). Defaults to google: the panel reads every account, so the weakest way in should
            // not be one an inbox alone opens.
            signIn: z.enum([`google`, `any`]).default(`google`),
            // The admin mutation gate, off until the panel's bytes are a pinned install; each mutation confirms its
            // target.
            mutations: z.stringbool().default(false),
        })
        .prefault({}),
    // The SHA-256 (hex) of the key an operator's sandbox reads the platform's open problems with
    // (admin/operator-problems.ts). Empty hands the list to nobody, and every problem is mailed at once.
    operator: z
        .object({
            keyHash: z.string().default(``),
        })
        .prefault({}),
    // Which accounts are the team's own (internal-accounts.ts): their product analytics say `internal: true` and the
    // admin funnel leaves them out. Every ADMIN_EMAILS address and HOSTED_CANARY_EMAIL count already; this adds a
    // comma-separated list of further addresses (`qa@example.com`) and whole domains (`@example.com`) for test accounts.
    // Never sent to a browser: /me answers only whether the caller is on it.
    telemetry: z
        .object({
            internalAccounts: z.string().default(``),
        })
        .prefault({}),
    // The PostHog project the platform's own analytics go to (usage/): each sandbox's daily usage summary, forwarded as
    // `sandbox_usage_daily`, its setup as `sandbox_configuration`, and the `platform_daily` counts. The same POSTHOG_KEY the web container's browser analytics
    // use. Empty (a self-hosted platform's default) forwards nothing: a summary a sandbox sends is answered and dropped.
    posthog: z
        .object({
            key: z.string().default(``),
            // PostHog's ingestion host, as the web container names it for its proxy: a bare host, or an origin.
            apiHost: z.string().default(`us.i.posthog.com`),
        })
        .prefault({}),
    // Organisations (org/). `creation` says who may start one: `operators` (an
    // address on ADMIN_EMAILS, proven the way ADMIN_SIGN_IN asks) or `anyone` signed in. Operators by default, so a
    // hosted platform grows organisations only when somebody decided to offer them; a self-hosted office sets `anyone`
    // or lists its IT staff as operators.
    orgs: z
        .object({
            creation: z.enum([`operators`, `anyone`]).default(`operators`),
        })
        .prefault({}),
    // Resend email for invites and the setup link; unset logs the link server-side instead of sending it.
    email: z
        .object({
            apiKey: z.string().default(``).meta({ secret: true }),
            from: z.string().default(``),
        })
        .prefault({}),
    // Intentic-owned Cloudflare token/zone, DNS only, for the loopback cert wildcard; unset disables that path.
    intenticCloudflare: z
        .object({
            apiToken: z.string().default(``).meta({ secret: true }),
            zone: z.string().default(`intentic.dev`),
            // Off by default: reaping is shared per zone, so sweeping with the wrong database can delete live records.
            reap: z.stringbool().default(false),
            // Reports candidates without deleting even when reaping is on, so a first sweep can be reviewed.
            reapDryRun: z.stringbool().default(false),
        })
        .prefault({}),
    // The platform's own edge; it signs a reachability grant offline. Empty signingKey disables provisioning.
    ingress: z
        .object({
            // The wildcard zone every sandbox hostname is a label under.
            zone: z.string().default(`sbx.intentic.dev`),
            // The public base boxes dial to open their tunnel; one address, under the same wildcard and certificate.
            url: z.url().default(`https://ingress.sbx.intentic.dev`),
            // The platform's Ed25519 private signing key; the ingress holds only the matching public key.
            signingKey: z.string().default(``).meta({ secret: true }),
            // Its hsig/1 twin (INGRESS_SIGNING_KEY_PQ), a 64-byte seed in base64url, signing `ig2`, `ot2` and `at2`; empty
            // derives one from signingKey instead (hybrid-keys.ts). The edge holds its public half (INGRESS_PUBLIC_KEY_PQ).
            signingKeyPq: z.string().default(``).meta({ secret: true }),
            // What an edge machine presents to fetch the zone's certificate (edge-certificate.ts); unset issues none.
            platformToken: z.string().default(``).meta({ secret: true }),
            // Where that certificate is ordered; the CA's staging directory tries the whole path without its limits.
            acmeDirectory: z.string().default(LETS_ENCRYPT_DIRECTORY),
        })
        .prefault({}),
    // Intentic's own Fly credential; a platform breach can reach hosted machines, unlike every other lane.
    hosted: z
        .object({
            flyApiToken: z.string().default(``).meta({ secret: true }),
            flyOrg: z.string().default(``),
            // Fly region for a caller outside the EEA.
            region: z.string().default(`iad`),
            // Where an EEA caller's machine lands instead, per the privacy policy's EEA-data commitment.
            regionEu: z.string().default(`arn`),
            // Fly app names are globally unique: <appPrefix>-<sandboxId> keeps ours claimable and reaper-recognizable.
            appPrefix: z.string().default(`intentic-sbx`),
            // The image every hosted machine boots, the same public sandbox image every lane runs.
            image: z.string().default(`ghcr.io/intentic/sandbox:stable`),
            // The free rung's shape, overridable by an operator running their own fleet; every paid rung's shape comes
            // from the ladder itself (@intentic/constants hosted-tiers) and is not a deployment's to change.
            cpus: z.coerce.number().int().positive().default(FREE_TIER.cpus),
            memoryMb: z.coerce.number().int().positive().default(FREE_TIER.memoryMb),
            volumeGb: z.coerce.number().int().positive().default(FREE_TIER.volumeGb),
            // Days the provider keeps a volume's daily snapshots, 1 to 60, stated rather than inherited: Fly's own
            // default is 5, and a backup window nobody wrote down is one nobody can promise. 0 leaves it to Fly.
            snapshotRetentionDays: z.coerce.number().int().min(0).max(60).default(7),
            // Hosted sandboxes per user; the free promise is one instant box each.
            perUser: z.coerce.number().int().positive().default(1),
            // The fleet's machine ceiling on the provider; 0 defers to the provider's own limit instead of one here.
            maxMachines: z.coerce.number().int().nonnegative().default(0),
            // Idle minutes before the daemon exits and the machine stops; 0 disables (always-on).
            idleStopMinutes: z.coerce.number().int().nonnegative().default(20),
            // (2026-12-24) The largest machine, in MB of memory, that is suspended when idle instead of stopped, so its
            // wake resumes its memory rather than booting (hosted/wake/hosted-suspend.ts). 0 suspends none. Fly supports
            // it up to 4096, which is the free rung; a machine above this, or one Fly refuses to suspend, stops as before.
            suspendMaxMemoryMb: z.coerce.number().int().nonnegative().default(0),
            // The free rung's awake hours per month; a paid rung's ceiling is its own (hosted-tiers). 0 unmeters the
            // free rung entirely. Charged only while awake, enforced at wake.
            monthlyHours: z.coerce.number().int().nonnegative().default(FREE_TIER.monthlyHours),
            // Backstop past monthlyHours: stops a metered owner's machine once over budget by this many minutes.
            overBudgetGraceMinutes: z.coerce.number().int().nonnegative().default(60),
            // Days since last wake before a non-member's disk is collected; idleWarnDays emails once first. 0 disables.
            idleDays: z.coerce.number().int().nonnegative().default(21),
            idleWarnDays: z.coerce.number().int().nonnegative().default(14),
            // Warm pool: machines pre-built per region so claiming one costs a start, not an image pull; 0 drains it.
            poolSize: z.coerce.number().int().nonnegative().default(2),
            // How often the lane is checked against Fly; read-only, logs when rows and provider disagree. 0 turns it
            // off.
            healthMinutes: z.coerce.number().int().nonnegative().default(15),
            // How often sleeping machines are looked at for an update (hosted-asleep.ts); 0 leaves them as they fell asleep.
            asleepUpdateMinutes: z.coerce.number().int().nonnegative().default(10),
            // Provisioning canary: end-to-end sandbox test on this interval; off by default, since a run spends a
            // machine.
            canaryMinutes: z.coerce.number().int().nonnegative().default(0),
            canaryEmail: z.string().default(``),
            // Whether the canary also moves its own machine up a rung and back, which is the only continuous proof
            // that the migration engine still matches the provider. Off by default: it roughly doubles a run's cost.
            canaryMigrate: z.stringbool().default(false),
            // This deployment's identity to the provider; only its own machines are destroyed. Sharing it shares a
            // fleet.
            instanceId: z.string().default(``),
            // The overlay builder (ic sandbox rebuild): per-owner and platform-wide build caps, charged like awake
            // time.
            builderImage: z.string().default(`docker.io/moby/buildkit:v0.20.2`),
            builderCpuKind: z.enum([`shared`, `performance`]).default(`shared`),
            builderCpus: z.coerce.number().int().positive().default(4),
            builderMemoryMb: z.coerce.number().int().positive().default(4096),
            buildTimeoutMinutes: z.coerce.number().int().positive().default(30),
            buildsPerDay: z.coerce.number().int().nonnegative().default(5),
            buildConcurrency: z.coerce.number().int().positive().default(4),
            buildMinutesPerDay: z.coerce.number().int().nonnegative().default(600),
            // Newcomer ramp: an account younger than newAccountDays has newAccountHours as its month's ceiling. Either
            // at 0 disables it.
            newAccountDays: z.coerce.number().int().nonnegative().default(7),
            newAccountHours: z.coerce.number().int().nonnegative().default(10),
            // Same-source caps on NEW machines: distinct accounts handed one in 24 hours per client address, and per
            // email domain (gmail's excepted). 0 disables each; no trusted address (api.trustedIpHeader absent) skips the
            // first.
            provisionsPerIpPerDay: z.coerce.number().int().nonnegative().default(3),
            provisionsPerDomainPerDay: z.coerce.number().int().nonnegative().default(10),
            // The abuse watch (hosted-abuse.ts) over the provider's own per-machine metrics; abuseMinutes 0 turns it off.
            metricsUrl: z.url().default(`https://api.fly.io/prometheus`),
            abuseMinutes: z.coerce.number().int().nonnegative().default(15),
            // A machine is judged only once its current awake stretch is this long, on this window's average.
            abuseWindowMinutes: z.coerce.number().int().positive().default(90),
            // CPU busy share (0..1 of the machine's CPUs) and egress (GB per hour) at or above which the window is a
            // strike; egress 0 disables that rule.
            abuseCpuShare: z.coerce.number().min(0).max(1).default(0.85),
            abuseEgressGbPerHour: z.coerce.number().nonnegative().default(10),
            // Strikes within abuseStrikeDays that suspend the account's hosted lane; 0 never suspends automatically.
            abuseStrikesToSuspend: z.coerce.number().int().nonnegative().default(2),
            abuseStrikeDays: z.coerce.number().int().positive().default(30),
        })
        .prefault({}),
    // Public model browsing, using only platform-owned source credentials.
    modelCatalog: z
        .object({
            // JSON array of integration catalog sources (models/catalog-sources.ts). Contains service-account headers;
            // never user credentials. An unconfigured integration is advertised without model versions.
            sources: z.string().default(`[]`).meta({ secret: true }),
        })
        .prefault({}),
    // (2026-12-21) The free trial is gone, and these two are what is left of its settings: the names Repair's keys and
    // models were set under while Repair shared them. Repair reads them only where REPAIR_KEYS or REPAIR_MODELS is
    // empty (repair/repair-upstream.ts), so a deployment that set only TRIAL_KEYS keeps Repair with no change.
    trial: z
        .object({
            keys: z.string().default(``).meta({ secret: true }),
            models: z.string().default(``),
        })
        .prefault({}),
    // Repair agent in the desktop app: session-authenticated turns on the platform's own model keys.
    repair: z
        .object({
            // Comma-separated model keys, tried in order; empty reads TRIAL_KEYS, and both empty turns Repair off.
            keys: z.string().default(``).meta({ secret: true }),
            // Google's OpenAI-compatible endpoint; any OpenAI-shaped upstream works.
            baseUrl: z.url().default(`https://generativelanguage.googleapis.com/v1beta/openai`),
            // Comma-separated model ids in preference order; empty reads TRIAL_MODELS, and both empty use the Google
            // models named in repair-upstream.ts.
            models: z.string().default(``),
            dailyTurns: z.coerce.number().int().nonnegative().default(48),
            maxTokensPerTurn: z.coerce.number().int().positive().default(4096),
        })
        .prefault({}),
    // The hosted plan, sold via Stripe; no key/price means no plan and the hosted lane stays free-lane only.
    hostedPlan: z
        .object({
            stripeSecretKey: z.string().default(``).meta({ secret: true }),
            // Where the Stripe client sends calls; tests point it at a stand-in that speaks Stripe's own shapes.
            stripeApiUrl: z.url().default(`https://api.stripe.com/v1`),
            // Webhook signing secret; without it, subscription events are refused.
            stripeWebhookSecret: z.string().default(``).meta({ secret: true }),
            // Comma-separated `tier=price_id` pairs, one per paid rung of the ladder (`standard=price_x,max=price_y`).
            // A pairs list rather than a field per rung, so adding a rung is a ladder edit and one env var, never a
            // schema change. A rung with no price here is not on sale; every rung unpriced means no plan at all.
            stripePrices: z.string().default(``),
            // Comma-separated emails treated as on-plan without a subscription; checked live, never seeded as rows.
            compEmails: z.string().default(``),
            // The Stripe customer portal configuration (`bpc_…`) Billing's "Payment and invoices" opens, or empty for the
            // account's default. Plans change per sandbox in the app, so the one named here should offer the card,
            // invoices and billing details only: a cancel or quantity change made in the portal bypasses every sandbox.
            stripePortalConfiguration: z.string().default(``),
        })
        .prefault({}),
    api: z
        .object({
            url: z.url().default(`http://localhost:6480`),
            port: z.coerce.number().int().positive().default(6480),
            // Loopback in dev; a container must set 0.0.0.0 for a reverse proxy to reach it, which still terminates
            // TLS.
            host: z.string().default(`127.0.0.1`),
            // Dev TLS cert/key so the API serves https, since Google's One Tap needs it; empty in prod behind a proxy.
            httpsKey: z.string().default(``),
            httpsCert: z.string().default(``),
            // The one header the proxy in front sets to the caller's address; what sessions and the same-source caps
            // trust. Empty trusts nothing, so a self-hosted platform without a proxy records no addresses at all.
            trustedIpHeader: z.string().default(`cf-connecting-ip`),
            // Off, this process answers requests and runs none of the scheduled jobs (main.ts): a second api beside one that
            // runs them. The jobs' locks keep two processes apart while one runs, not from each keeping the interval.
            jobs: z.stringbool().default(true),
            // The build this process is (API_BUILD), baked into the image by its Dockerfile and answered by /health so a
            // deploy can wait for the image it pushed. Never set by a deployment: a compose file naming it would blank it.
            build: z.string().default(`unreleased`),
        })
        .prefault({}),
    // (2026-12-14) Shared links (share/): the encrypted copies a sandbox
    // hands over so a link opens while it is off. Every key is optional; with `origin` empty the platform keeps none,
    // `shareCreate` answers 503 and no host serves the viewer.
    share: z
        .object({
            // The origin links are made on and the viewer is served from (`https://intentic.link`), a host of its own:
            // never the api's or the editor's, since a viewer page must not share their cookies or origin.
            origin: z.string().default(``),
            // Where ciphertext is kept: `fs` (a directory, for development and self-hosting) or `s3` (an S3-compatible
            // bucket, meant for Cloudflare R2).
            storage: z.enum([`fs`, `s3`]).default(`fs`),
            // The `fs` store's directory; empty is `.local/shares` under the api's working directory (gitignored).
            // Mount a volume there in a container, or the copies go with it.
            dir: z.string().default(``),
            // The `s3` store: bucket, endpoint (R2's `https://<account>.r2.cloudflarestorage.com`), region (`auto` for
            // R2) and an access key scoped to that bucket.
            s3Bucket: z.string().default(``),
            s3Endpoint: z.string().default(``),
            s3Region: z.string().default(`auto`),
            s3AccessKeyId: z.string().default(``),
            s3SecretAccessKey: z.string().default(``).meta({ secret: true }),
            // The HMAC key a gated share's passes are signed with; empty derives one from BETTER_AUTH_SECRET, so
            // rotating that also ends every pass.
            passSecret: z.string().default(``).meta({ secret: true }),
            // The Google client (a Web application one whose authorized JavaScript origin is `origin`) an invited
            // visitor signs in with; empty offers only the mailed code.
            googleClientId: z.string().default(``),
            // The limits every account gets; the contract's defaults (api-contract share-schemas.ts).
            fileMaxBytes: z.coerce.number().int().positive().default(SHARE_FILE_MAX_BYTES),
            maxBytes: z.coerce.number().int().positive().default(SHARE_MAX_BYTES),
            accountMaxBytes: z.coerce.number().int().positive().default(SHARE_ACCOUNT_MAX_BYTES),
        })
        .prefault({}),
    // (2026-12-27) The relay (TURN) live calls between two people's browsers fall back to where no network between them lets
    // one straight through (calls/relay-passes.ts). Either a Cloudflare Realtime TURN key, or a TURN server's addresses and
    // the secret it shares (coturn's `use-auth-secret`), which wins when both are set. All empty: calls go straight or not
    // at all.
    calls: z
        .object({
            turnKeyId: z.string().default(``),
            turnKeySecret: z.string().default(``).meta({ secret: true }),
            // Comma-separated: `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp`.
            turnUrls: z.string().default(``),
            turnSecret: z.string().default(``).meta({ secret: true }),
        })
        .prefault({}),
    // The agent wallet's signer (wallet/). The platform holds no key material: a custody provider does, and the wallet is
    // off until the chosen provider's credentials are all set (wallet-custody.ts walletEnabled).
    wallet: z
        .object({
            // (2026-12-21) `generic`: the HTTP gateway at custodyUrl under custodyKey (wallet-custody.ts). `cdp`: Coinbase
            // CDP Server Wallet v2 under the CDP_* credentials below (wallet-cdp.ts), the one that can withdraw.
            custodyProvider: z.enum([`generic`, `cdp`]).default(`generic`),
            custodyUrl: z.string().default(``),
            custodyKey: z.string().default(``).meta({ secret: true }),
            // On Base mainnet, wallet.fund answers a Coinbase Onramp page for the member's address, minted with the CDP API
            // key (wallet-fund.ts); off, it refuses. Base Sepolia always answers Circle's faucet.
            onramp: z.stringbool().default(false),
        })
        .prefault({}),
    // (2026-12-21) The Coinbase Developer Platform project behind WALLET_CUSTODY_PROVIDER=cdp and the onramp: the API key's
    // id and secret (the Bearer JWT on every call: an Ed25519 key as base64, or an ECDSA one as PEM) and the Wallet
    // Secret (the X-Wallet-Auth JWT CDP asks of every call that creates an account or signs, base64 DER).
    cdp: z
        .object({
            apiKeyId: z.string().default(``),
            apiKeySecret: z.string().default(``).meta({ secret: true }),
            walletSecret: z.string().default(``).meta({ secret: true }),
            // CDP's API host (wallets, the onramp); pointed elsewhere only for a test double.
            url: z.url().default(`https://api.cdp.coinbase.com`),
            // The platform's own CDP account that puts a withdrawal on chain and pays its gas (wallet-cdp.ts), found or
            // made by this name; it must hold ETH on each network it relays on. Empty switches withdrawals off.
            // CDP's account-name rule: 2 to 36 letters, digits and inner hyphens.
            relayerName: z
                .string()
                .regex(/^(?:[A-Za-z0-9][A-Za-z0-9-]{0,34}[A-Za-z0-9])?$/)
                .default(`intentic-relayer`),
            // (2026-12-21) The same on Solana: the platform's own CDP Solana account that pays a withdrawal's fee, and the
            // rent of the recipient's USDC account where it has none (wallet-withdraw.ts), found or made by this name; it
            // must hold SOL on each cluster it pays on. Empty switches Solana withdrawals off.
            solanaRelayerName: z
                .string()
                .regex(/^(?:[A-Za-z0-9][A-Za-z0-9-]{0,34}[A-Za-z0-9])?$/)
                .default(`intentic-solana-relayer`),
            // A CDP account policy (its id) attached to every member account the platform makes or finds, so CDP itself
            // refuses to sign anything but USDC transfers. Accept signEvmTypedData only for the USDC contracts; reject
            // signEvmHash, signEvmTransaction, sendEvmTransaction and signEvmMessage. Never on the relayer. Empty: none.
            accountPolicyId: z.string().default(``),
            // (2026-12-21) The same for every member's Solana account: a policy of signSolTransaction rules (USDC's mint
            // and the programs a payment or withdrawal calls only; no sendSolTransaction, no signSolMessage). Its own setting, since an EVM-only policy
            // would leave a Solana account's signing unruled. Empty: none.
            solanaAccountPolicyId: z.string().default(``),
        })
        .prefault({}),
    // (2026-12-21) Cards for one purchase each (wallet/wallet-cards.routes.ts), on two rails, each off until configured. Stripe
    // Issuing: one single-use virtual card per approved purchase, spent from the operator's own Issuing balance (the
    // operator recoups it; nothing here bills the owner). Off until the key, the webhook secret and `stripePanAttested`
    // are all set: serving a card's full number through the API makes the operator a PCI-DSS service provider.
    walletCards: z
        .object({
            stripeKey: z.string().default(``).meta({ secret: true }),
            // Signs `POST /wallet/cards/webhook` (Issuing's real-time authorizations, authorizations and transactions).
            stripeWebhookSecret: z.string().default(``).meta({ secret: true }),
            // Where the Issuing client sends calls; pointed elsewhere only for a test double.
            stripeApiUrl: z.url().default(`https://api.stripe.com`),
            // The currency the Issuing account makes cards in (its balance's); a purchase in another is refused.
            currency: z
                .string()
                .regex(/^[A-Za-z]{3}$/)
                .transform((code) => code.toLowerCase())
                .default(`usd`),
            // The operator's statement that they are PCI-DSS compliant as a service provider, which reading a card's
            // number and CVC from Issuing's API and handing them to a sandbox makes them. False keeps Issuing off.
            stripePanAttested: z.stringbool().default(false),
            // What a card may take over the approved amount (FX, rounding), percent; at most CARD_BUFFER_PERCENT_MAX.
            bufferPercent: z.coerce.number().min(0).max(CARD_BUFFER_PERCENT_MAX).default(2),
            // How long a card lasts unspent once live, minutes.
            lifeMinutes: z.coerce.number().int().positive().max(1440).default(15),
        })
        .prefault({}),
    // (2026-12-21) Link's agent spend requests (wallet/card-link.ts): a card from the owner's own Link wallet, which Link
    // asks them to approve again in its own app. Off while clientId is empty. Link agent payments are for Link customers
    // in the US and Canada.
    link: z
        .object({
            // The OAuth client the device sign-in runs under.
            clientId: z.string().default(``),
            // Link's API and sign-in hosts; pointed elsewhere only for a test double.
            apiUrl: z.url().default(`https://api.link.com`),
            loginUrl: z.url().default(`https://login.link.com`),
        })
        .prefault({}),
    // Push relay's Apple credential: the only way a daemon can notify iOS, since Apple only accepts pushes from it.
    apns: z
        .object({
            // The .p8 file's contents; literal \n escapes are accepted.
            keyP8: z.string().default(``).meta({ secret: true }),
            // The key's id and the team it belongs to, from the Apple developer portal.
            keyId: z.string().default(``),
            teamId: z.string().default(``),
            // APNs routes pushes by this (`apns-topic`).
            bundleId: z.string().default(`dev.intentic.app`),
            // Apple's production gateway; point at the sandbox host for development builds instead.
            url: z.url().default(`https://api.push.apple.com`),
        })
        .prefault({}),
    // Push relay's Firebase credential: the only way a sandbox can reach an Android app (the Intentic Device app, woken;
    // the editor app dev.intentic.app, told what to fetch and show), since FCM only accepts sends from the app's publisher.
    // Both apps are registered in the one Firebase project (intentic-device), so one service account sends to either's
    // tokens. Empty disables Android channels; the relay then 404s them.
    fcm: z
        .object({
            // The Firebase project's service account key, the whole JSON file as one string (FCM_SERVICE_ACCOUNT).
            serviceAccount: z.string().default(``).meta({ secret: true }),
            // Google's FCM HTTP v1 endpoint; point elsewhere only for a test double.
            url: z.url().default(`https://fcm.googleapis.com`),
        })
        .prefault({}),
    // Pino logging: level sets verbosity, pretty toggles colorized dev output vs single-line JSON in prod.
    log: z
        .object({
            level: z.enum([`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`]).default(`info`),
            // z.stringbool parses true/false/1/0; z.coerce.boolean treats any non-empty string, even 'false', as true.
            pretty: z.stringbool().default(process.env[`NODE_ENV`] !== `production`),
        })
        .prefault({}),
});

// Merge order, later wins: .env file, then process env, then CLI args.
const definition = {
    schema: configSchema,
    sources: [envFile(rootEnv), env(), cliArgs()],
} satisfies ConfigDefinition<typeof configSchema>;

export type Config = z.infer<typeof configSchema>;

// The dotted path of every field the schema marks secret, under `schema`.
const secretPaths = (schema: unknown, path: readonly string[] = []): string[] => {
    if (schema instanceof z.ZodType && schema.meta()?.[`secret`] === true) {
        return [path.join(`.`)];
    }
    if (schema instanceof z.ZodPrefault) {
        return secretPaths(schema.unwrap(), path);
    }
    return schema instanceof z.ZodObject ? Object.entries(schema.shape).flatMap(([key, field]) => secretPaths(field, [...path, key])) : [];
};

// What to mask() before logging the config.
export const CONFIG_SECRETS = secretPaths(configSchema);

export const loadConfig = (): Config => loadPuristicConfig(definition);
