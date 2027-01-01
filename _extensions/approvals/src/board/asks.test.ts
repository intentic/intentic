import type { ActionApprovalSummary, ApprovalFix, HookRequest, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { aheadRows, asksOf, type QueueSnapshot, settledRows } from "./asks";
import { messages } from "../i18n";
import { manifest } from "../manifest";

// What the queue hands the host to draw on the Agents board: one ask per decision, a row for each thing still to happen and
// each done. What a card does once opened is Whole.vue's.

await registerExtensionMessages(extensionIdOf(manifest), messages);

const NOW = new Date(2026, 11, 28, 14, 0).getTime();
const MINUTE = 60_000;
const JUST = new Map([[`held`, NOW + 20_000]]);

const post = (id: string, over: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id,
    kind: `post`,
    platform: `discord`,
    content: `Release notes are out`,
    status: `proposed`,
    ...over,
});

const action = (id: string, over: Partial<ActionApprovalSummary> = {}): ActionApprovalSummary => ({
    id,
    kind: `action`,
    summary: `Book the venue`,
    instructions: `Book it.`,
    status: `proposed`,
    ...over,
});

const hookSet = (digest: string, over: Partial<HookRequest> = {}): HookRequest => ({
    digest,
    seenAt: 5,
    hooks: [{ source: `project`, event: `PreToolUse`, matcher: `Bash`, type: `command`, run: `./guard.sh` }],
    scripts: [],
    ...over,
});

// The agent on a failure, as the daemon's list says it.
const agentOn = (over: Partial<ApprovalFix>): ApprovalFix => ({ conversationId: `approval-fix-1`, ongoing: false, stance: `ended`, label: `Looking into it`, hint: ``, ...over });
type ApprovalsListOf = NonNullable<QueueSnapshot["list"]>;
const asked = (snapshot: QueueSnapshot) => asksOf(snapshot, NOW, JUST);

it(`says what a yes to a post does, as whom, and the chat it came from, and no chat for several stopped together`, () => {
    const madeIn = Object.fromEntries([`act`, `post`, `reply`, `one`, `two`].map((id) => [id, { conversationId: `c1`, title: `Plan the launch` }]));
    const lines = (approvals: ApprovalsListOf["approvals"]) => asked({ list: { approvals, invalid: [], madeIn } }).map(({ id, kind, context }) => [id, kind, context]);
    const reply = post(`reply`, { platform: `reddit`, target: `https://www.reddit.com/r/mcp/comments/1abc23/slug/`, actsAs: `social` });
    expect(lines([action(`act`), post(`post`, { target: `#releases` }), reply, action(`by-hand`)])).toEqual([
        [`act`, `Action`, `Plan the launch`],
        [`post`, `Post to #releases on Discord`, `Plan the launch`],
        [`reply`, `Reply in r/mcp`, `as social · Plan the launch`],
        [`by-hand`, `Action`, undefined],
    ]);
    const stopped = { status: `blocked`, actsAs: `social` } as const;
    expect(lines([action(`one`, stopped)])).toEqual([[`one`, `Needs you`, `as social · Plan the launch`]]);
    expect(lines([action(`one`, stopped), action(`two`, stopped)])).toEqual([[`one`, `Needs you`, `as social`]]);
});

describe(`what waits on a person`, () => {
    it(`asks once for every decision, broken ones first, and for nothing on its way or done`, () => {
        const asks = asked({
            list: {
                approvals: [
                    post(`a`),
                    post(`b`, { status: `approved`, scheduledAt: NOW + 60 * MINUTE }),
                    action(`c`, { status: `failed`, error: `Rate limited.` }),
                    post(`d`, { status: `done` }),
                ],
                invalid: [`typo.json`],
            },
            hooks: { requests: [hookSet(`h`), hookSet(`k`, { dismissed: true })], ledgerUnreadable: true },
            unreadableWakes: [`nightly.json`],
        });
        expect(asks.map((ask) => [ask.id, ask.facet, ask.broken === true])).toEqual([
            [`c`, `actions`, true],
            [`a`, `actions`, false],
            [`unreadable`, `actions`, true],
            [`hooks:h`, `sandbox`, false],
            [`hook-ledger`, `sandbox`, true],
        ]);
        // One ask for every file that could not be read, a held automation's among them: nothing else would name it.
        expect(asks[2]).toMatchObject({ title: `2 approval files can't be read`, body: `typo.json\nnightly.json` });
        expect(asks[3]?.body).toBe(`PreToolUse  Bash  ./guard.sh`);
        expect(asked({})).toEqual([]);
    });

    it(`asks once for everything one wall stopped, before what failed`, () => {
        const wall = { status: `blocked`, actsAs: `x-publish`, error: `Enter the chat passcode on X.` } as const;
        const asks = asked({ list: { approvals: [action(`c`, { status: `failed`, error: `Rate limited.` }), action(`a`, wall), action(`b`, wall)], invalid: [] } });
        expect(asks.map((ask) => [ask.id, ask.broken === true])).toEqual([
            [`a`, false],
            [`c`, true],
        ]);
        expect(asks[0]).toMatchObject({ kind: `Needs you`, title: `Book the venue, and 1 more`, body: `Enter the chat passcode on X.` });
    });

    it(`keeps a yes on its card for the ten seconds it can be called back in, and lists it as on its way after`, () => {
        const list = { approvals: [post(`held`, { status: `approved`, scheduledAt: NOW + 10_000 })], invalid: [] };
        expect(asked({ list }).map(({ id }) => id)).toEqual([`held`]);
        expect(aheadRows({ list }, NOW, JUST)).toEqual([]);
        const after = NOW + 20_000;
        expect(asksOf({ list }, after, JUST)).toEqual([]);
        expect(aheadRows({ list }, after, JUST).map(({ id }) => id)).toEqual([`held`]);
    });

    it(`does not ask about a failure while an agent is on it, and is no longer alarmed once a fix is in`, () => {
        const failed = action(`rel`, { status: `failed`, error: `Nothing was published.` });
        const at = (fix: ApprovalFix) => ({ list: { approvals: [failed], invalid: [], fixes: { rel: fix } } });
        const working = at(agentOn({ ongoing: true, stance: `working` }));
        expect(asked(working)).toEqual([]);
        expect(aheadRows(working, NOW, JUST).map(({ id, says }) => [id, says !== undefined])).toEqual([[`rel`, true]]);
        expect(asked(at(agentOn({ stance: `landed`, said: `landed` }))).map((ask) => ask.broken)).toEqual([false]);
        expect(asked(at(agentOn({ said: `unchanged` }))).map((ask) => [ask.broken, ask.body])).toEqual([[true, `Nothing was published.`]]);
    });

    it(`names a set by what is in it: hooks, a project's MCP servers, or both`, () => {
        const server = { source: `project` as const, declaredIn: `$CLAUDE_PROJECT_DIR/.mcp.json`, event: `McpServer`, matcher: `db`, type: `stdio`, run: `node ./db.js` };
        const { hooks } = hookSet(`h`);
        const [alone, both, plain] = asked({ hooks: { requests: [hookSet(`s`, { hooks: [server] }), hookSet(`b`, { hooks: [...hooks, server] }), hookSet(`h`)] } });
        expect(alone).toMatchObject({ kind: `MCP servers`, title: `Let 1 project MCP server start`, body: `MCP server db: node ./db.js` });
        expect(both).toMatchObject({ kind: `Hooks and MCP servers`, title: `Let 2 hooks and MCP servers run` });
        expect(plain).toMatchObject({ kind: `Hooks`, title: `Let 1 Claude Code hook run` });
    });
});

it(`lists what is still to happen with its time, or how it stands where a time says nothing`, () => {
    const wall = { actsAs: `social` } as const;
    const approvals = [
        action(`tonight`, { status: `approved`, scheduledAt: NOW + 60 * MINUTE }),
        action(`running`, { status: `running` }),
        action(`stopped`, { status: `blocked`, ...wall }),
        action(`waits`, { status: `approved`, scheduledAt: NOW, ...wall }),
    ];
    expect(aheadRows({ list: { approvals, invalid: [] } }, NOW, JUST).map(({ id, at, says }) => [id, at, says])).toEqual([
        [`running`, undefined, `Running`],
        [`waits`, undefined, `Waits until you continue`],
        [`tonight`, NOW + 60 * MINUTE, undefined],
    ]);
    expect(aheadRows({}, NOW, JUST)).toEqual([]);
});

it(`lists what was done newest first, one with no date last, then the hook sets kept off`, () => {
    const rows = settledRows({
        list: {
            approvals: [action(`undated`, { status: `done` }), action(`old`, { status: `done`, finishedAt: NOW - 2 * MINUTE }), post(`new`, { status: `done`, finishedAt: NOW - MINUTE }), action(`asks`)],
            invalid: [],
        },
        hooks: { requests: [hookSet(`h`), hookSet(`k`, { dismissed: true })] },
    });
    expect(rows.map(({ id, at, says }) => [id, at, says])).toEqual([
        [`new`, NOW - MINUTE, undefined],
        [`old`, NOW - 2 * MINUTE, undefined],
        [`undated`, undefined, undefined],
        [`hooks:k`, undefined, `Kept off`],
    ]);
    expect(rows[0]).toMatchObject({ title: `Release notes are out`, context: `Post on Discord` });
});
