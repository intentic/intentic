import { charSpans, hitOf } from "./snippet.js";
import { normalized } from "./walk.js";

// How what rg says becomes what a page shows: its byte offsets as characters, its paths as the contract speaks them.

test("rg's byte offsets become character offsets, one past the line clamped to its end", () => {
    expect(charSpans("Crème brûlée", [{ start: 7, end: 15 }])).toEqual([{ start: 6, end: 12 }]);
    expect(charSpans("a😀b", [{ start: 5, end: 6 }])).toEqual([{ start: 3, end: 4 }]);
    expect(charSpans("abc", [{ start: 1, end: 9 }])).toEqual([{ start: 1, end: 3 }]);
});

test("a match of nothing marks no text", () => {
    expect(hitOf(3, "aab", [{ start: 0, end: 2 }, { start: 3, end: 3 }])).toEqual({ line: 3, text: "aab", spans: [{ start: 0, end: 2 }], tags: [{ kind: "text" }] });
});

// rg.exe's JSON keeps Windows' own separator, whatever --path-separator asks.
test("every path rg prints is spoken with forward slashes, relative to the root", () => {
    expect(normalized("./_apps\\web\\src\\main.ts", "win32")).toBe("_apps/web/src/main.ts");
    expect(normalized("./src/app.ts", "win32")).toBe("src/app.ts");
    // Elsewhere a backslash is a character a name may hold.
    expect(normalized("./odd\\name.txt", "linux")).toBe("odd\\name.txt");
});
