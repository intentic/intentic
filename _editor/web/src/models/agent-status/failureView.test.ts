import { setLocale } from "@intentic/ui/i18n";
import { AgentErrorCodeSchema } from "@intentic/sandbox-contract/events/agent-events";
import { failureView, legacyFailure } from "./failureView";

// Each message here is one a sandbox in use actually wrote into a transcript, as it wrote it.
const FLAGGED = [
    `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). Claude Code can't respond to your last message with Opus 5.5.`,
    `Try rephrasing the request in a new session or change your model.`,
    `Request ID: req_011CfmGgktqWtwzpffP3NhAk`,
].join(`\n\n`);
const FLAGGED_LINE = `The model's safeguards flagged this turn.`;
const UNCLASSIFIED = `The agent stopped on an error this app does not recognize.`;

// Whatever a runtime coded, the reader's line is never someone else's words, and a coded row from before authorship was
// kept reads as the provider's (2026-10-06, 10-19, 10-20: raw provider text fixed on one path and back on the next).
it(`leads words of unknown authorship with this build's line for their code, and keeps them whole as the details`, () => {
    const said = `API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`;
    for (const error of AgentErrorCodeSchema.options.filter((code) => code !== `codex-advisory`)) {
        const view = failureView({ message: said, error });
        expect({ error, view }).toEqual({ error, view: { line: expect.not.stringMatching(/API Error|Overloaded|^chat\.|^$/u), ends: true, ...(`said` in view ? { said } : {}) } });
        expect(view.line).not.toBe(UNCLASSIFIED);
    }
});

it.each<[string, Parameters<typeof failureView>[0], string, boolean]>([
    [`the sandbox's own sentence`, { message: `This command is not one the agent knows. Reword it.`, error: `unknown-command`, own: true }, `This command is not one the agent knows. Reword it.`, false],
    [
        `the first claim of a sandbox paragraph too long for a row`,
        { message: `The Claude Code account this conversation runs on cannot serve it: Your organization has disabled Claude subscription access for Claude Code. No other connected account can serve right now.`, error: `claude-not-entitled`, own: true },
        `The Claude Code account this conversation runs on cannot serve it: Your organization has disabled Claude subscription access for Claude Code.`,
        true,
    ],
    // One code covers causes only the sandbox's words tell apart: its kind's line said the model was unavailable (2026-12-19).
    [
        `the sandbox's claim over its code's line, without the aside`,
        { message: `The API key this chat runs on has no credit left (Credit balance is too low · Add funds: clau.de/add-funds). Top it up with its vendor, or pick another model for this chat.`, error: `model-unavailable`, own: true },
        `The API key this chat runs on has no credit left.`,
        true,
    ],
    [`a code from a newer sandbox as unclassified`, { message: `Something new.`, error: `some-new-code` }, UNCLASSIFIED, true],
    [`words that say nothing as unclassified`, { message: `401.` }, UNCLASSIFIED, true],
    [`a body with no sentence as unclassified`, { message: `API Error: 500 {"type":"error"}` }, UNCLASSIFIED, true],
    [`an uncoded short sentence whole`, { message: `Invalid API key. Connect your Cursor account again in Sandbox ▸ Agent.` }, `Invalid API key. Connect your Cursor account again in Sandbox ▸ Agent.`, false],
    [
        `an uncoded provider's first claim, past the wrappers`,
        { message: `Failed to authenticate. API Error: 403 You've reached your 5-hour usage limit. Your quota will reset when the current window ends: https://www.kimi.com/membership` },
        `You've reached your 5-hour usage limit.`,
        true,
    ],
    [`the claim ahead of a dump`, { message: `Claude Code process exited with code 1. stderr: TypeError: x\n    at Ab1 (file:///opt/claude/cli.js:429:17)` }, `Claude Code process exited with code 1.`, true],
    [`an uncoded safeguard flag as one`, { message: FLAGGED }, FLAGGED_LINE, true],
])(`says %s`, (_name, failure, line, folded) => {
    expect(failureView(failure)).toEqual({ line, ends: true, ...(folded ? { said: failure.message } : {}) });
});

// "The agent finished with a warning." stood over a turn still working (2026-10-21).
it(`says a warning the runtime went on past in its own words, and does not end the turn on it`, () => {
    const said = `Codex moved this turn from gpt-5.5 to gpt-5.4 because it read as high-risk security work.`;
    expect(failureView({ message: said, error: `codex-advisory` })).toEqual({ line: said, ends: false });
});

it(`says the line in the reader's language`, async () => {
    await setLocale(`pl`);
    try {
        expect(failureView({ message: FLAGGED, error: `safeguard-flagged` }).line).toBe(`Zabezpieczenia modelu oznaczyły tę turę.`);
    } finally {
        await setLocale(`en`);
    }
});

it(`reads a row from before failures were coded as one only by a shape no sandbox sentence takes`, () => {
    expect(legacyFailure(FLAGGED)?.line).toBe(FLAGGED_LINE);
    expect(legacyFailure(`Claude Code process exited with code 143. stderr: Ignoring 13 entries`)?.line).toBe(`Claude Code process exited with code 143.`);
    expect(legacyFailure(`Background job started: \`pnpm test\` — it outlives this turn, and its exit wakes this conversation.`)).toBeUndefined();
});
