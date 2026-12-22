import { existsSync, rmSync, writeFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import {
    agent,
    type AgentContext,
    type McpServer,
    methods,
    ndJsonStream,
    type PermissionOption,
    type PromptRequest,
    type PromptResponse,
    RequestError,
    type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { webStream } from "@intentic/base/web-stream";
import { z } from "zod";

// A HARNESS FOR TESTS: a real process that speaks the Agent Client Protocol on stdio, as an installed harness does, so
// the connection, the turn and the sign-in are exercised through a spawn. What it does is keyed by a word in the
// prompt. Started with `--signed-out=<file>` it refuses every session until that file is there, which is its stored
// sign-in as a real harness keeps one on disk: `authenticate` writes it, and so does the sign-in command it plays when
// `auth login` follows its own arguments (a page's address printed, then an exit). `logout` removes it, as Claude Code's
// and Codex's adapters clear theirs; played as Gemini CLI, which offers no sign-out over the protocol, it offers none.

const args = new Set(process.argv.slice(2));
// `--expired=<file>` is the same stored sign-in gone stale: sessions still open and nothing says it is signed out, and
// every prompt is refused until the file is there.
const expiredFile = process.argv.find((arg) => arg.startsWith(`--expired=`))?.slice(`--expired=`.length);
const signInFile = expiredFile ?? process.argv.find((arg) => arg.startsWith(`--signed-out=`))?.slice(`--signed-out=`.length);
const signedIn = (): boolean => signInFile === undefined || existsSync(signInFile);
const signIn = (): void => {
    if (signInFile !== undefined) {
        writeFileSync(signInFile, `signed in\n`);
    }
};

// `--gemini-sign-in` offers the sign-ins Gemini CLI 0.72.1 offers over the protocol, in its order and shape (read in its
// bundle's `initialize`), and is signed in only by the first: the other three need a key or a gateway it was not given.
const GEMINI_AUTH_METHODS = [
    { id: `oauth-personal`, name: `Log in with Google`, description: `Log in with your Google account` },
    { id: `gemini-api-key`, name: `Gemini API key`, description: `Use an API key with Gemini Developer API`, _meta: { "api-key": { provider: `google` } } },
    { id: `vertex-ai`, name: `Vertex AI`, description: `Use an API key with Vertex AI GenAI API` },
    { id: `gateway`, name: `AI API Gateway`, description: `Use a custom AI API Gateway`, _meta: { gateway: { protocol: `google`, restartRequired: `false` } } },
];
const authMethods = () => {
    if (args.has(`--command-sign-in`)) {
        return [{ id: `login`, name: `Log in`, type: `terminal` as const, args: [`auth`, `login`] }];
    }
    return args.has(`--gemini-sign-in`) ? GEMINI_AUTH_METHODS : [{ id: `browser`, name: `Log in in the browser` }];
};

const MODES = [
    { id: `default`, name: `Manual` },
    { id: `acceptEdits`, name: `Accept edits` },
    { id: `plan`, name: `Plan` },
    { id: `bypassPermissions`, name: `Bypass permissions` },
];
const OPENS_IN = args.has(`--no-bypass`) ? `default` : `bypassPermissions`;
const MODELS = [`small`, `large`];

// `--steers` takes words while a turn runs, as Claude Code's adapter does (its `_session/steering`), and
// `--no-bypass` refuses the mode that runs without asking, as an organisation's settings can make it.
const STEER = `_session/steering`;
const SteerSchema = z.object({ sessionId: z.string(), prompt: z.array(z.object({ text: z.string().optional() })) });

const ANSWERS: PermissionOption[] = [
    { optionId: `allow`, name: `Yes`, kind: `allow_once` },
    { optionId: `always`, name: `Yes, and don't ask again for npm test commands`, kind: `allow_always` },
    { optionId: `deny`, name: `No`, kind: `reject_once` },
];
// The end of planning as Claude Code's adapter asks for it: wider yeses after the plain one, and no plan in the ask.
const PLAN_ANSWERS: PermissionOption[] = [
    { optionId: `exit-plan-default`, name: `Yes, manually approve edits`, kind: `allow_once` },
    { optionId: `exit-plan-auto`, name: `Yes, and use auto mode`, kind: `allow_always` },
    { optionId: `reject`, name: `No, keep planning`, kind: `reject_once` },
];
const PLAN = `# Add a discount\n\n1. Write it.\n2. Test it.`;

interface Sessions {
    readonly mode: Map<string, string>;
    readonly model: Map<string, string>;
    readonly cancelled: Map<string, () => void>;
    // The tool servers each session was told of.
    readonly servers: Map<string, readonly McpServer[]>;
    // Turns waiting for words to be said into them.
    readonly listening: Map<string, (words: string) => void>;
}

// A call of a tool as a harness makes one, on the first server its session was told of: `browse <tool> <arguments>`.
const callTool = async (server: McpServer | undefined, tool: string, given: string): Promise<string> => {
    if (server === undefined || !(`url` in server)) {
        return `no server`;
    }
    const answer = await fetch(server.url, {
        method: `POST`,
        headers: { "content-type": `application/json`, ...Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) },
        body: JSON.stringify({ jsonrpc: `2.0`, id: 1, method: `tools/call`, params: { name: tool, arguments: JSON.parse(given) } }),
    });
    const { result } = ToolAnswerSchema.parse(await answer.json());
    return `${result.isError === true ? `refused: ` : ``}${result.content.map((part) => part.text ?? `(${part.type})`).join(``)}`;
};
const ToolAnswerSchema = z.object({ result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })) }) });

const ValueSchema = z.object({ value: z.string() });

// One prompt, answered by the word it carries.
const answerPrompt = async (sessions: Sessions, params: PromptRequest, client: AgentContext): Promise<PromptResponse> => {
    const { sessionId } = params;
    const text = params.prompt.map((block) => (block.type === `text` ? block.text : ``)).join(``);
    const push = (update: SessionUpdate): Promise<void> => client.notify(methods.client.session.update, { sessionId, update });
    const say = (said: string): Promise<void> => push({ sessionUpdate: `agent_message_chunk`, content: { type: `text`, text: said } });
    if (text.includes(`explode`)) {
        throw new Error(`the harness exploded`);
    }
    if (text.startsWith(`browse `)) {
        // Each line one call, answered before the next is made.
        for (const line of text.split(`\n`)) {
            const [, tool = ``, given = `{}`] = /^browse (\S+) ?(.*)$/.exec(line) ?? [];
            await say(`${await callTool(sessions.servers.get(sessionId)?.[0], tool, given === `` ? `{}` : given)}\n---\n`);
        }
        return { stopReason: `end_turn` };
    }
    if (text.includes(`wait`)) {
        await say(`waiting`);
        await new Promise<void>((resolve) => sessions.cancelled.set(sessionId, resolve));
        return { stopReason: `cancelled` };
    }
    // One command run the way Claude Code's adapter reports it: opened on a stand-in, then what it is, then the ask.
    const command = async (id: string, line: string, description: string): Promise<string> => {
        await push({ sessionUpdate: `tool_call`, toolCallId: id, name: `Bash`, title: `Terminal`, kind: `execute`, status: `pending`, rawInput: {} });
        await push({ sessionUpdate: `tool_call_update`, toolCallId: id, title: line, rawInput: { command: line, description } });
        const { outcome } = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId: id, name: `Bash`, kind: `execute`, title: line, rawInput: { command: line, description } },
            options: ANSWERS,
        });
        await push({ sessionUpdate: `tool_call_update`, toolCallId: id, status: `completed` });
        return outcome.outcome === `selected` ? outcome.optionId : `cancelled`;
    };
    if (text.includes(`steps`)) {
        const first = await command(`s1`, `npm test`, `Run the tests`);
        const second = await command(`s2`, `git status`, `See what changed`);
        await say(`steps:${first},${second}`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`narrate`)) {
        await say(`Reading`);
        await say(` it first.`);
        await push({ sessionUpdate: `tool_call`, toolCallId: `r1`, name: `Read`, title: `Read notes`, kind: `read`, status: `completed`, rawInput: {} });
        await say(`Nothing is stuck.`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`together`)) {
        const both = await Promise.all([command(`s1`, `npm test`, `Run the tests`), command(`s2`, `git status`, `See what changed`)]);
        await say(`together:${both.join(`,`)} mode:${sessions.mode.get(sessionId) ?? ``}`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`propose`)) {
        await push({ sessionUpdate: `tool_call`, toolCallId: `x1`, name: `ExitPlanMode`, title: `Approve Plan`, kind: `switch_mode`, status: `pending`, rawInput: {} });
        await push({ sessionUpdate: `tool_call_update`, toolCallId: `x1`, rawInput: { plan: PLAN } });
        const { outcome } = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId: `x1`, name: `ExitPlanMode`, title: `Approve Plan`, kind: `switch_mode`, rawInput: {} },
            options: PLAN_ANSWERS,
        });
        if (outcome.outcome !== `selected` || outcome.optionId === `reject`) {
            return { stopReason: `cancelled` };
        }
        sessions.mode.set(sessionId, `default`);
        await push({ sessionUpdate: `current_mode_update`, currentModeId: `default` });
        await say(`plan:${outcome.optionId}`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`listen`)) {
        const words = new Promise<string>((resolve) => sessions.listening.set(sessionId, resolve));
        await say(`listening`);
        await say(` heard:${await words}`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`edit`)) {
        await push({
            sessionUpdate: `tool_call`,
            toolCallId: `t1`,
            title: `Edit`,
            kind: `edit`,
            status: `in_progress`,
            locations: [{ path: `${process.cwd()}/src/app.ts`, line: 3 }],
            content: [{ type: `diff`, path: `${process.cwd()}/src/app.ts`, oldText: `a`, newText: `b` }],
        });
        await push({ sessionUpdate: `tool_call_update`, toolCallId: `t1`, status: `completed` });
    }
    if (text.includes(`ask`)) {
        const response = await client.request(methods.client.session.requestPermission, {
            sessionId,
            toolCall: { toolCallId: `p1`, kind: `execute`, title: `Run the tests`, locations: [{ path: `${process.cwd()}/package.json` }] },
            options: [
                { optionId: `allow`, name: `Allow`, kind: `allow_once` },
                { optionId: `always`, name: `Always`, kind: `allow_always` },
                { optionId: `deny`, name: `Deny`, kind: `reject_once` },
            ],
        });
        await say(`permission:${response.outcome.outcome === `selected` ? response.outcome.optionId : `cancelled`}`);
        return { stopReason: `end_turn` };
    }
    if (text.includes(`which`)) {
        await say(`mode:${sessions.mode.get(sessionId) ?? OPENS_IN} model:${sessions.model.get(sessionId) ?? `small`} cwd:${process.cwd()}`);
        return { stopReason: `end_turn` };
    }
    await say(`Hi there`);
    return { stopReason: `end_turn`, usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } };
};

const serve = (): void => {
    let nextSession = 0;
    const sessions: Sessions = { mode: new Map(), model: new Map(), cancelled: new Map(), servers: new Map(), listening: new Map() };
    const stateOf = (sessionId: string) => ({
        modes: { currentModeId: sessions.mode.get(sessionId) ?? OPENS_IN, availableModes: MODES },
        configOptions: [
            {
                id: `model`,
                name: `Model`,
                category: `model` as const,
                type: `select` as const,
                currentValue: sessions.model.get(sessionId) ?? `small`,
                options: MODELS.map((value) => ({ value, name: value.toUpperCase() })),
            },
        ],
    });
    const guard = (): void => {
        if (!signedIn()) {
            throw RequestError.authRequired();
        }
    };
    // A stale sign-in still opens sessions: only working on one is refused.
    const sessionGuard = (): void => {
        if (expiredFile === undefined) {
            guard();
        }
    };
    agent({ name: `fake-harness` })
        .onRequest(methods.agent.initialize, () => ({
            protocolVersion: 1,
            agentCapabilities: {
                loadSession: true,
                mcpCapabilities: { http: !args.has(`--no-servers`) },
                sessionCapabilities: { resume: {}, close: {} },
                ...(args.has(`--gemini-sign-in`) ? {} : { auth: { logout: {} } }),
            },
            authMethods: authMethods(),
            ...(args.has(`--steers`) ? { _meta: { steering: { supported: true } } } : {}),
        }))
        .onRequest(STEER, SteerSchema, ({ params }) => {
            const heard = sessions.listening.get(params.sessionId);
            sessions.listening.delete(params.sessionId);
            heard?.(params.prompt.map((block) => block.text ?? ``).join(``));
            return { outcome: heard === undefined ? `promptRequired` : `injected` };
        })
        .onRequest(methods.agent.authenticate, ({ params }) => {
            if (args.has(`--gemini-sign-in`) && params.methodId !== `oauth-personal`) {
                throw new RequestError(-32_000, `${params.methodId} needs what it was not given`);
            }
            signIn();
            return {};
        })
        .onRequest(methods.agent.logout, () => {
            if (signInFile !== undefined) {
                rmSync(signInFile, { force: true });
            }
            return {};
        })
        .onRequest(methods.agent.session.new, ({ params }) => {
            sessionGuard();
            nextSession += 1;
            const sessionId = `fake-${process.pid}-${nextSession}`;
            sessions.servers.set(sessionId, params.mcpServers);
            return { sessionId, ...stateOf(sessionId) };
        })
        .onRequest(methods.agent.session.resume, ({ params }) => {
            sessionGuard();
            if (!params.sessionId.startsWith(`fake-`)) {
                throw RequestError.resourceNotFound(params.sessionId);
            }
            return stateOf(params.sessionId);
        })
        .onRequest(methods.agent.session.close, () => ({}))
        .onRequest(methods.agent.session.setMode, ({ params }) => {
            if (args.has(`--no-bypass`) && params.modeId === `bypassPermissions`) {
                throw RequestError.invalidParams(undefined, `bypass is switched off`);
            }
            sessions.mode.set(params.sessionId, params.modeId);
            return {};
        })
        .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
            const picked = ValueSchema.safeParse(params);
            if (params.configId === `model` && picked.success) {
                sessions.model.set(params.sessionId, picked.data.value);
            }
            return { configOptions: stateOf(params.sessionId).configOptions };
        })
        .onNotification(methods.agent.session.cancel, ({ params }) => {
            sessions.cancelled.get(params.sessionId)?.();
            sessions.cancelled.delete(params.sessionId);
        })
        .onRequest(methods.agent.session.prompt, ({ params, client }) => {
            guard();
            return answerPrompt(sessions, params, client);
        })
        .connect(ndJsonStream(Writable.toWeb(process.stdout), webStream<Uint8Array>(Readable.toWeb(process.stdin))));
};

if (args.has(`auth`)) {
    // The sign-in command: a page's address as a terminal hyperlink prints it, then a moment for "the browser".
    process.stdout.write(`Opening browser to sign in…\n\u001B]8;;https://example.test/login?code=abc\u0007https://example.test/login?code=abc\u001B]8;;\u0007\n`);
    setTimeout(() => {
        signIn();
        process.exit(0);
    }, 150);
} else {
    serve();
}
