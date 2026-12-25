import { terminalLine, terminalProgram } from "./acp-terminal.js";

// F05: Devin sends its whole command line as `command`; quoted as one word, every command it ran exited 127.
test.each([
    [{ command: "cd /work/site && pnpm typecheck", args: [] }, "cd /work/site && pnpm typecheck", "cd /work/site && pnpm typecheck"],
    [{ command: "git", args: ["commit", "-m", "two words"] }, "git commit -m 'two words'", "git commit -m two words"],
    [{ command: "bash", args: ["script.sh"] }, "bash script.sh", "bash script.sh"],
    // A shell's script is the command the rulebook reads.
    [{ command: "/bin/sh", args: ["-lc", "rm -rf build"] }, "/bin/sh -lc 'rm -rf build'", "rm -rf build"],
])("%j runs as %s and is judged as %s", (create, line, program) => {
    expect(terminalLine(create)).toBe(line);
    expect(terminalProgram(create)).toBe(program);
});
