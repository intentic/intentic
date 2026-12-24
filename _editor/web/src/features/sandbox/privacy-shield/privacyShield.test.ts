import {
    DEFAULT_PRIVACY_SHIELD,
    PRIVACY_ALLOW_MAX,
    type PrivacyLedgerEntry,
    type PrivacyProvider,
    type PrivacyShieldPolicy,
} from "@intentic/sandbox-contract/schemas/privacy";
import {
    ALLOW_VALUE_MAX,
    activityFindings,
    allowAdding,
    allowEdited,
    allowMarked,
    excerptParts,
    providerReceives,
    providerTrusted,
    withTrusted,
} from "./privacyShield";

// Read off the contract rather than written out, so a changed default cannot drift from what these tests assume.
const policy = (fields: Partial<PrivacyShieldPolicy> = {}): PrivacyShieldPolicy => ({ ...DEFAULT_PRIVACY_SHIELD, ...fields });

describe(`withTrusted`, () => {
    it(`adds and removes one provider, leaving the rest of the policy as it was`, () => {
        const before = policy({ mode: `on`, trusted: [`claude`] });
        const added = withTrusted(before, `codex`, true);
        expect(added).toEqual({ ...before, trusted: [`claude`, `codex`] });
        expect(withTrusted(added, `claude`, false)).toEqual({ ...before, trusted: [`codex`] });
        // The route replaces the policy whole, so the one on screen must not be the one changed.
        expect(before.trusted).toEqual([`claude`]);
    });

    // A trusted endpoint the provider list no longer names is still the owner's choice; toggling a neighbour keeps it.
    it(`keeps a trusted id no provider row names when another is toggled`, () => {
        expect(withTrusted(policy({ trusted: [`endpoint/gone`] }), `claude`, true).trusted).toEqual([`endpoint/gone`, `claude`]);
    });
});

describe(`providerTrusted`, () => {
    const provider = { id: `ollama`, label: `Ollama`, shieldable: true, local: false };

    // The gateway never masks for a model on this machine, so the panel must not offer to distrust one.
    it(`trusts a local model whatever the list says`, () => {
        expect(providerTrusted({ ...provider, local: true }, policy())).toBe(true);
    });
});

describe(`the allow list`, () => {
    // A pasted list with one value the contract would refuse lands not at all, rather than as the half before it.
    it(`refuses an addition whole when a value or the list is too long`, () => {
        const long = `x`.repeat(ALLOW_VALUE_MAX + 1);
        expect(allowAdding([`Acme`], `Intentic\n${long}`)).toEqual({ kind: `refused`, problem: { kind: `tooLong`, value: long } });
        const full = Array.from({ length: PRIVACY_ALLOW_MAX }, (_, index) => `value ${index}`);
        expect(allowAdding(full, `one more`)).toEqual({ kind: `refused`, problem: { kind: `tooMany`, count: PRIVACY_ALLOW_MAX + 1 } });
        expect(allowAdding(full, `value 3`).kind).toBe(`added`);
    });

    it(`edits a value in place, removes it when emptied, and merges it into one already listed`, () => {
        expect(allowEdited([`Acme`, `Intentc`, `Zeta`], `Intentc`, ` Intentic `)).toEqual({ kind: `edited`, allow: [`Acme`, `Intentic`, `Zeta`] });
        expect(allowEdited([`Acme`, `Zeta`], `Acme`, ``)).toEqual({ kind: `edited`, allow: [`Zeta`] });
        expect(allowEdited([`Acme`, `Zeta`], `Zeta`, `ACME`)).toEqual({ kind: `edited`, allow: [`Acme`] });
        expect(allowEdited([`Acme`], `Acme`, `ACME`)).toEqual({ kind: `edited`, allow: [`ACME`] });
        expect(allowEdited([`Acme`], `Acme`, `x`.repeat(ALLOW_VALUE_MAX + 1)).kind).toBe(`refused`);
    });

    it(`lights the part of a value the query matched, read the way the list is narrowed`, () => {
        expect(allowMarked(`build.Acme-Labs.dev`, `ACME-LABS`)).toEqual([
            { text: `build.`, hit: false },
            { text: `Acme-Labs`, hit: true },
            { text: `.dev`, hit: false },
        ]);
        expect(allowMarked(`Acme  Labs`, ` acme l `)).toEqual([
            { text: `Acme  L`, hit: true },
            { text: `abs`, hit: false },
        ]);
        expect(allowMarked(`Acme`, `acme`)).toEqual([{ text: `Acme`, hit: true }]);
    });

    it(`draws a value whole and unlit when there is no query, no match, or no way to line the match up`, () => {
        expect(allowMarked(`Acme`, `  `)).toEqual([{ text: `Acme`, hit: false }]);
        expect(allowMarked(`Acme`, `zeta`)).toEqual([{ text: `Acme`, hit: false }]);
        expect(allowMarked(`Jose\u0301`, `jos\u00e9`)).toEqual([{ text: `Jose\u0301`, hit: false }]);
    });
});

// A token as the daemon writes one, built rather than spelled so it reads as the shape it is.
const token = (label: string, index: number): string => `\u27e6${label}_${index}\u27e7`;

// One logged request, nothing found unless the test says otherwise.
const entry = (fields: Partial<PrivacyLedgerEntry> & Pick<PrivacyLedgerEntry, `at`>): PrivacyLedgerEntry => ({
    provider: `claude`,
    trusted: false,
    action: `masked`,
    counts: {},
    images: 0,
    documents: 0,
    protocol: `anthropic`,
    ...fields,
});

const PERSON = token(`PERSON`, 3);
const EMAIL = token(`EMAIL`, 1);

describe(`activityFindings`, () => {
    it(`counts repeated tokens across interleaved request rows without changing their newest metadata or the log`, () => {
        const newest = { token: PERSON, class: `person-name`, excerpt: `to ${PERSON} today` } as const;
        const entries = [
            entry({ at: `2026-10-05T12:04:00Z`, action: `refused` }),
            entry({ at: `2026-10-05T12:03:00Z`, replacements: [newest] }),
            entry({ at: `2026-10-05T12:02:00Z`, documents: 1 }),
            entry({
                at: `2026-10-05T12:01:00Z`,
                replacements: [
                    { token: EMAIL, class: `email`, excerpt: EMAIL },
                    { token: PERSON, class: `person-name`, excerpt: PERSON },
                ],
            }),
            entry({ at: `2026-10-05T12:00:00Z`, provider: `codex`, trusted: true, action: `watched`, replacements: [newest] }),
        ];
        const before = structuredClone(entries);
        const findings = activityFindings(entries);
        expect(
            findings.map((finding) =>
                finding.kind === `value`
                    ? [finding.kind, finding.replacement.token, finding.requests]
                    : [finding.kind, finding.images, finding.documents],
            ),
        ).toEqual([
            [`request`, 0, 0],
            [`value`, PERSON, 3],
            [`request`, 0, 1],
            [`value`, EMAIL, 1],
        ]);
        expect(findings[1]).toEqual({
            kind: `value`,
            key: `value-${PERSON}`,
            at: Date.parse(`2026-10-05T12:03:00Z`),
            provider: `claude`,
            trusted: false,
            action: `masked`,
            replacement: newest,
            requests: 3,
        });
        expect(entries).toEqual(before);
    });

    it(`gives a refused request, images or documents no value speaks for, and counts alone a row of their own`, () => {
        const findings = activityFindings([
            entry({ at: `2026-10-05T12:04:00Z`, action: `refused`, detail: `unrecognised request /v1/files` }),
            // The value read off the image is the image's row.
            entry({ at: `2026-10-05T12:03:00Z`, images: 1, replacements: [{ token: PERSON, class: `person-name`, excerpt: PERSON, image: true }] }),
            // Held back unread: nothing but the count says it happened.
            entry({ at: `2026-10-05T12:02:00Z`, images: 1 }),
            // Written before tokens were kept: the counts are all it has.
            entry({ at: `2026-10-05T12:01:00Z`, counts: { "national-id": 1 } }),
            entry({ at: `2026-10-05T12:00:00Z` }),
        ]);
        expect(findings.map((finding) => [finding.kind, finding.kind === `request` ? finding.found.total : finding.replacement.token])).toEqual([
            [`request`, 0],
            [`value`, PERSON],
            [`request`, 0],
            [`request`, 1],
        ]);
        expect(findings[0]).toMatchObject({ action: `refused`, detail: `unrecognised request /v1/files` });
        expect(findings[2]).toMatchObject({ images: 1 });
    });
});

describe(`excerptParts`, () => {
    it(`cuts an excerpt at every token, in either spelling, and marks the row's own`, () => {
        // The spelling a model rewrites the brackets into, built so it stays the shape it is.
        const loose = `[[${`EMAIL`}_1]]`;
        expect(excerptParts(`…ask ${PERSON} or ${loose} today`, PERSON)).toEqual([
            { text: `…ask `, token: false, own: false },
            { text: PERSON, token: true, own: true },
            { text: ` or `, token: false, own: false },
            { text: loose, token: true, own: false },
            { text: ` today`, token: false, own: false },
        ]);
        expect(excerptParts(`no tokens here`, PERSON)).toEqual([{ text: `no tokens here`, token: false, own: false }]);
    });
});

const provider = (fields: Partial<PrivacyProvider> & Pick<PrivacyProvider, `id`>): PrivacyProvider => ({
    label: fields.id,
    shieldable: true,
    local: false,
    ...fields,
});

describe(`providerReceives`, () => {
    it(`says what each provider is sent under the policy in force`, () => {
        const on = policy({ mode: `on`, trusted: [`codex`] });
        const watching = policy({ mode: `watch` });
        expect(providerReceives(provider({ id: `claude` }), on)).toBe(`tokens`);
        expect(providerReceives(provider({ id: `codex` }), on)).toBe(`values`);
        // Read through its hooks, Cursor gets tokens like any provider the gateway covers.
        expect(providerReceives(provider({ id: `cursor` }), on)).toBe(`tokens`);
        expect(providerReceives(provider({ id: `pi`, shieldable: false }), on)).toBe(`refused`);
        expect(providerReceives(provider({ id: `endpoint/qwen`, local: true }), on)).toBe(`local`);
        expect(providerReceives(provider({ id: `claude` }), watching)).toBe(`watched`);
        // A runtime the shield can't read at all is neither masked nor watched: it runs as it is.
        expect(providerReceives(provider({ id: `pi`, shieldable: false }), watching)).toBe(`values`);
    });
});
