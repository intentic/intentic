import { closedBy, commitsOf, fixedByOf, LOG_FORMAT, readCommits } from "./fixed-by.js";

/* Which commit in the workspace says it fixes an issue, and whether its remote has it. */

const sha = (char: string): string => char.repeat(40);
const record = (hash: string, subject: string, body: string): string => `${hash}\x1f${subject}\x1f${body}\x1e`;

describe(`closedBy`, () => {
    it(`reads the forges' closing keywords, and nothing that only mentions an issue`, () => {
        expect(closedBy(`fix: keep scrollback\n\nFixes #72`)).toEqual([72]);
        expect(closedBy(`Closes: #12, resolved #13 and implements #14`)).toEqual([12, 13, 14]);
        expect(closedBy(`see #72, related to #73`)).toEqual([]);
        expect(closedBy(`prefix#72 fixes#73`)).toEqual([]);
    });
});

describe(`commitsOf`, () => {
    it(`splits git's records and drops what is not a commit`, () => {
        const log = `${record(sha(`a`), `one`, `one\n\nFixes #1\n`)}\n${record(sha(`b`), `two`, `two`)}\n${record(`nonsense`, `x`, `y`)}`;
        expect(commitsOf(log)).toEqual([
            { sha: sha(`a`), subject: `one`, message: `one\n\nFixes #1\n` },
            { sha: sha(`b`), subject: `two`, message: `two` },
        ]);
    });
});

describe(`fixedByOf`, () => {
    const url = (hash: string): string => `https://github.com/o/r/commit/${hash}`;

    it(`names the newest commit fixing each open issue, pushed when the remote has it`, () => {
        const pushed = [{ sha: sha(`b`), subject: `older fix`, message: `Fixes #72` }];
        const local = [{ sha: sha(`a`), subject: `newer fix`, message: `fix #73` }, ...pushed];
        const found = fixedByOf(new Set([72, 73, 74]), pushed, local, url);
        expect(found.get(72)).toEqual({ sha: sha(`b`), subject: `older fix`, pushed: true, url: url(sha(`b`)) });
        expect(found.get(73)).toEqual({ sha: sha(`a`), subject: `newer fix`, pushed: false });
        expect(found.has(74)).toBe(false);
    });

    it(`ignores an issue no longer open`, () => {
        expect(fixedByOf(new Set([1]), [], [{ sha: sha(`a`), subject: `s`, message: `Fixes #2` }], url).size).toBe(0);
    });
});

describe(`readCommits`, () => {
    it(`reads the upstream branch, falls back to the remote's default, and reads nothing where git cannot say`, async () => {
        const asked: string[] = [];
        const git = async (_dir: string, args: readonly string[]): Promise<string> => {
            asked.push(args.at(-2) ?? ``);
            expect(args).toContain(LOG_FORMAT);
            if (args.includes(`@{upstream}`)) {
                throw new Error(`no upstream`);
            }
            return args.includes(`HEAD`) ? record(sha(`a`), `local`, `Fixes #1`) : record(sha(`b`), `remote`, `Fixes #2`);
        };
        const read = await readCommits(git, `/w/r`);
        expect(asked).toEqual([`@{upstream}`, `origin/HEAD`, `HEAD`]);
        expect(read.pushed.map((commit) => commit.subject)).toEqual([`remote`]);
        expect(read.local.map((commit) => commit.subject)).toEqual([`local`]);
        const none = await readCommits(async () => {
            throw new Error(`not a repository`);
        }, `/w/r`);
        expect(none).toEqual({ pushed: [], local: [] });
    });
});
