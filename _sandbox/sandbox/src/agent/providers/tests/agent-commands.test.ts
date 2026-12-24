import {
    commandListOf,
    commandsOf,
    isUnknownSlashCommand,
    localCommandText,
    publishedCommandOf,
    recordCommands,
    recordProbedCommands,
    resetCommands,
    unknownCommandName,
} from "../agent-commands.js";

beforeEach(() => {
    resetCommands();
});

const publish = (): void => {
    recordCommands("claude", [
        { name: "compact", description: "Compact the context" },
        { name: "review", description: "Review a PR", hint: "<pr>" },
        { name: "webq:webq", description: "Web pages as markdown" },
    ]);
};

// The failure this exists for: prose whose first word is one of this product's own slash-prefixed nouns. The harness
// would answer "Unknown command" and drop everything after the name. The CLI's own parse forgives leading whitespace, so
// the guard has to as well.
test.each<[string, string | undefined, boolean]>([
    ["/compact", "compact", false],
    ["  /review 4821 please", "review", false],
    ["/webq:webq read the parser docs", "webq:webq", false],
    ["/workspace view does not remember the file tree", undefined, true],
    ["  /workspace view forgets the tree", undefined, true],
    ["/agents/{id} shows the wrong branch", undefined, true],
    ["/etc/hosts is stale", undefined, true],
    ["/compct", undefined, true],
    ["/compact, but only the tool results", undefined, true],
    ["/", undefined, false],
    ["run /compact later", undefined, false],
    ["", undefined, false],
])("%p names the published command %p, and reads as an unknown one: %p", (prompt, command, unknown) => {
    publish();
    expect(publishedCommandOf("claude", prompt)).toBe(command);
    expect(isUnknownSlashCommand("claude", prompt)).toBe(unknown);
});

/* An empty list means "no turn has run since this daemon started", never "this provider has no commands". */
test("an unlearned command list stands the guard down rather than guessing", () => {
    expect(isUnknownSlashCommand("claude", "/workspace view forgets the tree")).toBe(false);
    publish();
    expect(isUnknownSlashCommand("codex", "/workspace view forgets the tree")).toBe(false);
    expect(publishedCommandOf("codex", "/compact")).toBeUndefined();
});

// A probe (model discovery) misses what a turn mounts for itself: it may say a command exists, never that one does not.
test("a probed list names commands before any turn, and never makes the guard call a name unknown", () => {
    recordProbedCommands("claude", [{ name: "code-review", description: "Review the diff" }]);
    expect(publishedCommandOf("claude", "/code-review high")).toBe("code-review");
    expect(commandsOf("claude")).toEqual([{ name: "code-review", description: "Review the diff" }]);
    expect(isUnknownSlashCommand("claude", "/webq:webq read the parser docs")).toBe(false);
    // A turn's own list takes over whole.
    publish();
    expect(publishedCommandOf("claude", "/code-review high")).toBeUndefined();
    expect(isUnknownSlashCommand("claude", "/code-review high")).toBe(true);
});

// It is the Claude Code CLI that reads the slash, whichever provider it serves; every other loop keeps its own list.
test("a turn on the Claude Code loop files its commands as Claude Code's", () => {
    expect(commandListOf("claude", "native")).toBe("claude");
    expect(commandListOf("codex", "claude-code")).toBe("claude");
    expect(commandListOf("codex", "native")).toBe("codex");
});

test("local command output is unwrapped from the tag the transcript stores it under", () => {
    expect(localCommandText("<local-command-stdout>Unknown command: /workspace</local-command-stdout>")).toBe("Unknown command: /workspace");
    expect(localCommandText("  <local-command-stdout>\nSession: 12k tokens\n</local-command-stdout>\n")).toBe("Session: 12k tokens");
    expect(localCommandText("Session: 12k tokens")).toBe("Session: 12k tokens");
});

test("only the unknown-command refusal names a command: every other output is content to show", () => {
    expect(unknownCommandName("Unknown command: /workspace")).toBe("workspace");
    expect(unknownCommandName("Unknown command: compact")).toBe("compact");
    expect(unknownCommandName("Session: 12k tokens")).toBeUndefined();
    expect(unknownCommandName("The docs say: Unknown command: /workspace")).toBeUndefined();
});
