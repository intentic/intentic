import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { repoRoot } from "@intentic/constants/node";
import { startContainer } from "@intentic/testing/containers";
import { GenericContainer, Wait } from "testcontainers";

const exec = promisify(execFile);

// The pin the platform's own compose file and migrations job run, so a suite meets production's database.
const POSTGRES_IMAGE = `postgres:18.7-alpine3.24`;

// A cold runner has to pull Postgres and replay the deployed migration history before any assertion can run.
export const POSTGRES_START_MS = 240_000;

export interface TestPostgres {
    readonly url: string;
    readonly stop: () => Promise<void>;
}

/** A Postgres of the suite's own, with the migration history replayed the way a deployment replays it unless
 * `migrate` is false. `command` starts the server with settings of the suite's own. */
export const startPostgres = async (options: { readonly migrate?: boolean; readonly command?: string[] } = {}): Promise<TestPostgres> => {
    const container = await startContainer(() =>
        new GenericContainer(POSTGRES_IMAGE)
            .withEnvironment({ POSTGRES_USER: `app`, POSTGRES_PASSWORD: `app`, POSTGRES_DB: `app`, POSTGRES_INITDB_ARGS: `--no-sync` })
            .withCommand(options.command ?? [`postgres`])
            .withExposedPorts(5432)
            // Twice: the entrypoint's temporary init server says it first, the real one second.
            .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
            .start(),
    );
    const url = `postgresql://app:app@${container.getHost()}:${container.getMappedPort(5432)}/app`;
    if (options.migrate !== false) {
        await exec(`pnpm`, [`--filter`, `@intentic/prisma`, `migrate:deploy`], { cwd: repoRoot(import.meta.url), env: { ...process.env, DATABASE_URL: url } });
    }
    return {
        url,
        stop: async () => {
            await container.stop();
        },
    };
};
