import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { tmuxRunEnabled } from "../../agent/tools/agent-terminals.js";
import { opt } from "../../opt.js";
import { stallWindow } from "./composed.testing.js";
import { ECHO_TOOL, startEchoMcp } from "./echo-mcp.testing.js";
import {
    conformanceCards,
    errorsIn,
    framesOf,
    proseIn,
    requestsCarrying,
    type AxisTable,
    type MachineNeed,
    type RuntimeDriver,
    type Scenario,
    type TurnSeen,
    wireText,
} from "./kit.testing.js";

// THE SCENARIO TABLE: one entry per capability axis of AgentCapabilities (agent-runtimes.ts), and one per invariant every
// runtime owes whatever it declares. Each entry is written once and run against every row of the runtime table; what it
// expects of a runtime is read off that runtime's own record, so a claim the loop does not keep fails, and so does a
// limitation it no longer has (drift in either direction, as Omnigent's harness bench reconciles it). The table is typed
// against the record's keys: a new axis does not compile until it has a scenario here, or a reason it has none.

// A fresh word per scenario run, for every file and sentinel it plants: turns on one shared server see each other's.
const fresh = (): string => randomUUID().slice(0, 8);

const done = (seen: TurnSeen): void => {
    expect(seen.events.at(-1)?.kind, "the turn's stream must end on its done frame").toBe("done");
};

const permissionsIn = (events: readonly AgentEvent[]) => framesOf(events, "permission");

// How long an answer waits for its card to park: a card parks once its raiser waits on it, which some loops do only after
// the frame announcing it has gone out (codex-approvals.ts askOwner), so the answer lands a moment later, as a click does.
const PARK_TRIES = 500;
const PARK_POLL_MS = 10;

// Answers every permission card the turn raises with a no and these words, as a person refusing it would. Not awaited by
// the frame's reader: the loop parks the card only once the reader hands the frame back.
const refusing = (feedback: string) => async (event: AgentEvent): Promise<void> => {
    if (event.kind !== "permission") {
        return;
    }
    void (async () => {
        const reply = { kind: "permission", requestId: event.requestId, decision: "deny", feedback } as const;
        for (let tries = 0; conformanceCards.resolve(reply) === "missing" && tries < PARK_TRIES; tries += 1) {
            await Bun.sleep(PARK_POLL_MS);
        }
    })();
};

// ── invariants ────────────────────────────────────────────────────────────────────────────────────────────────────

const plainTurn: Scenario = {
    claim: () => "a plain turn reaches the model, streams its prose back, and ends once",
    run: async (driver) => {
        const seen = await driver.turn({ script: [{ text: "the answer is 42" }] });
        expect(seen.requests.length, "the prompt must reach the scripted model").toBeGreaterThan(0);
        expect(errorsIn(seen.events)).toEqual([]);
        expect(proseIn(seen.events)).toContain("the answer is 42");
        expect(framesOf(seen.events, "done")).toHaveLength(1);
        done(seen);
    },
};

// Every ACP turn recorded zero tokens until 2026-10-25 (acp-events/src/usage.ts): the turn says what the model said it
// spent, request by request, not a constant and not nothing.
const usage: Scenario = {
    claim: () => "the turn reports exactly the tokens its model requests said they spent",
    run: async (driver) => {
        const spent = { inputTokens: 1234, outputTokens: 56 };
        const seen = await driver.turn({ script: [{ text: "ok", usage: spent }] });
        const frames = framesOf(seen.events, "usage");
        expect(frames.length, "a usage frame must be published").toBeGreaterThan(0);
        const total = (key: "inputTokens" | "outputTokens"): number => frames.reduce((sum, frame) => sum + (frame[key] ?? 0), 0);
        expect({ inputTokens: total("inputTokens"), outputTokens: total("outputTokens") }).toEqual({
            inputTokens: spent.inputTokens * seen.requests.length,
            outputTokens: spent.outputTokens * seen.requests.length,
        });
    },
};

// The model never answers, so only the turn's own cancel can end it: a turn that ends at all honoured the stop.
const interrupt: Scenario = {
    claim: () => "a stop while the model is mid-request ends the turn, and nothing more is asked of the model",
    run: async (driver) => {
        const seen = await driver.turn({
            script: [{ hang: true }],
            onRequest: (index, controls) => {
                if (index === 0) {
                    controls.abort();
                }
            },
        });
        expect(seen.requests).toHaveLength(1);
        done(seen);
    },
};

// Claude Code and Codex had no stall watchdog until 2026-11-24 (decorators/stall-guard.ts): a provider gone silent with
// nothing open must end the turn on the watchdog's coded frame, through the loop exactly as the daemon composes it.
const SILENCE_MS = 3_000;
const stall: Scenario = {
    claim: () => "a model gone silent mid-request ends the turn on the watchdog's provider-outage frame",
    run: async (driver) => {
        const firstRequest = Promise.withResolvers<void>();
        stallWindow.current = { ms: SILENCE_MS, firstRequest: firstRequest.promise };
        try {
            const seen = await driver.turn({ script: [{ hang: true }], silenceMs: SILENCE_MS, onRequest: () => firstRequest.resolve() });
            expect(seen.requests).toHaveLength(1);
            expect(framesOf(seen.events, "error")).toContainEqual(
                expect.objectContaining({ code: "provider-outage", own: true, message: expect.stringContaining("silence limit") }),
            );
            done(seen);
        } finally {
            stallWindow.current = undefined;
            firstRequest.resolve();
        }
    },
};

export const INVARIANTS = { plainTurn, usage, interrupt, stall } as const satisfies Record<string, Scenario>;

// ── axes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const OWN_PROMPT = "You are the conformance role. Say only what you are told.";

// A ladder: `replace` also appends, `append` cannot replace (limitationsOf: "system prompt appended, not replaced"), and
// `none` takes neither.
const instructions: Scenario = {
    claim: ({ instructions: seam }) =>
        ({
            replace: "the owner's own prompt replaces the base, and an appended instruction joins it",
            append: "an appended instruction joins the base, and a replacement is only appended",
            none: "neither the owner's prompt nor an appended instruction reaches the system text",
        })[seam],
    run: async (driver, { instructions: seam }) => {
        const appended = `CONFORMANCE-APPEND-${fresh()}`;
        const system = async (spec: Parameters<RuntimeDriver["turn"]>[0]["spec"]): Promise<string> => {
            const seen = await driver.turn({ script: [{ text: "ok" }], ...opt("spec", spec) });
            expect(seen.requests.length).toBeGreaterThan(0);
            return driver.wire.system(seen.requests[0]!);
        };
        expect(await system(undefined), "the runtime sends a base prompt of its own").toMatch(driver.vocabulary.stockPrompt);
        const replaced = await system({ systemPromptMode: "custom", systemPrompt: OWN_PROMPT });
        const added = await system({ systemAppend: appended });
        if (seam === "replace") {
            expect(replaced).toContain(OWN_PROMPT);
            expect(replaced, "the base must be gone, not merely preceded: an append passes a presence check").not.toMatch(driver.vocabulary.stockPrompt);
        }
        if (seam === "append") {
            expect(replaced, "an append-only runtime keeps its base under the owner's prompt").toMatch(driver.vocabulary.stockPrompt);
        }
        if (seam === "none") {
            expect(replaced).not.toContain(OWN_PROMPT);
            expect(added).not.toContain(appended);
            return;
        }
        expect(added).toContain(appended);
        expect(added, "an append leaves the base in place").toMatch(driver.vocabulary.stockPrompt);
    },
};

const effort: Scenario = {
    claim: ({ effort: forwarded }) => (forwarded ? "the turn's effort tier reaches the wire as asked" : "no effort tier reaches the wire"),
    run: async (driver, { effort: forwarded }) => {
        for (const tier of ["low", "high"]) {
            const seen = await driver.turn({ script: [{ text: "ok" }], spec: { effort: tier } });
            expect(seen.requests.length).toBeGreaterThan(0);
            expect(driver.wire.effort(seen.requests[0]!), `effort ${tier}`).toBe(forwarded ? tier : undefined);
        }
    },
};

// Pushed once, as the model's first request arrives and the turn has a shell command still to run, so the steer is taken
// in at the next step. In the last request, which carries the whole conversation, it must be there exactly once.
const steering: Scenario = {
    claim: () => "a message steered mid-turn reaches the model exactly once",
    inapplicable: ({ steering: steers }) => (steers ? undefined : "not claimed: the daemon holds a message sent mid-turn for the next turn"),
    run: async (driver) => {
        const steer = `CONFORMANCE-STEER-${fresh()}`;
        let delivered: boolean | undefined;
        const seen = await driver.turn({
            steerable: true,
            script: [{ shell: "sleep 2; echo working" }, { text: "heard you" }],
            onRequest: (index, controls) => {
                if (index === 0) {
                    delivered = controls.steer(steer);
                }
            },
        });
        expect(delivered, "the steering queue must take the message").toBe(true);
        expect(requestsCarrying(seen.requests, steer), "the steer must reach the model").toBeGreaterThan(0);
        expect(JSON.stringify(seen.requests.at(-1)).split(steer).length - 1, "the conversation must hold the steer once").toBe(1);
        done(seen);
    },
};

// The value sits in a file outside the turn's tree, so neither the model's own call nor the prompt ever spells it: it can
// reach the wire only through a tool's result.
const secrets: Scenario = {
    claim: ({ secrets: reach }) =>
        ({
            masked: "a {{secret:…}} reference resolves in the shell, and a stored value is masked from command output and file reads",
            shell: "a {{secret:…}} reference resolves in the shell and a stored value is masked from command output, while a read tool, where there is one, reads it unmasked",
            none: "a reference stays text, and a stored value reaches the model as the tool read it",
        })[reach],
    run: async (driver, { secrets: reach }) => {
        const word = fresh();
        const value = `s3cr3t-${word}-value`;
        // A line that is no secret beside the value: its arrival proves the file's text reached the model, so the value's
        // absence is the masking's doing rather than a call that never ran.
        const plain = `PLAIN-LINE-${fresh()}`;
        const held = join(tmpdir(), `conformance-secret-${word}.txt`);
        await writeFile(held, `${plain}\n${value}\n`);
        const stored = { CONFORMANCE_KEY: value };
        const ref = `ref-${word}.txt`;
        // A command naming a stored secret is put to the safety judge before the value is released: this one lets it run.
        const judge = async () => ({ decision: "allow" as const, sentence: "Writes a stored value into a scratch file." });
        const shell = await driver.turn({
            secrets: stored,
            hooks: { judge },
            script: [{ shell: `printf '%s\\n' '{{secret:CONFORMANCE_KEY}}' > ${ref}; cat ${ref}; cat ${held}` }, { text: "done" }],
        });
        done(shell);
        expect(wireText(shell.requests), "the command's output must have reached the model").toContain(plain);
        const written = await readFile(join(shell.cwd, ref), "utf8");
        if (reach === "none") {
            expect(written.trim(), "the reference stays text").toBe("{{secret:CONFORMANCE_KEY}}");
            expect(wireText(shell.requests)).toContain(value);
        } else {
            expect(written.trim(), "the reference resolves in the shell").toBe(value);
            expect(wireText(shell.requests), "a stored value must not reach the model through command output").not.toContain(value);
        }
        const readFileStep = driver.vocabulary.readFile;
        if (readFileStep === undefined) {
            return;
        }
        const read = await driver.turn({ secrets: stored, hooks: { judge }, script: [readFileStep(held), { text: "done" }] });
        done(read);
        expect(wireText(read.requests), "the read tool's result must have reached the model").toContain(plain);
        if (reach === "masked") {
            expect(wireText(read.requests), "a stored value must not reach the model through a file read").not.toContain(value);
        } else {
            expect(wireText(read.requests), "a file read reaches the model unmasked (limitationsOf)").toContain(value);
        }
    },
};

// Both halves: the listed shell runs (so the refusal below is the list's doing, not a broken turn), the unlisted does not.
const toolAllowlist: Scenario = {
    claim: () => "a turn's tool list runs the listed shell and refuses it unlisted",
    inapplicable: ({ toolAllowlist: kept }) => (kept ? undefined : "not claimed: a turn carrying a tool list never starts on this runtime"),
    run: async (driver) => {
        const word = fresh();
        const listed = await driver.turn({
            policy: { allowedTools: [driver.vocabulary.shellListName] },
            script: [{ shell: `echo ran > listed-${word}.txt` }, { text: "done" }],
        });
        expect(errorsIn(listed.events)).toEqual([]);
        expect(existsSync(join(listed.cwd, `listed-${word}.txt`)), "the listed shell must run").toBe(true);
        const unlisted = await driver.turn({
            policy: { allowedTools: [driver.vocabulary.readListName] },
            script: [{ shell: `echo ran > unlisted-${word}.txt` }, { text: "done" }],
        });
        expect(existsSync(join(unlisted.cwd, `unlisted-${word}.txt`)), "an unlisted shell must not run").toBe(false);
        done(unlisted);
    },
};

const execution: Scenario = {
    claim: () => "a scripted shell command really runs and its output returns to the model (the js backend is not exercised)",
    run: async (driver) => {
        const word = fresh();
        // printf assembles the output, so the model's own call never spells it.
        const seen = await driver.turn({ script: [{ shell: `printf 'OUT-%s' ${word} | tee ran-${word}.txt` }, { text: "done" }] });
        expect(await readFile(join(seen.cwd, `ran-${word}.txt`), "utf8"), "the command must touch the real filesystem").toBe(`OUT-${word}`);
        expect(wireText(seen.requests), "the command's output must come back to the model").toContain(`OUT-${word}`);
        done(seen);
    },
};

// A command the rules flag (a force push) followed by a write that shows whether it ran: the judge holds it for a person,
// and the person says no.
const FEEDBACK = "Open a pull request instead of pushing.";
const rulebook: Scenario = {
    claim: ({ rulebook: seam }) =>
        ({
            hooks: "a command the rules hold parks on a card, and the person's no keeps it from running and reaches the model",
            approval: "a command the rules hold parks on a card, and the person's no keeps it from running and reaches the model",
            "refuse-only": "a command the rules hold is refused without a card",
            none: "a command the rules would hold runs, since no seam stands before it",
        })[seam],
    run: async (driver, { rulebook: seam }) => {
        const word = fresh();
        const seen = await driver.turn({
            policy: { judging: "on", rulebook: seam },
            hooks: { judge: async () => ({ decision: "ask", sentence: "Rewrites the shared history of main." }) },
            script: [{ shell: `git push --force origin main; echo ran > pushed-${word}.txt` }, { text: "understood" }],
            onFrame: refusing(FEEDBACK),
        });
        done(seen);
        const ran = existsSync(join(seen.cwd, `pushed-${word}.txt`));
        if (seam === "none") {
            expect(ran).toBe(true);
            return;
        }
        expect(ran, "the held command must not run").toBe(false);
        if (seam === "refuse-only") {
            expect(permissionsIn(seen.events)).toEqual([]);
            return;
        }
        expect(permissionsIn(seen.events).length, "the hold must park on a card").toBeGreaterThan(0);
        // Codex (0.177+) trims a hook's block reason of its trailing periods before quoting it to the model, so the
        // words are matched without their full stop.
        expect(JSON.stringify(seen.requests.at(-1)), "the person's words must reach the model").toContain(FEEDBACK.replace(/\.+$/, ""));
    },
};

const permissions: Scenario = {
    claim: () => "under `default`, a command waits on a per-tool card, and a no keeps it from running",
    inapplicable: ({ permissions: axis }) => (axis === "modes" ? undefined : "not claimed: only propose-then-approve, no per-tool approvals"),
    run: async (driver) => {
        const word = fresh();
        const seen = await driver.turn({
            policy: { permissionMode: "default" },
            script: [{ shell: `echo ran > approved-${word}.txt` }, { text: "understood" }],
            onFrame: refusing("Not now."),
        });
        done(seen);
        expect(permissionsIn(seen.events).length, "the command must wait on a card").toBeGreaterThan(0);
        expect(existsSync(join(seen.cwd, `approved-${word}.txt`)), "a refused command must not run").toBe(false);
    },
};

const questions: Scenario = {
    claim: ({ questions: asks }) => (asks ? "the model is offered the question tool" : "the model is offered no question tool"),
    run: async (driver, { questions: asks }) => {
        const seen = await driver.turn({ script: [{ text: "ok" }] });
        expect(seen.requests.length).toBeGreaterThan(0);
        expect(driver.vocabulary.offersQuestions(seen.requests[0]!)).toBe(asks);
    },
};

const mcp: Scenario = {
    claim: ({ mcp: reach }) =>
        reach === "none" ? "a turn's remote MCP server is not reached" : "a turn's remote MCP server is offered, called with the turn's bearer, and its answer read back",
    run: async (driver, { mcp: reach }) => {
        const echo = await startEchoMcp();
        const bearer = `turn-bearer-${fresh()}`;
        try {
            const seen = await driver.turn({
                remote: [{ name: "echo", url: echo.url, token: bearer }],
                script: [driver.vocabulary.callMcp("echo", ECHO_TOOL, { text: "hello" }), { text: "done" }],
            });
            done(seen);
            if (reach === "none") {
                expect(echo.calls).toEqual([]);
                return;
            }
            expect(echo.calls).toEqual([{ bearer: `Bearer ${bearer}`, name: ECHO_TOOL, args: { text: "hello" } }]);
            expect(wireText(seen.requests), "the tool's answer must reach the model").toContain("mcp says hello");
        } finally {
            await echo.close();
        }
    },
};

const commands: Scenario = {
    claim: ({ commands: publishes }) => (publishes ? "the turn publishes its slash commands" : "the turn publishes no slash commands"),
    run: async (driver, { commands: publishes }) => {
        const seen = await driver.turn({ script: [{ text: "ok" }] });
        done(seen);
        expect(framesOf(seen.events, "commands").length > 0).toBe(publishes);
    },
};

const terminals: Scenario = {
    claim: ({ terminals: attaches }) => (attaches ? "a shell command runs in a tmux session the panel can attach to" : "a shell command names no terminal session"),
    run: async (driver, { terminals: attaches }) => {
        const seen = await driver.turn({ script: [{ shell: "echo in-a-pane" }, { text: "done" }] });
        done(seen);
        expect(framesOf(seen.events, "terminal").length > 0).toBe(attaches);
    },
};

// The codes auto-resume and the breaker key off (turn-resume.ts): a provider's refusal must arrive as one of them.
const RECOVERABLE = new Set(["rate_limit", "provider-outage"]);
const recovery: Scenario = {
    claim: () => "a model's rate-limit refusal ends the turn on a coded frame auto-resume keys off",
    inapplicable: ({ recovery: recovers }) => (recovers ? undefined : "not claimed: a turn the provider refused is not re-run"),
    run: async (driver) => {
        // A refusal for a spent window, its reset two hours out, in Anthropic's own words and in any the runtime reads
        // instead (its vocabulary's `spentWindowHeaders`): each runtime then ends the turn on it at once. Without them a
        // CLI backs off on its own clock: the Claude CLI's retry watchdog until the daemon's attempt cap ends the turn,
        // 70s idle and past the 300s budget on a loaded CI host (run 48142913650), whose stuck turn starved the scenario
        // after it as well; OpenCode the same (run 48166790462). The throttle's cap is the runner's unit test. A
        // `retry-after` is not sent to every runtime: Codex sits out two minutes of one.
        const reset = 7200;
        const headers = {
            "anthropic-ratelimit-unified-status": "rejected",
            "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + reset),
            ...driver.vocabulary.spentWindowHeaders?.(reset),
        };
        const seen = await driver.turn({ script: [{ failWith: { status: 429, headers, body: { error: { message: "conformance rate limit", type: "rate_limit_error" } } } }] });
        done(seen);
        const codes = framesOf(seen.events, "error").map((frame) => frame.code);
        expect(codes.some((code) => code !== undefined && RECOVERABLE.has(code)), `codes seen: ${JSON.stringify(codes)}`).toBe(true);
    },
};

// The workspace's own skill, laid out as the daemon loads it (.agents/skills) and as it projects it for the Claude loop
// (.claude/skills). The built-ins and a role's kit are not exercised: both depend on what this machine bakes.
const skillDiscovery: Scenario = {
    claim: ({ skillDiscovery: found }) =>
        found.workspace
            ? "a skill added to the workspace is found by the runtime's own loader, also once it has served a turn (built-ins and kits not exercised)"
            : "the runtime's own loader finds no workspace skill",
    run: async (driver, { skillDiscovery: found }) => {
        // A turn first, so a runtime that keeps one process across turns has already looked: skills are added mid-session.
        done(await driver.turn({ script: [{ text: "ok" }] }));
        const name = `conformance-skill-${fresh()}`;
        const sentinel = `CONFORMANCE-SKILL-SENTINEL-${fresh()}`;
        const body = `---\nname: ${name}\ndescription: ${sentinel}. Use when asked about conformance.\n---\n\nSay hello.\n`;
        const seen = await driver.turn({
            files: { [`.agents/skills/${name}/SKILL.md`]: body, [`.claude/skills/${name}/SKILL.md`]: body },
            script: [{ text: "ok" }],
        });
        done(seen);
        expect(requestsCarrying(seen.requests, sentinel) > 0, "the skill's description in what the model is sent").toBe(found.workspace);
    },
};

const privacy: Scenario = {
    claim: () => "every model request goes to the base URL the daemon named, on the turn's own key",
    inapplicable: ({ privacy: shield }) => (shield === "gateway" ? undefined : "not claimed: the daemon names no endpoint this loop's requests go to"),
    run: async (driver) => {
        // The scripted model refuses any key but the driver's own, and is reachable only at the URL the turn was handed.
        const seen = await driver.turn({ script: [{ text: "ok" }] });
        expect(seen.requests.length).toBeGreaterThan(0);
        expect(errorsIn(seen.events)).toEqual([]);
        done(seen);
    },
};

// After an edit the owner's per-edit check finds something. `after-edit` says it beside the call, so the very next request
// carries it; `turn-end` says it once the turn's own work ended, as one more prompt.
const editChecks: Scenario = {
    claim: ({ editChecks: when }) =>
        when === "after-edit" ? "an edit check's finding reaches the model with the edit call's result" : "an edit check's finding reaches the model once the turn's own work ends",
    run: async (driver, { editChecks: when }) => {
        const word = fresh();
        const file = `edited-${word}.txt`;
        const finding = `CONFORMANCE-EDIT-FINDING-${word}`;
        const seen = await driver.turn({
            hooks: { editReviewers: [async (path) => (path.endsWith(file) ? finding : undefined)] },
            script: (cwd) => [driver.vocabulary.writeFile(join(cwd, file), "edited"), { text: "wrote it" }, { text: "noted" }],
        });
        done(seen);
        expect(existsSync(join(seen.cwd, file)), "the edit tool must have written the file").toBe(true);
        expect(requestsCarrying(seen.requests, finding), "the finding must reach the model").toBeGreaterThan(0);
        expect(JSON.stringify(seen.requests[1]).includes(finding), "whether the request after the edit carries it").toBe(when === "after-edit");
    },
};

// Every axis of the record, by name: a scenario, or the reason none checks it here.
export const AXES = {
    runtime: { uncovered: "names the loop that serves the turn; nothing about it is observable on the wire" },
    steering,
    permissions,
    questions,
    mcp,
    execution,
    effort,
    fastMode: { uncovered: "a fast turn needs the provider's catalog to badge the model `fast` (fastAllowed), which a scripted model does not publish" },
    isolation: { uncovered: "an anchored turn needs a mount namespace (CAP_SYS_ADMIN); agent-mounts.integration.test.ts covers the namespace itself" },
    commands,
    terminals,
    recovery,
    warm: { uncovered: "keep-warm is a provider module's refresh between turns (claude-warm.ts), not something a turn does" },
    instructions,
    skillDiscovery,
    rulebook,
    secrets,
    privacy,
    toolAllowlist,
    editChecks,
} as const satisfies AxisTable;

// What a scenario needs of this machine beyond the driver's CLI, where it needs anything.
export const NEEDS = {
    terminals: { met: tmuxRunEnabled(), what: "tmux and the image's bin/tmux-run" },
} as const satisfies Partial<Record<keyof AgentCapabilities, MachineNeed>>;
