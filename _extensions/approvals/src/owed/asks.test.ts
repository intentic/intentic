import type { ActionApprovalSummary, ApprovalUpsert, HookRequest, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { asksOf, scopeOfAsk, type AskPresses } from "./asks";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { owedBadge } from "./owed";

// What the queue hands the host's Asks page: one ask per decision the badge counts, each with the presses the board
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
        openBrowsers: () => void sent.push(`browsers`),
        letHooksRun: async (digest) => void sent.push(`run ${digest}`),
        keepHooksOff: async (digest) => void sent.push(`off ${digest}`),
    };
    return { sent, presses };
};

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

    it(`says a post as it will go out, and where it goes`, () => {
        const [ask] = asksOf(
            { list: { approvals: [post(`a`, { content: `Line one\nLine two`, actsAs: `acme` })], invalid: [] } },
            recording().presses,
        );
        expect(ask).toMatchObject({
            kind: `Post`,
            title: `Line one`,
            context: `Discord · as acme`,
            body: `Line one\nLine two`,
            bodyFormat: `text`,
            icon: `send`,
        });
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

    it(`asks nothing when nothing is owed, or nothing was read yet`, () => {
        expect(
            asksOf({ list: { approvals: [post(`a`, { status: `approved` })], invalid: [] }, hooks: { requests: [] } }, recording().presses),
        ).toEqual([]);
        expect(asksOf(undefined, recording().presses)).toEqual([]);
    });

    it(`opens the board on the slice an ask belongs to`, () => {
        const snapshot = { list: { approvals: [post(`a`), action(`c`)], invalid: [] } };
        expect([`a`, `c`, `hooks:h`, `hook-ledger`, `invalid`].map((id) => scopeOfAsk(snapshot, id))).toEqual([
            `discord`,
            `actions`,
            `hooks`,
            `hooks`,
            undefined,
        ]);
    });
});
