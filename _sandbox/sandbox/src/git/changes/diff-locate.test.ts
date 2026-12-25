import { DiffLocateError, parseDiffSourceQuery } from "./diff-locate.js";

const parse = (pairs: Record<string, string>) => parseDiffSourceQuery(new URLSearchParams(pairs));

test("a missing or wrong field is refused by name, and a sha that is not hex before it reaches git's rev-spec parser", () => {
    expect(parse({ source: "commit", repo: "root", sha: "deadbeef", path: "x.pdf", which: "before" })).toEqual({ source: "commit", repo: "root", sha: "deadbeef", path: "x.pdf" });
    expect(() => parse({ source: "working", repo: "root", side: "sideways", path: "a" })).toThrow(/side/);
    expect(() => parse({ source: "working", repo: "root", path: "a" })).toThrow(DiffLocateError);
    expect(() => parse({ source: "elsewhere", path: "a" })).toThrow(DiffLocateError);
    for (const sha of ["--output=/tmp/x", "HEAD..main", "abc"]) {
        expect(() => parse({ source: "commit", repo: "root", sha, path: "a" })).toThrow(DiffLocateError);
    }
});
