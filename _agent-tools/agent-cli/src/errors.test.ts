import { buildApplication, buildCommand, buildRouteMap, type CommandContext } from "@stricli/core";
import { helpCommand, shellWord, stricliFailure } from "./errors.js";
import { countParser } from "./flags.js";
import { captureCli } from "./testing.js";

const app = buildApplication(
    buildRouteMap({
        routes: {
            fetch: buildCommand({
                docs: { brief: "takes one url and a budget" },
                parameters: {
                    flags: { budget: { kind: "parsed", parse: countParser, default: "10", brief: "budget" } },
                    positional: { kind: "tuple", parameters: [{ parse: String, brief: "url", placeholder: "url" }] },
                },
                func(this: CommandContext, flags: { readonly budget: number }, url: string) {
                    this.process.stdout.write(`fetched ${url} within ${flags.budget}\n`);
                },
            }),
            gitAttributes: buildCommand({
                docs: { brief: "takes nothing" },
                parameters: { positional: { kind: "tuple", parameters: [] } },
                func(this: CommandContext) {
                    throw new Error("the attributes went missing");
                },
            }),
        },
        docs: { brief: "fixture" },
    }),
    { name: "fixture", scanner: { caseStyle: "allow-kebab-for-camel" }, determineExitCode: () => 2 },
);

test("a path or URL is quoted when the shell would split or expand it", () => {
    expect(shellWord("/work/docs/plan.docx")).toBe("/work/docs/plan.docx");
    expect(shellWord("https://x.dev/?a=1&b=2")).toBe("'https://x.dev/?a=1&b=2'");
    expect(shellWord("it's")).toBe("'it'\\''s'");
});

// These match stricli's own English text, so a version of it that words a refusal another way fails here.
test.each([
    { argv: ["fetch", "x", "--budgt", "5"], error: "usage: No flag registered for --budgt, did you mean --budget?", next: "fixture fetch --help" },
    {
        argv: ["fetch", "x", "--budget", "-5"],
        error: 'usage: Failed to parse "-5" for budget: expected a non-negative number, got "-5"',
        next: "fixture fetch --help",
    },
    {
        argv: ["fetch", "x", "--budget", "Infinity"],
        error: 'usage: Failed to parse "Infinity" for budget: expected a non-negative number, got "Infinity"',
        next: "fixture fetch --help",
    },
    { argv: ["fetsh"], error: "usage: No command registered for `fetsh`, did you mean `fetch`?", next: "fixture --help" },
    {
        argv: ["git-attributes"],
        error: "internal: Error: the attributes went missing",
        next: "this is fixture's own failure, not an empty answer: report it with the command that was run",
    },
])("stricli's error for $argv becomes one error line, one next step and exit code 2", async ({ argv, error, next }) => {
    const outcome = await captureCli(app, argv);
    expect(outcome).toEqual({ out: "", err: `fixture: error: ${error}\nfixture: next: ${next}\n`, exitCode: 2 });
});

test("terminal colour is stripped, and text that is not stricli's passes through untouched", () => {
    expect(stricliFailure("fixture", "\u001B[1m\u001B[31mExpected argument for url\u001B[39m\u001B[22m\n", "fixture --help")).toBe(
        "fixture: error: usage: Expected argument for url\nfixture: next: fixture --help\n",
    );
    expect(stricliFailure("fixture", "Could not detect the document format\n", "fixture --help")).toBeUndefined();
});

test("the help named is the verb's own, kebab spelling included, and the tool's for anything else", () => {
    expect(helpCommand("fixture", app, ["git-attributes", "x"])).toBe("fixture git-attributes --help");
    expect(helpCommand("fixture", app, ["notes.docx", "--nope"])).toBe("fixture --help");
    expect(helpCommand("fixture", app, [])).toBe("fixture --help");
});
