import type { RawContext } from "@intentic/contract-serve";
import { json } from "../../transport";

// The deployments extension's backend namespace (/x/intentic.deployments), which its view reads through `api.backend`:
// each paired computer's board, the workspace's deployments, their history and pipelines, and the inside of a
// stack (live figures, compose files, a container's files and what changed in it). The fixture holds the states the
// view is built to show: build-box runs a shop's staging and production from one repository, staging with one service
// down beside running siblings (the case the board used to call "running"), production a few commits behind it, a
// Grafana with a newer image, and a stack stopped on purpose; ada-pc runs a repository's dev database and two sandboxes.
// The presses answer as the real backend does and the boards do not move: this is a recording.

const DEPLOY = `/x/intentic.deployments`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number): number => Date.now() - ms;
const iso = (ms: number): string => new Date(ago(ms)).toISOString();

interface Service {
    readonly name: string;
    readonly image: string;
    readonly updateAvailable: boolean;
    readonly state: string;
    readonly status: string;
    readonly container: string;
    readonly since: number;
    readonly ports?: readonly string[];
    readonly restart?: string;
    readonly exitCode?: number;
}

interface Stack {
    readonly kind: `stack`;
    readonly id: string;
    readonly name: string;
    readonly state: string;
    readonly updateAvailable: boolean;
    readonly services: readonly Service[];
    readonly url: string;
    readonly folder: string;
    readonly managed: boolean;
    // Another sandbox deployed it, by its address: the board wears that one's logo, and only reads the stack.
    readonly ownedElsewhere?: boolean;
    readonly ownedBy?: string;
}

// Docker's own words for a container that has run since then.
const upSince = (since: number): string => {
    const hours = Math.round((Date.now() - since) / HOUR);
    return hours < 48 ? `Up ${hours} hours` : `Up ${Math.round(hours / 24)} days`;
};

const service = (name: string, image: string, over: Partial<Service> = {}): Service => {
    const since = over.since ?? ago(3 * 24 * HOUR);
    return { name, image, updateAvailable: false, state: `up`, status: upSince(since), container: `${name}-1`, since, ...over };
};

const stack = (name: string, state: string, services: readonly Service[], over: Partial<Stack> = {}): Stack => ({
    kind: `stack`,
    id: name,
    name,
    state,
    updateAvailable: services.some((entry) => entry.updateAvailable),
    services,
    url: ``,
    folder: `/srv/intentic/stacks/${name}`,
    managed: true,
    ...over,
});

const from = (ownedBy: string): Partial<Stack> => ({ ownedElsewhere: true, ownedBy });

const SHOP_SERVICES = (tag: string) => [
    service(`web`, `ghcr.io/acme/shop-web:${tag}`, { ports: [`443->3000/tcp`] }),
    service(`api`, `ghcr.io/acme/shop-api:${tag}`, { ports: [`8080/tcp`] }),
    service(`postgres`, `postgres:17`, { ports: [`5432/tcp`] }),
    service(`redis`, `redis:7-alpine`),
];

// A platform as one is really run: images pinned by digest beside a rolling `latest`, a helper named by its digest alone, a
// migration that ran once and finished. What a digest looks like to a reader is the view's to solve.
const PG_DIGEST = `sha256:77f585114c32fbca283dc835b0596f4e52b51b4c6662d7810b2f4084f60a1873`;
const TUNNEL_DIGEST = `sha256:072c067d25ccbe61d46e18f0d0723255f2bb5304f7317caa95b27031520ff92c`;
const SOCAT_DIGEST = `sha256:74a779f66fde2edfc94d0a310bf6d5605ebe24e2ef49997a8a78b69494be764d`;
const PLATFORM_SERVICES = [
    service(`api`, `ghcr.io/acme/api:latest`, { ports: [`3000/tcp`], since: ago(8 * HOUR) }),
    service(`cloudflared`, `cloudflare/cloudflared:2026.9.3@${TUNNEL_DIGEST}`, { since: ago(21 * 24 * HOUR) }),
    service(`ingress`, `ghcr.io/acme/ingress:latest`, { ports: [`8080/tcp`], since: ago(8 * HOUR) }),
    service(`migrate`, `ghcr.io/acme/api:latest`, { state: `done`, status: `Exited (0) 8 hours ago`, restart: `no`, exitCode: 0, since: ago(8 * HOUR) }),
    service(`postgres`, `postgres:18.6-alpine3.24@${PG_DIGEST}`, { ports: [`5432/tcp`], since: ago(21 * 24 * HOUR) }),
    service(`web`, `ghcr.io/acme/web:latest`, { ports: [`80/tcp`], since: ago(8 * HOUR) }),
];

const BOARDS = {
    "build-box": {
        source: `device`,
        komodoUrl: ``,
        deviceRoot: `/srv/intentic/stacks`,
        reachable: true,
        repos: [{ repo: `acme-docs`, projectName: `acme-docs`, composePath: `acme-docs/compose.yaml`, suggestions: [`docs`] }],
        resources: [
            stack(`acme-platform`, `running`, PLATFORM_SERVICES),
            stack(`acme-platform-ha`, `running`, [service(`pg-relay`, `alpine/socat@${SOCAT_DIGEST}`, { since: ago(11 * 24 * HOUR) }), service(`guard`, `acme-platform-ha-tools:local`, { since: ago(11 * 24 * HOUR) })]),
            stack(`shop-prod`, `running`, SHOP_SERVICES(`4f1c2ab`)),
            stack(`shop-staging`, `unhealthy`, [
                ...SHOP_SERVICES(`9e07d31`).slice(0, 3),
                service(`worker`, `ghcr.io/acme/shop-worker:9e07d31`, {
                    state: `down`,
                    status: `Exited (0) 3 hours ago`,
                    restart: `unless-stopped`,
                    exitCode: 0,
                    since: ago(3 * HOUR),
                }),
            ]),
            stack(`grafana`, `running`, [service(`grafana`, `grafana/grafana:11.4`, { updateAvailable: true, ports: [`3001->3000/tcp`], since: ago(9 * 24 * HOUR) })], {
                managed: false,
                folder: `/home/ops/grafana`,
            }),
            // From two of the owner's cloud sandboxes (world/account.ts), one with a logo and one without, and from one that is
            // not on their account.
            stack(`docs`, `running`, [service(`web`, `ghcr.io/acme/docs:2f61c0e`)], from(`https://docs-site.demo.invalid`)),
            stack(`api-preview`, `stopped`, [service(`api`, `ghcr.io/acme/api:77ab012`, { state: `stopped`, status: `Exited (0) 2 days ago`, restart: `no`, exitCode: 0, since: ago(2 * 24 * HOUR) })], from(`https://api-staging.demo.invalid`)),
            stack(`partner-feed`, `unhealthy`, [service(`sync`, `ghcr.io/partner/feed:1.8`, { state: `failing`, status: `Restarting (1) 40 seconds ago`, restart: `always`, exitCode: 1 })], from(`https://sandbox-5d1e90b7c3aa.sbx.intentic.dev`)),
            stack(`load-test`, `stopped`, [service(`k6`, `grafana/k6:latest`, { state: `stopped`, status: `Exited (0) 12 days ago`, restart: `no`, exitCode: 0, since: ago(12 * 24 * HOUR) })], {
                managed: false,
                folder: `/home/ops/load-test`,
            }),
        ],
        servers: [
            {
                id: `build-box`,
                name: `build-box`,
                state: `ok`,
                cpuPercent: 23,
                memPercent: 61,
                diskPercent: 78,
                memUsedBytes: 19.6e9,
                memTotalBytes: 32e9,
                diskUsedBytes: 780e9,
                diskTotalBytes: 1000e9,
                url: ``,
            },
        ],
        alerts: [
            { id: `a1`, type: `StackStateChange`, level: `critical`, resolved: false, ts: ago(3 * HOUR), resource: `shop-staging`, from: `running`, to: `unhealthy`, komodoUrl: `` },
            {
                id: `a2`,
                type: `StackStateChange`,
                level: `critical`,
                resolved: true,
                resolvedAt: ago(19 * HOUR),
                ts: ago(20 * HOUR),
                resource: `shop-prod`,
                from: `running`,
                to: `unhealthy`,
                komodoUrl: ``,
            },
        ],
        agents: [{ stack: `shop-staging`, conversationId: `c-deploy-fix`, kind: `fix`, startedAt: ago(40 * MINUTE) }],
        operations: [
            { stack: `shop-staging`, action: `restart`, by: `agent`, startedAt: ago(35 * MINUTE), finishedAt: ago(34 * MINUTE) },
            { stack: `grafana`, action: `pull`, by: `person`, startedAt: ago(5 * HOUR), finishedAt: ago(5 * HOUR - MINUTE) },
        ],
        seenAt: ago(6 * HOUR),
        sandboxes: [],
    },
    "ada-pc": {
        source: `device`,
        komodoUrl: ``,
        deviceRoot: `C:\\Users\\ada\\intentic\\stacks`,
        reachable: true,
        repos: [],
        resources: [
            stack(`wp-valkey`, `running`, [service(`valkey`, SOCAT_DIGEST, { since: ago(6 * HOUR) })], { managed: false, folder: `C:\\Users\\ada\\repositories\\blog` }),
            stack(`acme-dev-db`, `running`, [service(`postgres`, `postgres:17`, { ports: [`5432->5432/tcp`], since: ago(26 * HOUR) })], { managed: false, folder: `C:\\Users\\ada\\repositories\\acme-shop` }),
        ],
        servers: [{ id: `ada-pc`, name: `ada-pc`, state: `ok`, memUsedBytes: 21e9, memTotalBytes: 64e9, diskUsedBytes: 410e9, diskTotalBytes: 2000e9, url: `` }],
        alerts: [],
        operations: [],
        seenAt: ago(HOUR),
        sandboxes: [
            { name: `acme`, running: true },
            { name: `scratch`, running: false },
        ],
    },
};
type Device = keyof typeof BOARDS;

interface Trigger {
    readonly kind: string;
    readonly by?: `person` | `agent`;
    readonly detail?: string;
}
interface RecordExtra {
    readonly error?: string;
    readonly outputTail?: string;
}

const record = (id: string, stackName: string, commit: string, outcome: string, at: number, trigger: Trigger, over: RecordExtra = {}) => ({
    id,
    repo: `acme-shop`,
    stack: stackName,
    device: `build-box`,
    commit,
    trigger,
    outcome,
    queuedAt: iso(at + 2 * MINUTE),
    startedAt: iso(at + MINUTE),
    endedAt: iso(at),
    secretNames: [`STRIPE_KEY`, `DATABASE_URL`],
    healthySeconds: outcome === `succeeded` ? 30 : undefined,
    ...over,
});

const STAGING_RECORDS = [
    record(`dep-31`, `shop-staging`, `9e07d31a54c2`, `succeeded`, 3 * HOUR + 10 * MINUTE, { kind: `ci`, detail: `main · build #412` }),
    record(`dep-29`, `shop-staging`, `51aa0e8b7710`, `failed`, 27 * HOUR, { kind: `ci`, detail: `main · build #409` }, { error: `worker did not come up healthy in 120s`, outputTail: `worker-1  | Error: STRIPE_KEY is not set\nworker-1  | exited with code 1` }),
    record(`dep-27`, `shop-staging`, `4f1c2ab9031e`, `succeeded`, 2 * 24 * HOUR, { kind: `ci`, detail: `main · build #405` }),
];
const PROD_RECORDS = [
    record(`dep-28`, `shop-prod`, `4f1c2ab9031e`, `succeeded`, 26 * HOUR, { kind: `manual`, by: `agent` }),
    record(`dep-21`, `shop-prod`, `c0de4a1f22b9`, `succeeded`, 6 * 24 * HOUR, { kind: `manual`, by: `person` }),
];

const PLATFORM_COMMIT = `a8d3e41f90c7`;
const PLATFORM_RECORDS = [
    { ...record(`dep-30`, `acme-platform`, PLATFORM_COMMIT, `succeeded`, 8 * HOUR, { kind: `registry`, detail: `ghcr.io/acme/api:latest` }), repo: `infra` },
];

const ENVIRONMENTS = {
    environments: [
        {
            repo: `infra`,
            stack: `acme-platform`,
            device: `build-box`,
            deviceId: `build-box`,
            mode: `images`,
            description: `app.acme.dev and api.acme.dev: web, api, ingress and Postgres behind a Cloudflare tunnel.`,
            triggers: [{ registry: { every: `5m` } }],
            secrets: [`POSTGRES_PASSWORD`, `PLATFORM_TUNNEL_TOKEN`],
            ungranted: [],
            secretsChanged: [],
            current: PLATFORM_RECORDS[0],
            latest: PLATFORM_RECORDS[0],
            state: `running`,
            stateSince: iso(8 * HOUR),
            ownedElsewhere: false,
            problems: [],
        },
        {
            repo: `acme-shop`,
            stack: `shop-staging`,
            device: `build-box`,
            deviceId: `build-box`,
            mode: `images`,
            description: `Staging: every passing build on main`,
            triggers: [{ ci: { branch: `main`, workflow: `build` } }],
            secrets: [`STRIPE_KEY`, `DATABASE_URL`],
            ungranted: [],
            secretsChanged: [],
            current: STAGING_RECORDS[0],
            latest: STAGING_RECORDS[0],
            state: `unhealthy`,
            stateSince: iso(3 * HOUR),
            ownedElsewhere: false,
            problems: [],
        },
        {
            repo: `acme-shop`,
            stack: `shop-prod`,
            device: `build-box`,
            deviceId: `build-box`,
            mode: `images`,
            description: `Production`,
            triggers: [{ after: { stack: `shop-staging` } }],
            secrets: [`STRIPE_KEY`, `DATABASE_URL`, `SENTRY_DSN`],
            ungranted: [`SENTRY_DSN`],
            secretsChanged: [],
            current: PROD_RECORDS[0],
            latest: PROD_RECORDS[0],
            state: `running`,
            stateSince: iso(26 * HOUR),
            ownedElsewhere: false,
            problems: [],
        },
    ],
    manifestErrors: [],
};

const HISTORY = new Map<string, readonly unknown[]>([
    [`shop-prod`, PROD_RECORDS],
    [`acme-platform`, PLATFORM_RECORDS],
]);

const PIPELINES = {
    pipelines: [
        {
            repo: `infra`,
            head: { commit: PLATFORM_COMMIT, subject: `platform: wait for the migration before the api starts`, at: ago(8 * HOUR) },
            stages: [{ stack: `acme-platform`, device: `build-box`, deviceId: `build-box`, commit: PLATFORM_COMMIT, via: `registry`, behind: 0 }],
        },
        {
            repo: `acme-shop`,
            head: { commit: `b3d9f60c11e2`, subject: `Checkout: retry declined cards once`, at: ago(50 * MINUTE) },
            stages: [
                { stack: `shop-staging`, device: `build-box`, deviceId: `build-box`, commit: `9e07d31a54c2`, via: `ci`, behind: 1 },
                { stack: `shop-prod`, device: `build-box`, deviceId: `build-box`, commit: `4f1c2ab9031e`, from: `shop-staging`, via: `after`, behind: 3 },
            ],
        },
    ],
};

const LOGS = new Map<string, string>([
    [
        `shop-staging`,
        [
        `web-1       | ready on :3000`,
        `api-1       | GET /health 200 2ms`,
        `worker-1    | starting queue consumer (concurrency 4)`,
        `worker-1    | connected to redis://redis:6379`,
        `worker-1    | Error: queue "emails" has no consumer group; nothing to do`,
        `worker-1    | exiting 0`,
        `api-1       | POST /checkout 201 84ms`,
        `api-1       | POST /checkout 502 3012ms upstream worker unavailable`,
        `web-1       | GET / 200 11ms`,
        ].join(`\n`),
    ],
]);

interface Entry {
    readonly name: string;
    readonly kind: `file` | `dir`;
    readonly size?: number;
    readonly modifiedAt: number;
}
const FILES = new Map<string, readonly Entry[]>([
    [
        `/`,
        [
        { name: `app`, kind: `dir`, modifiedAt: ago(3 * HOUR) },
        { name: `etc`, kind: `dir`, modifiedAt: ago(30 * 24 * HOUR) },
        { name: `tmp`, kind: `dir`, modifiedAt: ago(3 * HOUR) },
        { name: `usr`, kind: `dir`, modifiedAt: ago(30 * 24 * HOUR) },
        ],
    ],
    [
        `/app`,
        [
        { name: `dist`, kind: `dir`, modifiedAt: ago(3 * HOUR) },
        { name: `node_modules`, kind: `dir`, modifiedAt: ago(3 * HOUR) },
        { name: `package.json`, kind: `file`, size: 1_284, modifiedAt: ago(3 * HOUR) },
        { name: `worker.config.json`, kind: `file`, size: 212, modifiedAt: ago(3 * HOUR) },
        ],
    ],
    [`/tmp`, [{ name: `worker.pid`, kind: `file`, size: 5, modifiedAt: ago(3 * HOUR) }]],
]);

const COMPOSE = `services:
  web:
    image: ghcr.io/acme/shop-web:\${TAG}
    ports: ["443:3000"]
    depends_on: [api]
  api:
    image: ghcr.io/acme/shop-api:\${TAG}
    env_file: .env
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:8080/health"]
  worker:
    image: ghcr.io/acme/shop-worker:\${TAG}
    env_file: .env
    restart: unless-stopped
  postgres:
    image: postgres:17
    volumes: [pg:/var/lib/postgresql/data]
volumes:
  pg: {}
`;

// What the view posts: the stack, and for a resource's logs its id, and for a container's files the path.
interface Posted {
    readonly stack?: string;
    readonly id?: string;
    readonly path?: string;
}
// SAFETY: only the extension's own view posts here (useEstate.ts, useDeploymentBoard.ts), each body a flat object of
// the strings Posted names; a missing one reads as the fixture's default below.
const body = async (context: RawContext): Promise<Posted> => (await context.request.json()) as Posted;
const ok = (): Response => json({ ok: true });

// The stats a computer's agent samples: each running service's CPU wobbles a little per read, as a live one does.
const stats = (device: Device) => async (context: RawContext) => {
    const { stack: name } = await body(context);
    const found: Stack | undefined = BOARDS[device].resources.find((entry) => entry.name === name);
    const services = (found?.services ?? []).filter((entry) => entry.state === `up`);
    return json({
        at: Date.now(),
        services: services.map((entry, index) => ({
            service: entry.name,
            container: entry.container,
            cpuPercent: Math.round((2 + index * 3 + Math.random() * 4) * 10) / 10,
            memoryBytes: (80 + index * 140) * 1024 * 1024,
            memoryLimitBytes: 2 * 1024 * 1024 * 1024,
            pids: 4 + index,
        })),
    });
};

const deviceRoutes = (device: Device) => ({
    [`GET ${DEPLOY}/device/${device}/overview`]: (): Response => json(BOARDS[device]),
    [`POST ${DEPLOY}/device/${device}/seen`]: (): Response => json({ seenAt: Date.now() }),
    [`POST ${DEPLOY}/device/${device}/action`]: ok,
    [`POST ${DEPLOY}/device/${device}/link`]: ok,
    [`POST ${DEPLOY}/device/${device}/deploy`]: (): Response => json({ ok: true, stack: `docs` }),
    [`POST ${DEPLOY}/device/${device}/fix`]: (): Response => json({ conversationId: `c-deploy-fix` }),
    [`POST ${DEPLOY}/device/${device}/environment`]: (): Response => json({ conversationId: `c-deploy-env` }),
    [`POST ${DEPLOY}/device/${device}/logs`]: async (context: RawContext): Promise<Response> => {
        const { id } = await body(context);
        return json({ stdout: LOGS.get(id ?? ``) ?? `${id ?? `app`}-1  | ready`, stderr: `` });
    },
    [`POST ${DEPLOY}/device/${device}/stats`]: stats(device),
    [`POST ${DEPLOY}/device/${device}/config`]: (): Response =>
        json({ files: [{ path: `compose.yaml`, text: COMPOSE, truncated: false }], env: [{ path: `.env`, names: [`TAG`, `STRIPE_KEY`, `DATABASE_URL`] }] }),
    [`POST ${DEPLOY}/device/${device}/files`]: async (context: RawContext): Promise<Response> => {
        const { path } = await body(context);
        const at = path ?? `/`;
        return json({ path: at, entries: FILES.get(at) ?? [], truncated: false });
    },
    [`POST ${DEPLOY}/device/${device}/file`]: async (context: RawContext): Promise<Response> => {
        const { path } = await body(context);
        const text = (path ?? ``).endsWith(`.json`) ? `{\n    "queues": ["orders"],\n    "concurrency": 4\n}\n` : `41\n`;
        return json({ path, size: text.length, binary: false, text, truncated: false });
    },
    [`POST ${DEPLOY}/device/${device}/diff`]: (): Response =>
        json({
            changes: [
                { kind: `changed`, path: `/app/worker.config.json` },
                { kind: `added`, path: `/tmp/worker.pid` },
                { kind: `deleted`, path: `/app/dist/legacy-queue.js` },
            ],
            truncated: false,
        }),
});

export const deploymentsBackend = {
    ...deviceRoutes(`build-box`),
    ...deviceRoutes(`ada-pc`),
    [`GET ${DEPLOY}/environments`]: (): Response => json(ENVIRONMENTS),
    [`GET ${DEPLOY}/environments/records`]: (): Response => json({ records: [...PLATFORM_RECORDS, ...STAGING_RECORDS, ...PROD_RECORDS] }),
    [`GET ${DEPLOY}/environments/pipelines`]: (): Response => json(PIPELINES),
    [`GET ${DEPLOY}/environments/history`]: (context: RawContext): Response =>
        json({ records: HISTORY.get(context.url.searchParams.get(`stack`) ?? ``) ?? STAGING_RECORDS }),
    [`POST ${DEPLOY}/environments/deploy`]: (): Response => json({ record: { ...STAGING_RECORDS[0], id: `dep-32`, outcome: `queued` } }),
    [`POST ${DEPLOY}/environments/rollback`]: (): Response => json({ record: { ...STAGING_RECORDS[2], id: `dep-33`, outcome: `queued` } }),
    [`POST ${DEPLOY}/environments/promote`]: (): Response => json({ record: { ...PROD_RECORDS[0], id: `dep-34`, outcome: `queued` } }),
} satisfies Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>>;
