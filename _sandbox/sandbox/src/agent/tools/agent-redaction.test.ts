import type { HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { resetSealedEnvForTests, sealConfigSecrets } from "../../seams/sealed-env.js";
import { type NamedSecret, secretReference } from "../../secrets/secret-registry.js";
import { WITHHELD, maskDeep, maskTargets, redactionHooks, unmaskableSecrets } from "./agent-redaction.js";

// Masking must not depend on which tool fetched the value (it used to be Bash-only); a value masks to
// `{{secret:name}}`, which the write path resolves back, so a read-then-rewrite round-trips.

const TOKEN = "mcp_tok_9f2b1c7e4a0d";
const KEY = "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0\nAQEFAASCBKcwggSjAgEAAoIB\n-----END KEY-----";
const DOTENV = "PORT=3000\nSTRIPE_SECRET=sk_live_51H8xQzRvKpLmNbTy\n";

const named = (name: string, value: string): NamedSecret => ({ name, value, source: "capability" });
const TOKENS = [named("linear/token", TOKEN)];

// Drives the hook as the harness does, with the call's input beside its result, since the input decides whether the
// shape pass runs. No matcher: a tool nobody has written yet is covered too.
const fire = async (secrets: () => Promise<readonly NamedSecret[]>, response: unknown, toolInput: unknown = {}): Promise<HookJSONOutput> => {
    const [matcher] = redactionHooks(secrets).PostToolUse ?? [];
    expect(matcher).toEqual({ hooks: [expect.any(Function)] });
    // SAFETY: the fields this hook reads; SDK-only session metadata is unused.
    const input = { hook_event_name: "PostToolUse", tool_name: "Any", tool_input: toolInput, tool_response: response, tool_use_id: "t1" } as HookInput;
    return matcher?.hooks[0]?.(input, "t1", { signal: new AbortController().signal }) ?? {};
};

test.each<[string, readonly NamedSecret[], unknown, unknown]>([
    ["in a plain string", TOKENS, `TOKEN=${TOKEN}`, "TOKEN={{secret:linear/token}}"],
    // A field's name is not a secret, and what is no string keeps its type.
    [
        "at any depth of a result, its field names and other values left as they are",
        TOKENS,
        { content: [{ type: "text", text: `as ${TOKEN}` }], [TOKEN]: "value", n: 26170149, ok: true, nothing: null },
        { content: [{ type: "text", text: "as {{secret:linear/token}}" }], [TOKEN]: "value", n: 26170149, ok: true, nothing: null },
    ],
    ["escaped in a serialized payload", [named("r/pw", 'pa"ss\\word-1234567890')], String.raw`{"p":"pa\"ss\\word-1234567890"}`, '{"p":"{{secret:r/pw}}"}'],
    ["percent-encoded in a URL", [named("r/pw", "Xk4!mQ2pRt7@wZ9aBc1_")], `?p=${encodeURIComponent("Xk4!mQ2pRt7@wZ9aBc1_")}`, "?p={{secret:r/pw}}"],
    ["over several lines, whole", [named("host/key", KEY)], `conf:\n${KEY}\nend`, "conf:\n{{secret:host/key}}\nend"],
    ["over several lines, escaped onto one", [named("host/key", KEY)], JSON.stringify({ key: KEY }), '{"key":"{{secret:host/key}}"}'],
    // Stamped per line, the reference would resolve to a copy of the key for each.
    ["over several lines, one at a time, to the anonymous mask", [named("host/key", KEY)], "MIIEvQIBADANBgkqhkiG9w0 then AQEFAASCBKcwggSjAgEAAoIB", "*** then ***"],
    // What `set -a; . file; set +a` then `echo "$API_KEY"` prints: the value alone, which no line of the block equals.
    [
        "in a whole .env kept as one secret, without its key or quotes",
        [named("DEV_ENV", "# dev\nAPI_KEY='sk-live-abcdef123456'\nDB_URL=\"postgres://user:pa55w0rd-long@db/app\"\n")],
        "key=sk-live-abcdef123456 url=postgres://user:pa55w0rd-long@db/app",
        "key=*** url=***",
    ],
    // Masked shortest first, a reference would sit glued to the rest of the longer credential.
    ["whole when another value begins it", [named("a", "abcdefghijkl"), named("b", "abcdefghijkl_mnopqrstuv")], "s=abcdefghijkl_mnopqrstuv", "s={{secret:b}}"],
    ["stored with padding around it", [named("a", "  padded_credential  ")], "s=padded_credential", "s={{secret:a}}"],
    // Too short to be distinctive, a value is masked only where its context names a secret.
    [
        "short, only where its context names a secret",
        [named("identity/password", "Short1#"), named("ROOT_PASSWORD", "hunter2"), named("port", "8080")],
        "password: Short1# then ROOT_PASSWORD=hunter2, and hunter2 on port 8080",
        "password: {{secret:identity/password}} then ROOT_PASSWORD={{secret:ROOT_PASSWORD}}, and hunter2 on port 8080",
    ],
])("a stored credential is masked %s", async (_where, secrets, result, shown) => {
    expect(await fire(async () => secrets, result)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: shown } });
});

// An unregistered credential (a project's own dotenv) used to reach the model in full. It is blanked by its shape, but
// only when the call named a credential file: matching on text alone once rewrote `oauthToken === undefined` mid-comparison.
test.each<[string, unknown, unknown, string]>([
    ["a file read", { file_path: "/work/app/.env" }, { file: { content: DOTENV } }, "PORT=3000\nSTRIPE_SECRET=***\n"],
    ["the shell", { command: "cat .env" }, { file: { content: DOTENV } }, "PORT=3000\nSTRIPE_SECRET=***\n"],
    ["a file holding a stored one too, which keeps its reference", { file_path: "/work/.env" }, { file: { content: `NPM_TOKEN=${TOKEN}\n${DOTENV}` } }, "NPM_TOKEN={{secret:linear/token}}\nPORT=3000\nSTRIPE_SECRET=***\n"],
])("a credential nobody stored is masked when the call named a credential file: %s", async (_through, input, result, content) => {
    expect(await fire(async () => TOKENS, result, input)).toMatchObject({ hookSpecificOutput: { updatedToolOutput: { file: { content } } } });
});

test.each<[string, unknown, unknown]>([
    ["source that mentions a token", { file_path: "/work/src/auth.ts" }, 'if (oauthToken === undefined) throw new Error("no token");\n'],
    ["a token count", { file_path: "/work/src/usage.json" }, '{"cacheReadTokens":26170149,"outputTokens":94746}'],
    ["a search whose pattern looks like a credential path", { pattern: String.raw`process\.env\.`, path: "/work" }, "const token = process.env.GITHUB_TOKEN ?? throwMissing();"],
])("a result holding nothing to mask is not replaced: %s", async (_what, input, content) => {
    expect(await fire(async () => TOKENS, { content }, input)).toEqual({});
});

test("a result that cannot be checked against the secrets is withheld, with the failure's text kept back too", async () => {
    // A parse failure's message can quote the secrets file it choked on.
    const failing = async (): Promise<readonly NamedSecret[]> => {
        throw new SyntaxError(`Unexpected token in JSON at position 9: {"TOKEN":"${TOKEN}`);
    };
    expect(await fire(failing, { content: `token ${TOKEN}` })).toEqual({
        hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: `${WITHHELD} (SyntaxError)` },
    });
});

// Every tool result reads the stores afresh; building the list and its search again for each was most of its cost.
test("the same secrets are answered with the same list, and one added, rotated or renamed is masked from the next result on", () => {
    const secrets = [named("first", "first-value-1234")];
    const shown = () => maskDeep("first-value-1234 second-value-5678 rotated-value-99", maskTargets(secrets));
    const before = maskTargets(secrets);
    expect(maskTargets([...secrets])).toBe(before);
    expect(shown()).toBe("{{secret:first}} second-value-5678 rotated-value-99");
    secrets.push(named("second", "second-value-5678"));
    expect(shown()).toBe("{{secret:first}} {{secret:second}} rotated-value-99");
    secrets[0] = named("first", "rotated-value-99");
    expect(shown()).toBe("first-value-1234 {{secret:second}} {{secret:first}}");
    secrets[0] = named("renamed", "rotated-value-99");
    expect(shown()).toBe("first-value-1234 {{secret:second}} {{secret:renamed}}");
});

// A key the container was started with is nobody's stored secret: masked for good, under no name a command could spend.
test("a key the container was started with is masked in any tool's result, and one also stored keeps its reference", async () => {
    const stored = "kept-in-both-places-1234";
    const result = { stdout: "GRANT=grant/of+this-sandbox and grant%2Fof%2Bthis-sandbox, KEY=kept-in-both-places-1234, short=abc" };
    const masked = (secrets: readonly NamedSecret[]) => maskDeep(result, maskTargets(secrets));
    const secrets = [named("own", stored)];
    const before = masked(secrets);
    expect(before).toEqual({ stdout: result.stdout.replace(stored, secretReference("own")) });
    sealConfigSecrets(
        { secretEnv: ["SANDBOX_GRANT", "OPENAI_API_KEY", "HOST_PAIR_TOKEN"], keys: { claudeCodeOauthToken: "", anthropicApiKey: "", openaiApiKey: "" } },
        { SANDBOX_GRANT: "grant/of+this-sandbox", OPENAI_API_KEY: stored, HOST_PAIR_TOKEN: "abc" },
    );
    try {
        const shown = { stdout: `GRANT=*** and ***, KEY=${secretReference("own")}, short=abc` };
        expect(masked(secrets)).toEqual(shown);
        expect(await fire(async () => secrets, result)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: shown } });
    } finally {
        resetSealedEnvForTests();
    }
    expect(masked(secrets)).toEqual(before);
});

test("only the names of values too short to mask everywhere are reported", () => {
    expect(unmaskableSecrets([named("identity/password", "Short1#"), ...TOKENS, named("db/pin", "  1234  ")])).toEqual(["db/pin", "identity/password"]);
});
