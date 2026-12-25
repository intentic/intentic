import { parseEnv } from "node:util";
import { LOCAL_PORT } from "@intentic/constants";
import { composeEnvFile, sandboxCompose } from "./compose.js";
import { COMPOSE_CREDENTIALS_ENV, COMPOSE_CREDENTIALS_FILE, sandboxRunArgv } from "./index.js";
import { asJson, COMPOSE_CASES, golden, RECIPE, RUN_CASES } from "./run-cases.testing.js";

// The run contract has two dialects rendered from one spec: the `docker run` argv, held byte-for-byte to what it emitted
// before the spec existed, and the Compose file. `INTENTIC_WRITE_GOLDEN=1` rewrites the goldens.

test("the argv is the one the emitter wrote before it was rendered from a spec, for every case", () => {
    const { onDisk, expected } = golden("run-argv.json", asJson(Object.fromEntries(Object.entries(RUN_CASES).map(([name, run]) => [name, sandboxRunArgv(run)]))));
    expect(onDisk).toBe(expected);
});

test.each(Object.entries(COMPOSE_CASES))("golden/compose-%s.yaml is the Compose rendering of the case", (name, { run, inputs }) => {
    const { onDisk, expected } = golden(`compose-${name}.yaml`, sandboxCompose(run, inputs).compose);
    expect(onDisk).toBe(expected);
});

const { full, fresh } = COMPOSE_CASES;

test("a credential is a variable of the .env, never a value in the file, and comes back whole for the .env", () => {
    const { compose, env } = sandboxCompose(full.run, full.inputs);
    const credentials = Object.fromEntries(full.run.env.filter(([name]) => name.endsWith("_TOKEN")));
    for (const [name, value] of Object.entries(credentials)) {
        expect(compose).toContain(`${name}: \${${name}:?`);
        expect(compose).not.toContain(value.split("\n")[0] ?? value);
    }
    // The loopback port derives from the id, as the run line's does, and rides in the .env.
    const port = sandboxRunArgv(RUN_CASES.full).find((arg) => arg.startsWith("127.0.0.1:"))?.split(":")[1];
    expect(parseEnv(composeEnvFile(env))).toEqual({ ...credentials, LOCAL_PORT: port });
});

test("storage that exists is external, so `compose down` never deletes a workspace", () => {
    expect(sandboxCompose(full.run, full.inputs).compose).toContain("        name: intentic-workspace-abc-123\n        external: true");
});

test("a GPU this host failed its probe for is dropped and stamped so, as the run line does", () => {
    expect(sandboxCompose(RUN_CASES.noPublish).compose).toContain("gpus: all");
    const dropped = sandboxCompose(RUN_CASES.full).compose;
    expect(dropped).not.toContain("gpus: all");
    expect(dropped).toContain(`SANDBOX_GPU: "unsupported"`);
});

test("a recipe without steps is not built, and its directives still ride", () => {
    const { compose } = sandboxCompose(fresh.run, { recipe: { hash: RECIPE.hash, content: "FROM x\n# intentic:runtime --privileged\n" } });
    expect(compose).toContain("pull_policy: always");
    expect(compose).toContain("privileged: true");
    expect(compose).not.toContain("build:");
});

// The setup page's layout (COMPOSE_CREDENTIALS_FILE): the claim's file feeds the container, `.env` stays the owner's.
test("a file with a credentials file reads it with env_file, names no claimed key, and stamps the container with it", () => {
    const { compose, env } = sandboxCompose({ ...fresh.run, sandboxId: "0f00ba4dd12b" }, { ...fresh.inputs, credentialsFile: COMPOSE_CREDENTIALS_FILE });
    expect(compose).toContain(`env_file: ["intentic.env"]`);
    expect(compose).toContain(`${COMPOSE_CREDENTIALS_ENV}: "intentic.env"`);
    expect(compose).not.toContain("CONNECT_TOKEN");
    expect(compose).not.toContain("OWNER_EMAIL");
    expect(compose).toContain(`- "127.0.0.1:31226:${LOCAL_PORT}"`);
    expect(compose).toContain(`LOCAL_PORT: "${LOCAL_PORT}"`);
    expect(env).toEqual({});
});

// `ic sandbox compose` writes a `.env` folder from a container that may carry the stamp of another layout.
test("a file written without a credentials file drops the stamp the container it is written from carried", () => {
    const run = { ...fresh.run, env: [[COMPOSE_CREDENTIALS_ENV, "intentic.env"]] as const };
    expect(sandboxCompose(run, fresh.inputs).compose).not.toContain(COMPOSE_CREDENTIALS_ENV);
});
