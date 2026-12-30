import "@intentic/testing/dom";
import { detectPasswordForm, detectUsernameStep, isContinueLike, siteNameForCapture } from "./password-heuristics.js";

beforeEach(() => {
    // jsdom lays out nothing, and a field without a box is not one the person sees.
    Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
});

const show = (html: string): void => {
    document.body.innerHTML = html;
};

test.each([
    [
        "a login",
        `<form><input type="email" id="user" autocomplete="username" /><input type="password" id="saved" autocomplete="current-password" /></form>`,
        "login",
    ],
    ["a sign-up", `<input id="user" name="user" /><input type="password" id="saved" autocomplete="new-password" /><input type="password" autocomplete="new-password" />`, "signup"],
    ["a sign-up that names nothing", `<input id="user" name="account" /><input type="password" /><input type="password" id="saved" />`, "signup"],
    // The new password is the one to keep, not the old one typed above it.
    [
        "a change of password",
        `<input id="user" type="email" /><input type="password" autocomplete="current-password" /><input type="password" id="saved" autocomplete="new-password" />`,
        "change",
    ],
    ["a newsletter box above", `<p><input type="email" name="newsletter" /></p><p><input id="user" name="login" /></p><p><input type="password" id="saved" /></p>`, "login"],
])("%s is read with its user name and the password to keep", (_, html, kind) => {
    show(html);
    const form = detectPasswordForm(document);
    expect([form?.kind, form?.username?.id, form?.capturePassword.id]).toEqual([kind, "user", "saved"]);
});

test("a one-time code or a card number is no password", () => {
    show(`<input type="password" autocomplete="one-time-code" value="123456" /><input type="password" name="cvc" /><label>Card <input type="password" /></label>`);
    expect(detectPasswordForm(document)).toBeUndefined();
});

test("a sign-in is named as its site names itself, never as the page that asked for it", () => {
    document.head.innerHTML = `<title>Sign in to GitHub · GitHub</title><meta name="application-name" content=" GitHub ">`;
    expect(siteNameForCapture()).toBe("GitHub");
    document.head.innerHTML = `<title>Log in | Shop</title><meta property="og:site_name" content="">`;
    expect(siteNameForCapture()).toBeUndefined();
});

describe("a sign-in in two steps", () => {
    test.each([
        ["Google", `<input type="email" id="user" name="identifier" autocomplete="username webauthn" value="p@example.com" /><button type="button" id="on">Next</button>`],
        ["Microsoft", `<form><input type="email" id="user" name="loginfmt" value="p@example.com" /><input type="submit" id="on" value="Next" /></form>`],
        ["a button that is a div", `<input id="user" name="login" value="p" /><div role="button" id="on">Continue</div>`],
    ])("the first step is seen: %s", (_, html) => {
        show(html);
        expect(detectUsernameStep(document)?.id).toBe("user");
        expect(isContinueLike(document.getElementById("on")!)).toBe(true);
    });

    test.each([
        ["a password field shows", `<input type="email" value="p@example.com" /><input type="password" />`],
        ["the user name is empty", `<input type="email" autocomplete="username" value="" />`],
        ["it is a search box or a one-time code", `<input type="search" name="q" value="shoes" /><input autocomplete="one-time-code" name="email-code" value="123456" />`],
    ])("it is no first step when %s", (_, html) => {
        show(html);
        expect(detectUsernameStep(document)).toBeUndefined();
    });

    test("the field in focus wins when there are several", () => {
        show(`<input type="email" value="first@example.com" /><input type="email" id="b" value="second@example.com" />`);
        document.getElementById("b")?.focus();
        expect(detectUsernameStep(document)?.id).toBe("b");
    });

    test("a button that says nothing of moving on is not a continue", () => {
        show(`<button type="button">Forgot email?</button>`);
        expect(isContinueLike(document.querySelector("button")!)).toBe(false);
    });
});
