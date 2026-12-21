import "@intentic/testing/dom";
import {
    classifyPasswordFields,
    detectPasswordForm,
    detectUsernameStep,
    findUsernameNear,
    isContinueLike,
    isPasswordInput,
    shouldSkipField,
} from "./password-heuristics.js";

beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({
        width: 100,
        height: 20,
        top: 0,
        left: 0,
        right: 100,
        bottom: 20,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    });
    document.body.innerHTML = "";
});

test("login form picks the username field before the password", () => {
    document.body.innerHTML = `
        <form>
            <input type="email" name="login" autocomplete="username" value="radarsu" />
            <input type="password" name="pass" autocomplete="current-password" value="secret" />
        </form>`;
    const form = detectPasswordForm(document);
    expect(form?.kind).toBe("login");
    expect(form?.username?.name).toBe("login");
    expect(form?.capturePassword.value).toBe("secret");
});

test("sign-up with two password fields is classified as signup", () => {
    document.body.innerHTML = `
        <input name="user" />
        <input type="password" autocomplete="new-password" />
        <input type="password" autocomplete="new-password" />`;
    expect(classifyPasswordFields(Array.from(document.querySelectorAll("input[type=password]")) as HTMLInputElement[])).toBe("signup");
});

test("change-password captures the new password field", () => {
    document.body.innerHTML = `
        <input type="password" autocomplete="current-password" value="old" />
        <input type="password" autocomplete="new-password" value="new-one" />`;
    const form = detectPasswordForm(document);
    expect(form?.kind).toBe("change");
    expect(form?.capturePassword.getAttribute("autocomplete")).toBe("new-password");
    expect(form?.capturePassword.value).toBe("new-one");
});

test("one-time-code and card fields are skipped", () => {
    document.body.innerHTML = `
        <input autocomplete="one-time-code" value="123456" />
        <input autocomplete="cc-number" name="card" />
        <input type="password" value="keep" />`;
    const otp = document.querySelector("input[autocomplete=one-time-code]") as HTMLInputElement;
    const card = document.querySelector("input[name=card]") as HTMLInputElement;
    expect(shouldSkipField(otp)).toBe(true);
    expect(shouldSkipField(card)).toBe(true);
    expect(isPasswordInput(document.querySelector('input[type="password"]') as HTMLInputElement)).toBe(true);
});

test("username heuristics match email and name patterns", () => {
    document.body.innerHTML = `<input id="u" name="account" /><input type="password" id="p" />`;
    const pass = document.getElementById("p") as HTMLInputElement;
    const user = findUsernameNear(pass, document);
    expect(user?.id).toBe("u");
});

describe("a sign-in in two steps", () => {
    test("Google's first step: an e-mail filled in, autocomplete `username webauthn`, no password field yet", () => {
        document.body.innerHTML = `
            <div>
                <input type="email" id="identifierId" name="identifier" autocomplete="username webauthn" value="person@example.com" />
                <button type="button">Next</button>
            </div>`;
        expect(detectUsernameStep(document)?.id).toBe("identifierId");
        expect(isContinueLike(document.querySelector("button") as HTMLButtonElement)).toBe(true);
    });

    test("Microsoft's first step: a submit input that says Next", () => {
        document.body.innerHTML = `
            <form>
                <input type="email" name="loginfmt" autocomplete="username" value="person@example.com" />
                <input type="submit" id="idSIButton9" value="Next" />
            </form>`;
        expect(detectUsernameStep(document)?.name).toBe("loginfmt");
        expect(isContinueLike(document.getElementById("idSIButton9") as HTMLInputElement)).toBe(true);
    });

    test("no first step once a password field shows, or while the user name is empty", () => {
        document.body.innerHTML = `<input type="email" autocomplete="username" value="person@example.com" /><input type="password" />`;
        expect(detectUsernameStep(document)).toBeUndefined();
        document.body.innerHTML = `<input type="email" autocomplete="username" value="" />`;
        expect(detectUsernameStep(document)).toBeUndefined();
    });

    test("a search box or a one-time code is no user name", () => {
        document.body.innerHTML = `<input type="search" name="q" value="shoes" /><input autocomplete="one-time-code" name="email-code" value="123456" />`;
        expect(detectUsernameStep(document)).toBeUndefined();
    });

    test("the field in focus wins when there are several", () => {
        document.body.innerHTML = `<input type="email" id="a" value="first@example.com" /><input type="email" id="b" value="second@example.com" />`;
        (document.getElementById("b") as HTMLInputElement).focus();
        expect(detectUsernameStep(document)?.id).toBe("b");
    });

    test("a button that says nothing of moving on is not a continue", () => {
        document.body.innerHTML = `<button type="button">Forgot email?</button><div role="button">Continue</div>`;
        expect(isContinueLike(document.querySelector("button") as HTMLButtonElement)).toBe(false);
        expect(isContinueLike(document.querySelector("[role=button]") as HTMLElement)).toBe(true);
    });
});
