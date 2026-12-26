import { fixedByOf, type Git, readCommits } from "./fixed-by.js";

/* Which commit in the workspace says it fixes an issue, and whether its remote has it. */

const sha = (char: string): string => char.repeat(40);
const record = (hash: string, subject: string, body: string): string => `${hash}\x1f${subject}\x1f${body}\x1e\n`;
const url = (hash: string): string => `https://github.com/o/r/commit/${hash}`;

test.each([
    [`fix: keep scrollback\n\nFixes #72`, [72]],
    [`Closes: #12, resolved #13 and implements #14`, [12, 13, 14]],
    [`see #72, related to #73`, []],
    [`prefix#72 fixes#73`, []],
])(`%j closes %j`, (message, closed) => {
    const found = fixedByOf(new Set([12, 13, 14, 72, 73]), [], [{ sha: sha(`a`), subject: `s`, message }], url);
    expect([...found.keys()]).toEqual(closed);
});

test(`the newest commit fixing an open issue is named, pushed when the remote's default branch has it`, async () => {
    const pushed = record(sha(`b`), `older fix`, `Fixes #72`) + record(`nonsense`, `x`, `Fixes #74`);
    const git: Git = async (_dir, args) => {
        if (args.includes(`@{upstream}`)) {
            throw new Error(`no upstream`);
        }
        return args.includes(`HEAD`) ? record(sha(`a`), `newer fix`, `fix #73, fixes #9`) + pushed : pushed;
    };
    const commits = await readCommits(git, `/w/r`);
    expect(Object.fromEntries(fixedByOf(new Set([72, 73, 74]), commits.pushed, commits.local, url))).toEqual({
        72: { sha: sha(`b`), subject: `older fix`, pushed: true, url: url(sha(`b`)) },
        73: { sha: sha(`a`), subject: `newer fix`, pushed: false },
    });
});

test(`nothing is fixed where git cannot say`, async () => {
    expect(await readCommits(() => Promise.reject(new Error(`not a repository`)), `/w/r`)).toEqual({ pushed: [], local: [] });
});
