import { failureWords } from "../failure-words.js";

test("a message keeps the words every computer shares and stars what may be somebody's", () => {
    expect(failureWords("ENOENT: no such file or directory, open '/work/acme-payroll/salaries.csv'")).toBe("ENOENT no such file or directory open *");
    expect(failureWords("Command failed: git commit -m 'Fire Bob on Monday'\nfatal: not a git repository")).toBe("command failed git commit * on * fatal not a git repository");
    expect(failureWords("request to https://hooks.acme.example/t/9f8e7d?key=s3cret failed with status 502")).toBe("request to * failed with status 502");
    expect(failureWords("TypeError: Cannot read properties of undefined (reading 'customerEmail')")).toBe("TypeError cannot read * of undefined reading *");
});

test("one failure on two computers reads the same", () => {
    const said = (home: string, pid: number): string | undefined => failureWords(`the runtime at ${home}/bin/claude (pid ${pid}) exited with code 137`);
    expect(said("/home/ada", 48_213)).toBe(said("/Users/grace/Library", 90_017));
    expect(said("/home/ada", 48_213)).toBe("the runtime at * exited with code 137");
});

test("a word is let through only whole: no part of a path, an address or a joined name is read", () => {
    for (const theirs of ["/work/error/failed", "error@failed.example", "failed-request-for-bob", "user=root", "secret_token", "4111111111111111"]) {
        expect(failureWords(`died ${theirs}`)).toBe("died *");
    }
});

test("a message with nothing known left says nothing, and a long one is cut", () => {
    expect(failureWords("")).toBeUndefined();
    expect(failureWords("Zażółć gęślą jaźń")).toBeUndefined();
    expect(failureWords("the process died ".repeat(100))?.length).toBeLessThanOrEqual(200);
});
