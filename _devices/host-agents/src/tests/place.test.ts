import { findOnPath, parseEnvironment, parseWslProbe, windowsStart } from "../place.js";

// What a place is built on: the environment a login shell printed, where a program is on a PATH, and how Windows starts it.

describe(`parseEnvironment`, () => {
    it(`reads the variables printed after the mark, whatever the shell's profile said before it`, () => {
        const said = `Welcome back!\nfortune: be kind\n__INTENTIC_ENV__PATH=/home/ada/.local/bin:/usr/bin\0HOME=/home/ada\0NOTE=a=b\nsecond line\0`;
        expect(parseEnvironment(said)).toEqual({ PATH: `/home/ada/.local/bin:/usr/bin`, HOME: `/home/ada`, NOTE: `a=b\nsecond line` });
    });

    it(`answers nothing for a shell that never got as far as the mark`, () => {
        expect(parseEnvironment(`zsh: command not found: env`)).toBeUndefined();
        expect(parseEnvironment(`__INTENTIC_ENV__`)).toBeUndefined();
    });
});

describe(`findOnPath`, () => {
    const there =
        (...files: string[]) =>
        (file: string): boolean =>
            files.includes(file.replaceAll(`\\`, `/`));

    it(`finds a program in the first folder of the PATH that holds it`, () => {
        expect(findOnPath(`node`, `/usr/local/bin:/usr/bin`, `linux`, there(`/usr/bin/node`, `/opt/node`))?.replaceAll(`\\`, `/`)).toBe(`/usr/bin/node`);
        expect(findOnPath(`codex-acp`, `/usr/local/bin::/usr/bin`, `linux`, there())).toBeUndefined();
    });

    it(`tries Windows' own extensions for a program named without one`, () => {
        const found = findOnPath(`npm`, `C:/Tools;C:/Node`, `win32`, there(`C:/Node/npm.cmd`));
        expect(found?.replaceAll(`\\`, `/`)).toBe(`C:/Node/npm.cmd`);
        expect(findOnPath(`node.exe`, `C:/Node`, `win32`, there(`C:/Node/node.exe`))?.replaceAll(`\\`, `/`)).toBe(`C:/Node/node.exe`);
    });
});

// Each line below was run on Windows 11 by Bun, and the script printed the very arguments it was given (2027-01-01).
describe(`windowsStart`, () => {
    const line = (...argv: string[]): string | undefined => windowsStart(argv, `cmd.exe`).args.at(-1);

    it(`keeps the path of a script whole when a folder on it has a space`, () => {
        expect(windowsStart([`C:\\Users\\Ada Lovelace\\npm\\gemini.cmd`, `--acp`], `cmd.exe`)).toEqual({
            command: `cmd.exe`,
            args: [`/e:ON`, `/v:OFF`, `/d`, `/s`, `/c`, `""C:\\Users\\Ada Lovelace\\npm\\gemini.cmd" --acp"`],
            verbatim: true,
        });
    });

    it(`gives a script its arguments as they are, and cmd.exe none of them to act on`, () => {
        expect(line(`a.cmd`, `a b`, ``, `a&b`, `^c`)).toBe(`""a.cmd" "a b" "" "a&b" "^c""`);
        expect(line(`a.cmd`, `say "hi"`, `a\\"b`, `tail\\`, `50%PATH%`)).toBe(`""a.cmd" "say ""hi""" "a\\\\""b" "tail\\\\" "50%%cd:~,%PATH%%cd:~,%""`);
        expect(() => windowsStart([`a.cmd`, `a\nb`])).toThrow(`line break`);
    });

    it(`starts any other program itself`, () => {
        expect(windowsStart([`C:\\Program Files\\nodejs\\node.exe`, `a b`])).toEqual({ command: `C:\\Program Files\\nodejs\\node.exe`, args: [`a b`], verbatim: false });
    });
});

describe(`parseWslProbe`, () => {
    it(`reads NUL-delimited executable paths and file flags while dropping builtins and Windows drives`, () => {
        const output = [`/usr/bin/node\n`, `/mnt/c/Program Files/nodejs/npm\n`, `echo\n`, ``, `1`, ``, `1`, ``].join(`\0`);
        const parsed = parseWslProbe(output, [`node`, `npm`, `echo`, `missing`], [`/home/ada/.fetched`, `/home/ada/absent`, `/home/ada/entry.js`]);
        expect([...parsed.bins]).toEqual([
            [`node`, `/usr/bin/node`],
            [`npm`, undefined],
            [`echo`, undefined],
            [`missing`, undefined],
        ]);
        expect([...parsed.files]).toEqual([
            [`/home/ada/.fetched`, true],
            [`/home/ada/absent`, false],
            [`/home/ada/entry.js`, true],
        ]);
    });
});
