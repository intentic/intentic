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
    test(`will not drop an entry somebody wrote`, () => {
        const [notice] = manifestNotices(report({ kind: `invalidEntry`, detail: `capability 3 has no id` }));
        expect(notice?.lines[0]?.repairs).toEqual([]);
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
