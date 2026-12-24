import { detailOf } from "./calls.js";

// What of a call is read back to the person: where, which file, whose account; never an address's query, a ticket, a
// script's source or what was typed.

test("a call's one detail is where it went or what it was about, and none of what it carried", () => {
    expect(detailOf("open", { url: "https://github.com/intentic/x?token=abc#y" })).toBe("github.com/intentic/x");
    expect(detailOf("save_media", { url: "https://a.test/f/1.png?sig=abc" })).toBe("a.test/f/1.png");
    expect(detailOf("save_media", { url: "blob:https://a.test/0d9c" })).toBe("");
    expect(detailOf("upload_file", { ref: "e3", path: "/shelf/chrome/frame.png", ticket: "tkt" })).toBe("frame.png");
    expect(detailOf("script_install", { source: "// ==UserScript==\n// @name  PR sizes\n// ==/UserScript==\nsteal()" })).toBe("PR sizes");
    expect(detailOf("select_option", { ref: "e1", values: ["Red", "Blue"] })).toBe("Red, Blue");
    expect(detailOf("fill", { ref: "e1", text: "my secret" })).toBe("");
    expect(detailOf("type_ticket", { ticket: "tkt" })).toBe("");
    expect(detailOf("nothing_known", { anything: 1 })).toBe("");
});

// Over these blanks a pattern that backtracks takes longer than the test's own timeout.
test("long runs of blanks in a script do not stall reading its name", () => {
    expect(detailOf("script_install", { source: `//@name a${"\t".repeat(200_000)}b` })).toStartWith("a");
    expect(detailOf("script_install", { source: "\n".repeat(200_000) })).toBe("");
});
