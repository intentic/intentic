import { forgetAllSignInNames, forgetSignInTab, rememberSignInName, signInNameFor } from "./sign-in-steps.js";

// A two-step sign-in's user name, kept in the worker's memory per tab and site for a few minutes only.

beforeEach(() => {
    forgetAllSignInNames();
});

test("kept for its tab and site, and only for a few minutes", () => {
    rememberSignInName(3, "login.example.com", "  person@example.com ", 1_000);
    expect(signInNameFor(3, "login.example.com", 1_000 + 60_000)).toBe("person@example.com");
    expect(signInNameFor(4, "login.example.com", 1_000)).toBeUndefined();
    expect(signInNameFor(3, "other.example.com", 1_000)).toBeUndefined();
    expect(signInNameFor(3, "login.example.com", 1_000 + 5 * 60_000 + 1)).toBeUndefined();
});

test("a later step on the same tab and site replaces it; an empty or overlong one is not kept", () => {
    rememberSignInName(3, "login.example.com", "first@example.com", 0);
    rememberSignInName(3, "login.example.com", "second@example.com", 10);
    rememberSignInName(3, "login.example.com", "   ", 20);
    rememberSignInName(3, "login.example.com", "x".repeat(257), 30);
    expect(signInNameFor(3, "login.example.com", 40)).toBe("second@example.com");
});

test("a closed tab takes its names with it", () => {
    rememberSignInName(3, "a.example", "one", 0);
    rememberSignInName(3, "b.example", "two", 0);
    rememberSignInName(31, "a.example", "three", 0);
    forgetSignInTab(3);
    expect(signInNameFor(3, "a.example", 1)).toBeUndefined();
    expect(signInNameFor(3, "b.example", 1)).toBeUndefined();
    expect(signInNameFor(31, "a.example", 1)).toBe("three");
});
