import { generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { freePort } from "@intentic/base/fs";
import { mintCertificate } from "./certs.js";
import { createNetwork, execIn, IPS, isRunning, logsOf, removeContainer, removeNetwork, startContainer, sweepStrays } from "./containers.js";
import { dockerAvailable, HOST, plainUrlFor, PUBLISH_HOST, requireLoopback, urlFor } from "./docker.js";
import { IMAGES } from "./images.js";

// Stands up everything every onboarding path shares (postgres, the stand-in model, the platform api, the SPA); only
// getting a connected sandbox differs, which lives in a provisioner. Api and SPA are the branch's own images
// (images.ts); everything else is a pinned published image.

// Pinned to match the self-hosted platform's own compose file.
// SPA fronted by TLS here, not its own image, since the api is https and same-site includes scheme.
const NGINX_IMAGE = `nginx:1.30.5-alpine3.24@sha256:bf3201ab56f23e5954646379c775d511fc466e9f11376d9725361064ad07ed35`;

const TLS_FRONT_CONF = `server {
    listen 443 ssl;
    ssl_certificate /tls/cert.pem;
    ssl_certificate_key /tls/key.pem;
    location / {
        proxy_pass http://web:80;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
}
`;

const POSTGRES_IMAGE = `postgres:18.6-alpine3.24@sha256:77f585114c32fbca283dc835b0596f4e52b51b4c6662d7810b2f4084f60a1873`;

// Not secrets: this database exists for the length of one run, on a network of its own.
const DB = { user: `app`, password: `app`, name: `app` } as const;
// The same database is why the api migrates it without its pre-migration dump: nothing to keep one of, and no /backups
// volume to write it to, where the image's boot refuses to migrate unless told.
const MIGRATE_WITHOUT_BACKUP = `1`;

// Trial switch: any non-empty value turns it on; off by default, so without this every model list is empty.
const TRIAL_KEY = `onboarding-trial-key`;
// A signing key alone hands out setup codes; `.test` is unroutable, so the tunnel dial fails harmlessly.
// allow(crypto-primitives): the onboarding world's throwaway ingress key: the platform derives its hsig/1 twin from it (hybrid-keys.ts), and `.test` is never dialled
const INGRESS_SIGNING_KEY = generateKeyPairSync(`ed25519`).privateKey.export({ type: `pkcs8`, format: `pem` }).toString();
export const SANDBOX_ZONE = `sbx.onboarding.test`;
const INGRESS_URL = `https://ingress.${SANDBOX_ZONE}`;
export const TRIAL_MODEL = `fake-flash-latest`;
// What the journey asserts it read on screen; distinctive enough that no UI copy could match it.
export const TRIAL_REPLY = `The onboarding journey reached the model.`;

export interface World {
    readonly apiUrl: string;
    /** The platform api as a container on its own network reaches it; what the compose bootstrap curls. */
    readonly apiHostUrl: string;
    readonly webUrl: string;
    readonly databaseUrl: string;
    readonly networkName: string;
    /** The api address a container reaches; what a provisioned sandbox is told to announce to. */
    readonly apiInternalUrl: string;
    readonly betterAuthSecret: string;
    stop(): Promise<void>;
}

const tailOf = async (container: string): Promise<string> => `\n--- ${container} ---\n${await logsOf(container)}`;

// Waits for a service, naming what it waited for and what it last saw, so a timeout is fixable, not a mystery.
// `container` checks for an exit on every poll, so a crash reports immediately instead of hanging out the full budget.
export const waitForHttp = async (url: string, what: string, timeoutMs: number, container?: string): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    let last = `never attempted`;
    const tail = async (): Promise<string> => (container === undefined ? `` : await tailOf(container));
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
            if (response.status < 500) {
                return;
            }
            last = `HTTP ${response.status}`;
        } catch (error) {
            last = errorMessage(error);
        }
        if (container !== undefined && !(await isRunning(container))) {
            throw new Error(`${what} exited before it answered at ${url}, last attempt: ${last}${await tail()}`);
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
    throw new Error(`${what} never answered at ${url} within ${Math.round(timeoutMs / 1000)}s, last attempt: ${last}${await tail()}`);
};

// A STARTED POSTGRES IS NOT A POSTGRES THAT TAKES CONNECTIONS, and the api is what pays for the difference: its
// first act is `prisma migrate deploy`, which has no retry, so a database still in initdb stops the container on
// `P1001: Can't reach database server at postgres:5432` — the world then reports the api as the thing that died.
// The published port proves nothing here: docker-proxy binds it the moment the container exists and accepts a
// connection before a server is listening, so `requireLoopback` passes over the whole init.
//
// This is the gate the self-hosted compose file already holds (`depends_on: postgres: condition: service_healthy`,
// _tools/selfhost/platform/docker-compose.yml), asked the same way and of the same image.
const waitForPostgres = async (container: string, timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    let last = `never attempted`;
    while (Date.now() < deadline) {
        // OVER TCP (-h), which is the interface the api uses. The default unix socket answers DURING init — the
        // entrypoint runs the schema setup against a temporary server that listens on nothing else.
        const failure = await execIn(container, [`pg_isready`, `-h`, `127.0.0.1`, `-p`, `5432`, `-U`, DB.user, `-d`, DB.name], 15_000).then(
            () => undefined,
            (error: unknown) => errorMessage(error),
        );
        if (failure === undefined) {
            return;
        }
        last = failure;
        if (!(await isRunning(container))) {
            throw new Error(`postgres exited before it accepted connections, last attempt: ${last}${await tailOf(container)}`);
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
    throw new Error(
        `postgres never accepted connections within ${Math.round(timeoutMs / 1000)}s, last attempt: ${last}${await tailOf(container)}`,
    );
};

export const startWorld = async (): Promise<World> => {
    if (!(await dockerAvailable())) {
        throw new Error(`the onboarding tier needs a Docker daemon and found none`);
    }
    // Whatever a killed run left behind, before this one takes the names and the subnet.
    await sweepStrays();

    const run = randomBytes(4).toString(`hex`);
    const networkName = `intentic-onboarding-${run}`;
    const names = {
        postgres: `intentic-onboarding-postgres-${run}`,
        upstream: `intentic-onboarding-upstream-${run}`,
        api: `intentic-onboarding-api-${run}`,
        web: `intentic-onboarding-web-${run}`,
        webtls: `intentic-onboarding-webtls-${run}`,
    };
    // Pre-allocated rather than left to Docker, so the api and SPA know each other's origin before either starts.
    const [dbPort, upstreamPort, apiPort, webPort] = await Promise.all([
        freePort(PUBLISH_HOST),
        freePort(PUBLISH_HOST),
        freePort(PUBLISH_HOST),
        freePort(PUBLISH_HOST),
    ]);

    const started: string[] = [];
    const stop = async (): Promise<void> => {
        // `ONBOARDING_KEEP=1` leaves the whole world up, for reading a container's log after a failure.
        if (process.env[`ONBOARDING_KEEP`] === `1`) {
            return;
        }
        // Reverse order, and never throwing: a teardown that fails hides whatever the run was reporting.
        for (const name of started.toReversed()) {
            await removeContainer(name);
        }
        await removeNetwork(networkName);
    };

    try {
        await createNetwork(networkName);

        await startContainer({
            name: names.postgres,
            image: POSTGRES_IMAGE,
            network: networkName,
            ip: IPS.postgres,
            alias: `postgres`,
            env: { POSTGRES_DB: DB.name, POSTGRES_USER: DB.user, POSTGRES_PASSWORD: DB.password },
            ports: { 5432: dbPort },
        });
        started.push(names.postgres);

        // This tier's one environmental check, done once here, so a bad environment fails with one message, not four.
        await requireLoopback(dbPort, `postgres`);
        const apiUrl = urlFor(apiPort);
        const webUrl = urlFor(webPort);
        const tls = await mintCertificate();

        await startContainer({
            name: names.upstream,
            image: IMAGES.upstream,
            network: networkName,
            ip: IPS.upstream,
            alias: `upstream`,
            env: { FAKE_UPSTREAM_MODELS: TRIAL_MODEL, FAKE_UPSTREAM_REPLY: TRIAL_REPLY },
            ports: { 8099: upstreamPort },
        });
        started.push(names.upstream);
        await waitForHttp(`${plainUrlFor(upstreamPort)}/health`, `the stand-in model`, 60_000, names.upstream);

        // Here rather than beside the container that needs it, so postgres finishes initialising while the
        // stand-in model boots instead of afterwards.
        await waitForPostgres(names.postgres, 120_000);

        // At least 32 characters; shorter triggers a Better Auth warning that's noise in this log.
        const betterAuthSecret = `onboarding-journey-secret-0123456789abcdef`;
        await startContainer({
            name: names.api,
            image: IMAGES.api,
            network: networkName,
            ip: IPS.api,
            alias: `api`,
            env: {
                DATABASE_URL: `postgresql://${DB.user}:${DB.password}@postgres:5432/${DB.name}`,
                BETTER_AUTH_SECRET: betterAuthSecret,
                SECRETS_KEY: randomBytes(32).toString(`hex`),
                // Both are browser-facing, so both carry the outside address even though this is a container.
                API_URL: apiUrl,
                WEB_ORIGIN: webUrl,
                // Trial switched on; base ends in `/openai` so the platform derives the native model listing too.
                TRIAL_KEYS: TRIAL_KEY,
                TRIAL_BASE_URL: `http://upstream:8099/v1beta/openai`,
                TRIAL_MODELS: TRIAL_MODEL,
                // Reachability: lets the wizard mint a setup code; the platform signs, the box carries the grant.
                INGRESS_SIGNING_KEY,
                INGRESS_URL,
                INGRESS_ZONE: SANDBOX_ZONE,
                LOG_PRETTY: `false`,
                MIGRATE_WITHOUT_BACKUP,
                // Api serves its own TLS, as a dev run does; nothing verifies this pair.
                API_HTTPS_KEY: `/tls/key.pem`,
                API_HTTPS_CERT: `/tls/cert.pem`,
            },
            mounts: { [tls.dir]: `/tls` },
            ports: { 6480: apiPort },
        });
        started.push(names.api);
        // Generous: not a boot wait, but every migration applying to an empty db, then a schema-match check.
        await waitForHttp(`${apiUrl}/api/auth/ok`, `the platform api`, 420_000, names.api);

        await startContainer({
            name: names.web,
            image: IMAGES.web,
            network: networkName,
            ip: IPS.web,
            alias: `web`,
            // Substituted into the served env.js at container start, the api origin the SPA calls.
            env: { API_URL: apiUrl },
        });
        started.push(names.web);

        const confPath = join(tls.dir, `front.conf`);
        await writeFile(confPath, TLS_FRONT_CONF, `utf8`);
        await startContainer({
            name: names.webtls,
            image: NGINX_IMAGE,
            network: networkName,
            ip: IPS.webtls,
            alias: `webtls`,
            mounts: { [tls.dir]: `/tls`, [confPath]: `/etc/nginx/conf.d/default.conf` },
            ports: { 443: webPort },
        });
        started.push(names.webtls);
        await waitForHttp(webUrl, `the web app`, 60_000, names.webtls);

        return {
            apiUrl,
            // What a container elsewhere curls; reaches the platform via the docker host, like a real one.
            apiHostUrl: `https://host.docker.internal:${apiPort}`,
            webUrl,
            databaseUrl: `postgresql://${DB.user}:${DB.password}@${HOST}:${dbPort}/${DB.name}`,
            networkName,
            apiInternalUrl: `http://api:6480`,
            betterAuthSecret,
            stop,
        };
    } catch (cause) {
        await stop();
        throw cause;
    }
};
