import { normaliseCommand } from "./command-normalise.js";

// What a shell reads each command as, once its quoting is gone. command-classes.test.ts holds what the classifier makes
// of it, and how a mark lands back on the text as typed.
test.each([
    [String.raw`r\m -rf ~`, "rm -rf ~"],
    ["r''m -rf ~", "rm -rf ~"],
    ['$"rm" -rf ~', "rm -rf ~"],
    [String.raw`$'\x72m' -rf ~`, "rm -rf ~"],
    [String.raw`$'\162m' -rf ~`, "rm -rf ~"],
    ["rm$IFS-rf$IFS~", "rm -rf ~"],
    ["r\\\nm -rf ~", "rm -rf ~"],
    // An argument with whitespace stays one argument, its inside read as the nested shell would.
    [`bash -c "r''m -rf ~"`, `bash -c "rm -rf ~"`],
    [`sh -c 'g""it push --force'`, `sh -c 'git push --force'`],
    // Inside quotes a backslash is only an escape where bash says so, so a quoted regex keeps its own.
    [String.raw`rg '\.env' src`, String.raw`rg \.env src`],
    [String.raw`grep "\.npmrc" .`, String.raw`grep \.npmrc .`],
    [String.raw`echo "\$HOME"`, "echo $HOME"],
])("%j reads as %j", (command, expected) => {
    expect(normaliseCommand(command)?.text).toBe(expected);
});

test.each(["ls -la", `ls -la "my dir"`, `echo "rm -rf`, "echo $IFSX"])("%j has nothing to strip", (command) => {
    expect(normaliseCommand(command)).toBeUndefined();
});
