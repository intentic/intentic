import type { ActionApprovalSummary, ApprovalFix, ApprovalUpsert, HookRequest, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { asksOf, type AskPresses } from "./asks";
import { messages, t } from "../i18n";
import { manifest } from "../manifest";
import { owedBadge } from "./owed";

// What the queue hands the host to draw on the Agents board: one ask per decision the badge counts, each with the presses the board
// itself makes, listed under the filter a person looks for it in.

await registerExtensionMessages(extensionIdOf(manifest), messages);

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

// Records each press as the write it stands for, so a test reads what an answer would send.
const recording = () => {
    const sent: string[] = [];
    const presses: AskPresses = {
        save: async (item: ApprovalUpsert) => void sent.push(`save ${item.id} ${item.status}`),
        saveWithPasskey: async (item) => void sent.push(`passkey ${item.id}`),
        fix: async (id) => void sent.push(`fix ${id}`),
        openBrowsers: () => void sent.push(`browsers`),
        letHooksRun: async (digest) => void sent.push(`run ${digest}`),
        keepHooksOff: async (digest) => void sent.push(`off ${digest}`),
    };
    return { sent, presses };
};

// The agent on a failure, as the daemon's list says it.
const agentOn = (over: Partial<ApprovalFix>): ApprovalFix => ({ conversationId: `approval-fix-1`, ongoing: false, stance: `ended`, label: ``, hint: ``, ...over });
type ApprovalsListOf = NonNullable<NonNullable<Parameters<typeof asksOf>[0]>["list"]>;
const labels = (list: ApprovalsListOf): (string | undefined)[][] =>
    asksOf({ list }, recording().presses).map((ask) => [ask.id, ...(ask.actions ?? []).map(({ label, tone }) => `${tone}: ${label}`)]);

it(`names the chat an item came from after where it goes, and none for several stopped together`, () => {
    const madeIn = Object.fromEntries([`act`, `post`, `one`, `two`].map((id) => [id, { conversationId: `c1`, title: `Plan the launch` }]));
    const contexts = (approvals: ApprovalsListOf["approvals"]) => asksOf({ list: { approvals, invalid: [], madeIn } }, recording().presses).map(({ id, context }) => [id, context]);
    expect(contexts([action(`act`), post(`post`), action(`by-hand`)])).toEqual([
        [`act`, `Plan the launch`],
        [`post`, `Discord · Plan the launch`],
        [`by-hand`, undefined],
    ]);
    const stopped = { status: `blocked`, actsAs: `social` } as const;
    expect(contexts([action(`one`, stopped)])).toEqual([[`one`, `as social · Plan the launch`]]);
    expect(contexts([action(`one`, stopped), action(`two`, stopped)])).toEqual([[`one`, `as social`]]);
});

describe(`a failure's ask`, () => {
    const failed = action(`rel`, { status: `failed`, error: `Nothing was published.`, details: `Publishes it.`, conversationId: `approvals-action-1` });

    it(`offers an agent on the cause before trying the same thing again`, async () => {
        const { sent, presses } = recording();
        const [ask] = asksOf({ list: { approvals: [failed], invalid: [], fixes: {} } }, presses);
        expect([ask?.note, ask?.body]).toEqual([`Nothing was published.`, undefined]);
        for (const press of ask?.actions ?? []) {
            await press.run();
        }
        expect(sent).toEqual([`fix rel`, `save rel approved`]);
    });

    it(`is not asked while an agent is on it, and lights the retry once that agent is through`, () => {
        const at = (fix: ApprovalFix) => ({ approvals: [failed], invalid: [], fixes: { rel: fix } });
        const working = at(agentOn({ ongoing: true, stance: `working` }));
        expect(asksOf({ list: working }, recording().presses)).toEqual([]);
        expect(owedBadge({ list: working })).toBeUndefined();
        expect(labels(at(agentOn({ stance: `landed`, said: `landed` })))).toEqual([[`rel`, `primary: Retry`]]);
        expect(labels(at(agentOn({ said: `unchanged` })))).toEqual([[`rel`, `primary: Retry`, `secondary: Fix with agent`]]);
        // Cut off before it had looked: the cause is still nobody's.
        expect(labels(at(agentOn({ said: `interrupted` })))).toEqual([[`rel`, `primary: Fix with agent`, `secondary: Retry`]]);
    });

    it(`offers only the retry where no agent can be put on it`, () => {
        // A daemon that says nothing of agents, an item no agent ran, one an extension carries out, and a post.
        expect(labels({ approvals: [failed], invalid: [] })).toEqual([[`rel`, `primary: Retry`]]);
        const performer = { extension: `intentic.e-urzad`, digest: `0`.repeat(64) };
        for (const item of [{ ...failed, conversationId: undefined }, { ...failed, performer }, post(`rel`, { status: `failed`, conversationId: `approvals-post-1` })]) {
            expect(labels({ approvals: [item], invalid: [], fixes: {} })).toEqual([[`rel`, `primary: Retry`]]);
        }
    });
});

describe(`the queue's asks`, () => {
    it(`asks once for every decision the badge counts, broken ones first`, () => {
        const snapshot = {
            list: {
                approvals: [
                    post(`a`),
                    post(`b`, { status: `approved` }),
                    action(`c`, { status: `failed`, error: `Rate limited.` }),
                    post(`d`, { status: `done` }),
                ],
                invalid: [`typo.json`],
            },
            hooks: { requests: [hookSet(`h`), hookSet(`k`, { dismissed: true })] },
        };
        const asks = asksOf(snapshot, recording().presses);
        expect(asks.map((ask) => [ask.id, ask.facet, ask.broken === true])).toEqual([
            [`c`, `actions`, true],
            [`a`, `actions`, false],
            [`invalid`, `actions`, true],
            [`hooks:h`, `sandbox`, false],
        ]);
        // The badge an older host draws counts the same decisions (each unreadable file is one there, one ask here).
        expect(owedBadge(snapshot)?.count).toBe(asks.length);
    });

    it(`approves with the same write the board makes, and retries a failure the same way`, async () => {
        const { sent, presses } = recording();
        const asks = asksOf({ list: { approvals: [post(`a`), action(`c`, { status: `failed` })], invalid: [] } }, presses);
        for (const ask of asks) {
            await ask.actions?.[0]?.run();
        }
        expect(asks.map((ask) => ask.actions?.map((press) => press.label))).toEqual([[`Retry`], [`Approve`]]);
        expect(sent).toEqual([`save c approved`, `save a approved`]);
    });

    it(`asks once for everything one wall stopped, and going on is a yes to each`, async () => {
        const { sent, presses } = recording();
        const wall = { status: `blocked`, actsAs: `x-publish`, error: `Enter the chat passcode on X.` } as const;
        const snapshot = { list: { approvals: [action(`c`, { status: `failed`, error: `Rate limited.` }), action(`a`, wall), action(`b`, wall)], invalid: [] } };
        const asks = asksOf(snapshot, presses);
        expect(asks.map((ask) => [ask.id, ask.broken === true])).toEqual([
            [`a`, false],
            [`c`, true],
        ]);
        expect(asks[0]).toMatchObject({ kind: `Needs you`, title: `Book the venue, and 1 more`, body: `Enter the chat passcode on X.` });
        expect(owedBadge(snapshot)).toMatchObject({ count: asks.length, tooltip: `1 needs you · 1 failed` });
        for (const press of asks[0]?.actions ?? []) {
            await press.run();
        }
        expect(sent).toEqual([`save a approved`, `save b approved`, `browsers`]);
    });

    it(`offers a passkey's yes beside Approve, and only that when the filer required one`, () => {
        const performer = { extension: `intentic.e-urzad`, digest: `0`.repeat(64) };
        const asks = asksOf(
            { list: { approvals: [action(`o`, { performer, cosign: `offered` }), action(`r`, { performer, cosign: `required` })], invalid: [] } },
            recording().presses,
        );
        expect(asks.map((ask) => ask.actions?.map((press) => [press.label, press.tone]))).toEqual([
            [
                [`Approve`, `primary`],
                [`Approve with passkey`, `secondary`],
            ],
            [[`Approve with passkey`, `primary`]],
        ]);
    });

    it(`offers no yes to a post past the limit it is held to, and says why in its place`, () => {
        const held = { limit: 280, count: `weighted` } as const;
        const long = `a`.repeat(281);
        const asks = asksOf(
            {
                list: {
                    approvals: [post(`f`, { content: long, status: `failed`, error: `Refused.` }), post(`p`, { content: long }), post(`fits`), post(`unheld`, { content: long })],
                    invalid: [],
                    postLimits: { f: held, p: held, fits: held },
                },
            },
            recording().presses,
        );
        const tooLong = `281 / 280, too long to post`;
        const hold = t(`asks.holdNote`);
        expect(asks.map((ask) => [ask.id, ask.note, ask.actions?.map((press) => press.label)])).toEqual([
            [`f`, tooLong, undefined],
            [`p`, tooLong, undefined],
            [`fits`, hold, [`Approve`]],
            [`unheld`, hold, [`Approve`]],
        ]);
    });

    it(`lets a hook set run or keeps it off, and names a record it could not read`, async () => {
        const { sent, presses } = recording();
        const asks = asksOf({ hooks: { requests: [hookSet(`h`)], ledgerUnreadable: true } }, presses);
        expect(asks.map((ask) => [ask.id, ask.facet, ask.broken === true])).toEqual([
            [`hooks:h`, `sandbox`, false],
            [`hook-ledger`, `sandbox`, true],
        ]);
        await asks[0]?.actions?.[0]?.run();
        await asks[0]?.actions?.[1]?.run();
        expect(sent).toEqual([`run h`, `off h`]);
        expect(asks[0]?.body).toBe(`PreToolUse  Bash  ./guard.sh`);
    });

    it(`names a set by what is in it: hooks, a project's MCP servers, or both`, () => {
        const server = { source: `project` as const, declaredIn: `$CLAUDE_PROJECT_DIR/.mcp.json`, event: `McpServer`, matcher: `db`, type: `stdio`, run: `node ./db.js` };
        const { hooks } = hookSet(`h`);
        const [alone, both, plain] = asksOf(
            { hooks: { requests: [hookSet(`s`, { hooks: [server] }), hookSet(`b`, { hooks: [...hooks, server] }), hookSet(`h`)] } },
            recording().presses,
        );
        expect(alone).toMatchObject({
            kind: `MCP servers`,
            title: `Let 1 project MCP server start`,
            note: `Until you say yes, turns start without it.`,
            body: `MCP server db: node ./db.js`,
        });
        expect(both).toMatchObject({
            kind: `Hooks and MCP servers`,
            title: `Let 2 hooks and MCP servers run`,
            note: `Until you say yes, turns run without these servers, and without hooks you have not approved.`,
        });
        expect(plain).toMatchObject({ kind: `Hooks`, title: `Let 1 Claude Code hook run`, note: `Until you say yes, turns run with every hook off.` });
    });

});
