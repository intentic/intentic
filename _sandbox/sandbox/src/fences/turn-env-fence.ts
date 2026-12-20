// Preload: a suite starts without what a turn hands every process it starts, so a test run from an agent's shell reads
// the daemon's settings as CI's do. Spelled here rather than imported, so the preload loads no module ahead of a suite's
// mocks. Each was measured failing suites when inherited (2026-12-20):
// - INTENTIC_AT_REST_KEY_FILE (and the previous key): a sandbox that encrypts its files at rest hands its key file on,
//   and every suite reading back a file it wrote read `INTENTIC-ENC-v1:` where it expected JSON (13 tests in vaults,
//   credential stores and the keyring). A suite of the at-rest store itself sets its own key per case.
// - ANTHROPIC_BASE_URL and _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: a turn's own route to its gateway, which the daemon
//   reads as the container's configured upstream (privacy/harness-route.ts), so 6 tests of where a turn's requests go
//   saw this turn's gateway instead of Anthropic's API.
// - CLAUDECODE and every CLAUDE_CODE_*: the turn's own CLI switches, which the runner passes on with the rest of the
//   env, so a test that a turn does NOT get one (the refusal fallback, the retry watchdog) read the outer turn's.
const TURN_KEYS = new Set(["INTENTIC_AT_REST_KEY_FILE", "INTENTIC_AT_REST_PREVIOUS_KEY_FILE", "ANTHROPIC_BASE_URL", "CLAUDECODE"]);

for (const key of Object.keys(process.env)) {
    if (TURN_KEYS.has(key) || key.startsWith("CLAUDE_CODE_") || key.startsWith("_CLAUDE_CODE_")) {
        delete process.env[key];
    }
}
