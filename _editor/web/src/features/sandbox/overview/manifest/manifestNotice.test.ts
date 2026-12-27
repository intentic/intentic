import { STATE_DIR } from "@intentic/constants";
import type { ManifestProblemReport } from "@intentic/sandbox-contract/schemas/system";
import { manifestNotices } from "./manifestNotice";

// Pins the wording rules for manifest notices (title, impact tag, per-problem lines and repairs).

const settings = `${STATE_DIR}/config/settings.json`;
const report = (...problems: ManifestProblemReport[`problems`]): ManifestProblemReport[] => [{ path: settings, problems }];

describe(`a file the sandbox cannot read at all`, () => {
    test(`prefers the daemon's own remedy when it knows one this side could not guess`, () => {
        const [notice] = manifestNotices(
            report({
                kind: `unreadable`,
                detail: `it was written by intentic 1.233.0, newer than this sandbox (1.199.0)`,
                fix: `Update the sandbox — the file itself is probably fine.`,
            }),
        );
        expect(notice?.fix).toBe(`Update the sandbox — the file itself is probably fine.`);
        expect(notice?.lines).toEqual([{ text: `It was written by intentic 1.233.0, newer than this sandbox (1.199.0).`, repairs: [] }]);
    });
});

describe(`keys this build does not know`, () => {
    test(`offers the guess as an action, and never applies it`, () => {
        const [notice] = manifestNotices(report({ kind: `unknownKey`, detail: `skils`, suggestion: `skills` }));
        expect(notice?.lines[0]?.text).toBe(`"skils" — did you mean "skills"?`);
        expect(notice?.lines[0]?.repairs[0]).toEqual({ key: `skils`, to: `skills`, label: `Rename it`, spoken: `Rename "skils" to "skills"` });
    });

    test(`still offers removal when it has guessed, because the guess can be wrong`, () => {
        const [notice] = manifestNotices(report({ kind: `unknownKey`, detail: `skils`, suggestion: `skills` }));
        expect(notice?.lines[0]?.repairs.map((repair) => repair.label)).toEqual([`Rename it`, `Remove it`]);
    });
});

describe(`what the card refuses to do for you`, () => {
    test(`offers an agent instead of dropping an entry somebody wrote`, () => {
        const path = `${STATE_DIR}/config/roles.json`;
        const detail = `Shorts, brief: Too big: expected string to have <=200 characters.`;
        const [notice] = manifestNotices([{ path, problems: [{ kind: `invalidEntry`, detail }] }]);
        const line = notice?.lines[0];
        expect(line?.repairs).toEqual([]);
        expect(line?.agentFix).toMatchObject({
            title: `Invalid entry in ${path}`,
            repo: `root`,
            reason: detail,
            tree: `own`,
        });
        expect(line?.agentFix?.goal).toContain(`Keep every other entry unchanged.`);
        expect(line?.agentFix?.goal).toContain(`Do not delete the entry or truncate a value just to make validation pass`);
    });

    test(`will not offer to repair a file it cannot read`, () => {
        const [notice] = manifestNotices(report({ kind: `unreadable`, detail: `the file is not valid JSON` }));
        expect(notice?.lines[0]?.repairs).toEqual([]);
    });
});

test(`an ignored file outranks anything else wrong with it`, () => {
    // Can't happen today (an unparseable file has no keys to check), kept as a safeguard on the tag's precedence.
    const [notice] = manifestNotices(report({ kind: `unknownKey`, detail: `skils` }, { kind: `unreadable`, detail: `the file is not valid JSON` }));
    expect(notice?.impact).toBe(`using defaults`);
});
