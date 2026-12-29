import { WORKSPACE_ROOT } from "@intentic/constants";
import { REPLAY_ENV, REPLAY_SECRET_ENV } from "@intentic/sandbox-run";
import { inspectSchema } from "@puristic/env/index.js";
import { configSchema, CONTAINER_SECRET_ENV } from "../env.config.js";
import { containerKeyEnv, sealConfigSecrets, sealedSecretValues, startedEnv } from "./sealed-env.js";

const keys = { claudeCodeOauthToken: "oauth-value", anthropicApiKey: "", openaiApiKey: "openai-value" };

// What the schema does not mark secret stays in the environment every agent's process inherits.
test("the runner's replay list and the daemon's schema agree on which names are secret", () => {
    const leaves = new Map(inspectSchema(configSchema).map((leaf) => [leaf.envName, leaf.secret]));
    expect(REPLAY_ENV.filter((name) => leaves.has(name) && leaves.get(name) !== REPLAY_SECRET_ENV.has(name))).toEqual([]);
});

test("sealing removes every secret name and keeps the rest, hands each runtime its own key alone, and still says what was given, never its value", () => {
    const env: NodeJS.ProcessEnv = { SANDBOX_GRANT: "ig1.payload.sig", CONNECT_TOKEN: "  ", RUNNER_PAIR_TOKEN: "r", OPENAI_API_KEY: "o", PATH: "/usr/bin", WORKSPACE_ROOT };
    sealConfigSecrets({ secretEnv: CONTAINER_SECRET_ENV, keys }, env);
    expect(env).toEqual({ PATH: "/usr/bin", WORKSPACE_ROOT });
    expect(containerKeyEnv("claude")).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "oauth-value" });
    expect(containerKeyEnv("codex")).toEqual({ OPENAI_API_KEY: "openai-value" });

    const started = startedEnv(env);
    expect(started["PATH"]).toBe("/usr/bin");
    expect(started["SANDBOX_GRANT"]).toMatch(/^(?!ig1\.payload\.sig$).+/u);
    // Blank was never given: it stays absent rather than reading as sealed, and is nothing to mask.
    expect(started["CONNECT_TOKEN"]).toBeUndefined();
    expect(sealedSecretValues().toSorted()).toEqual(["ig1.payload.sig", "o", "r"]);
});
