import { UsageError, bool, flag, limit, operands, parseArgs, positional, rejectUnknownFlags, required } from "./args.js";

describe("parseArgs", () => {
    it("reads a flag and its value, however it was spelled", () => {
        expect(flag(parseArgs(["--to", "a@x.com"]), "to")).toBe("a@x.com");
        expect(flag(parseArgs(["--to=a@x.com"]), "to")).toBe("a@x.com");
        expect(flag(parseArgs(["-n", "20"]), "n")).toBe("20");
    });

    // A flag whose next token is another flag takes no value: otherwise `--json --to x` would set json="--to".
    it("does not swallow the next flag as a value", () => {
        const args = parseArgs(["--all", "--body", "hi"]);
        expect(bool(args, "all")).toBe(true);
        expect(flag(args, "body")).toBe("hi");
    });

    // Negative numbers are values, not flags: the one place the leading dash has to be looked past.
    it("takes a negative number as a value", () => {
        expect(flag(parseArgs(["--limit", "-5"]), "limit")).toBe("-5");
    });

    it("stops reading flags after --, so a subject can start with a dash", () => {
        const args = parseArgs(["mail", "send", "--", "--not-a-flag"]);
        expect(args.positional).toEqual(["mail", "send", "--not-a-flag"]);
        expect(args.flags.size).toBe(0);
    });

});

describe("what a command demands", () => {
    // Commands read their operands from 0. Handed the whole line, `gw mail read <id>` asked Gmail for message "read".
    it("hands a command only what follows its group and name, flags intact", () => {
        const args = operands(parseArgs(["mail", "read", "1a1cac244191e03f", "--json"]), 2);
        expect(positional(args, 0, "A message id")).toBe("1a1cac244191e03f");
        expect(bool(args, "json")).toBe(true);
        expect(operands(parseArgs(["mail", "search", "from:x@y.com", "is:unread"]), 2).positional.join(" ")).toBe("from:x@y.com is:unread");
    });

    // The ceiling is what keeps a stray -n from walking a whole mailbox one page at a time.
    it("caps a count at the command's ceiling and refuses a nonsense one", () => {
        expect(limit(parseArgs([]), 20)).toBe(20);
        expect(limit(parseArgs(["-n", "5"]), 20)).toBe(5);
        expect(limit(parseArgs(["-n", "100000"]), 20, 200)).toBe(200);
        expect(() => limit(parseArgs(["-n", "lots"]), 20)).toThrow(UsageError);
        expect(() => limit(parseArgs(["-n", "0"]), 20)).toThrow(UsageError);
        expect(() => required(parseArgs([]), "subject")).toThrow(UsageError);
    });
});

describe("flags gw does not know", () => {
    it("are refused before anything runs, naming the flag a typo probably meant", () => {
        expect(() => rejectUnknownFlags(parseArgs(["mail", "send", "--to", "a@x", "--attachh", "f.pdf"]))).toThrow(
            new UsageError("unknown flag --attachh; did you mean --attach? (gw <group> lists each command's flags)"),
        );
        expect(() => rejectUnknownFlags(parseArgs(["cal", "list", "--calendar", "work", "-n", "5", "--json"]))).not.toThrow();
    });

    // The list is only safe while it holds every flag a command asks for: one missing would refuse a working command.
});

describe("a flag that names a file", () => {
    // `--csv` was listed as valueless, so `--csv rows.csv` arrived as a switch plus a stray positional, and
    // `gw sheets write` answered that no data was passed.
    it("keeps its value", () => {
        const args = parseArgs(["sheets", "write", "ID", "--range", "Sheet1!A1", "--csv", "rows.csv"]);
        expect(flag(args, "csv")).toBe("rows.csv");
        expect(args.positional).toEqual(["sheets", "write", "ID"]);
    });

    it("while a switch at the end of a line leaves the id after it alone", () => {
        const args = parseArgs(["docs", "replace", "--find", "a", "--with", "b", "--case", "DOC1"]);
        expect(bool(args, "case")).toBe(true);
        expect(args.positional).toEqual(["docs", "replace", "DOC1"]);
    });
});
