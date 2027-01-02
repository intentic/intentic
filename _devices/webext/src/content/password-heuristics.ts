// Field and form judgements for the passwords content script. Kept free of Chrome APIs so the same rules are tested
// against small HTML fixtures with jsdom.

export type PasswordFormKind = "login" | "signup" | "change";

export interface PasswordFieldSet {
    readonly kind: PasswordFormKind;
    readonly password: HTMLInputElement;
    readonly username?: HTMLInputElement;
    /** For change-password flows, the value to save is the new password field. */
    readonly capturePassword: HTMLInputElement;
}

const USERNAME_AUTOCOMPLETE = new Set(["username", "email", "account"]);

const USERNAME_NAME = /\b(user(name)?|login|email|account|identifier)\b/i;

const CARD_AUTOCOMPLETE = /^cc-/;
const CARD_NAME = /\b(card|cvc|cvv|ccv|pan|iban)\b/i;

const NON_USERNAME_TYPES = new Set([
    "password",
    "hidden",
    "checkbox",
    "radio",
    "submit",
    "button",
    "reset",
    "file",
    "image",
    "range",
    "color",
]);

export const isIncognitoContext = (): boolean =>
    typeof chrome !== "undefined" && "extension" in chrome && (chrome as { extension?: { inIncognitoContext?: boolean } }).extension?.inIncognitoContext === true;

export const isPasswordInput = (el: HTMLInputElement): boolean => {
    const rawAc = el.getAttribute("autocomplete");
    if (rawAc !== null) {
        const ac = rawAc.toLowerCase();
        if (ac === "one-time-code") {
            return false;
        }
        if (ac === "current-password" || ac === "new-password") {
            return true;
        }
    }
    return el.type === "password";
};

export const hasSignInCandidate = (doc: Document = document): boolean => {
    const inputs = doc.getElementsByTagName("input");
    for (let i = 0; i < inputs.length; i += 1) {
        const el = inputs[i]!;
        if (el.type === "password" || el.hasAttribute("autocomplete")) {
            return true;
        }
    }
    return false;
};

const labelText = (el: HTMLInputElement): string => {
    if (el.labels !== null && el.labels !== undefined) {
        for (const label of el.labels) {
            if (label.textContent) {
                return label.textContent;
            }
        }
        return "";
    }
    const id = el.id;
    if (id !== "") {
        const safe = typeof CSS !== "undefined" && "escape" in CSS ? CSS.escape(id) : id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const label = el.ownerDocument.querySelector(`label[for="${safe}"]`);
        if (label?.textContent) {
            return label.textContent;
        }
    }
    const parentLabel = el.closest("label");
    return parentLabel?.textContent ?? "";
};

const looksLikeOtp = (el: HTMLInputElement, label: string): boolean => {
    if (el.type === "password") {
        return false;
    }
    const max = el.maxLength;
    if (max >= 4 && max <= 8 && el.type === "tel") {
        return true;
    }
    const val = el.value.trim();
    if (/^\d{4,8}$/.test(val)) {
        return true;
    }
    const hint = `${el.name} ${el.id} ${el.getAttribute("autocomplete") ?? ""} ${label}`.toLowerCase();
    return /\botp\b|one[- ]time|verification code|2fa|mfa/.test(hint);
};

const shouldSkipField = (el: HTMLInputElement): boolean => {
    const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
    if (ac === "one-time-code") {
        return true;
    }
    if (CARD_AUTOCOMPLETE.test(ac)) {
        return true;
    }
    if (CARD_NAME.test(el.name) || CARD_NAME.test(el.id)) {
        return true;
    }
    const label = labelText(el);
    if (label !== "" && CARD_NAME.test(label)) {
        return true;
    }
    return isPasswordInput(el) && looksLikeOtp(el, label);
};

export const isUsernameField = (el: HTMLInputElement): boolean => {
    if (NON_USERNAME_TYPES.has(el.type) || el.disabled || el.readOnly) {
        return false;
    }
    if (el.type === "email") {
        return true;
    }
    // A list of tokens: Google's first step says `username webauthn`.
    const rawAc = el.getAttribute("autocomplete");
    if (rawAc !== null && rawAc !== "") {
        for (const token of rawAc.toLowerCase().split(/\s+/)) {
            if (USERNAME_AUTOCOMPLETE.has(token)) {
                return true;
            }
        }
    }
    if (USERNAME_NAME.test(el.name) || USERNAME_NAME.test(el.id)) {
        return true;
    }
    const label = labelText(el);
    return label !== "" && USERNAME_NAME.test(label);
};

// display:none or not laid out; jsdom tests stub layout so offsetParent may be null — still count in tests.
const laidOut = (el: HTMLInputElement): boolean => {
    if (el.offsetParent === null && el.type !== "hidden" && typeof el.getBoundingClientRect === "function") {
        const box = el.getBoundingClientRect();
        return box.width !== 0 || box.height !== 0;
    }
    return true;
};

const visiblePasswordFields = (root: Document | Element): HTMLInputElement[] => {
    const found: HTMLInputElement[] = [];
    const inputs = root.getElementsByTagName("input");
    for (let i = 0; i < inputs.length; i += 1) {
        const el = inputs[i]!;
        if (isPasswordInput(el) && !shouldSkipField(el) && laidOut(el)) {
            found.push(el);
        }
    }
    return found;
};

const hasVisiblePasswordField = (root: Document | Element): boolean => {
    const inputs = root.getElementsByTagName("input");
    for (let i = 0; i < inputs.length; i += 1) {
        const el = inputs[i]!;
        if (isPasswordInput(el) && !shouldSkipField(el) && laidOut(el)) {
            return true;
        }
    }
    return false;
};

/**
 * The first step of a sign-in in two (Google, Microsoft): a user name or e-mail filled in, and no password field on the
 * page yet. The field the person is in when there are several, else the first filled one.
 */
export const detectUsernameStep = (doc: Document = document): HTMLInputElement | undefined => {
    if (hasVisiblePasswordField(doc)) {
        return undefined;
    }
    let first: HTMLInputElement | undefined;
    const inputs = doc.getElementsByTagName("input");
    for (let i = 0; i < inputs.length; i += 1) {
        const el = inputs[i]!;
        if (el.value.trim() === "" || !isUsernameField(el) || shouldSkipField(el) || !laidOut(el)) {
            continue;
        }
        if (el === doc.activeElement) {
            return el;
        }
        first ??= el;
    }
    return first;
};

/** A sign-in with nothing typed in it: its password field, its user name's, or on the first step of two the latter alone. */
export interface EmptySignIn {
    readonly username?: HTMLInputElement;
    readonly password?: HTMLInputElement;
}

const autocompleteOf = (el: HTMLInputElement): string[] => (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/u);

/**
 * What a kept password would go into on this page without anybody asking for it. Stricter than what is offered on a field
 * the person is in: a sign-up and a change of password take a new one, and an e-mail box with no password beside it is a
 * sign-in's first step only where it says so itself.
 */
export const emptySignIn = (doc: Document = document): EmptySignIn | undefined => {
    const inputs = doc.getElementsByTagName("input");
    const passwords: HTMLInputElement[] = [];
    let usernameStep: HTMLInputElement | undefined;
    let sawUsernameStep = false;
    for (let i = 0; i < inputs.length; i += 1) {
        const el = inputs[i]!;
        if (isPasswordInput(el) && !shouldSkipField(el) && laidOut(el)) {
            passwords.push(el);
            continue;
        }
        if (passwords.length === 0 && !sawUsernameStep) {
            const rawAc = el.getAttribute("autocomplete");
            if (rawAc !== null && rawAc.toLowerCase().split(/\s+/u).includes("username") && isUsernameField(el) && !shouldSkipField(el) && laidOut(el)) {
                sawUsernameStep = true;
                usernameStep = el.value === "" ? el : undefined;
            }
        }
    }
    if (passwords.length > 0) {
        const kind = classifyPasswordFields(passwords);
        const firstPassword = passwords[0]!;
        const takes = kind === "login" && firstPassword.value === "" && !autocompleteOf(firstPassword).includes("new-password");
        if (!takes) {
            return undefined;
        }
        const username = findUsernameNear(pickCapturePassword(passwords, kind), doc);
        return username === undefined ? { password: firstPassword } : { username, password: firstPassword };
    }
    return usernameStep === undefined ? undefined : { username: usernameStep };
};

const CONTINUE_WORDS = /\b(next|continue|sign in|log in|login|submit)\b/i;

/** A control that moves a sign-in on: a submit button, or one whose words say next, continue or sign in. */
export const isContinueLike = (el: Element): boolean => {
    if (el instanceof HTMLInputElement) {
        return el.type === "submit" || (el.type === "button" && CONTINUE_WORDS.test(el.value));
    }
    if (el instanceof HTMLButtonElement && el.type === "submit" && el.form !== null) {
        return true;
    }
    return (el instanceof HTMLButtonElement || el.getAttribute("role") === "button") && CONTINUE_WORDS.test(el.textContent ?? "");
};

const classifyPasswordFields = (passwords: HTMLInputElement[]): PasswordFormKind => {
    const ac = (p: HTMLInputElement) => (p.getAttribute("autocomplete") ?? "").toLowerCase();
    const newFields = passwords.filter((p) => ac(p) === "new-password");
    const currentFields = passwords.filter((p) => ac(p) === "current-password");
    if (newFields.length > 0 && currentFields.length > 0) {
        return "change";
    }
    if (newFields.length >= 2) {
        return "signup";
    }
    if (passwords.length >= 3) {
        return "change";
    }
    if (passwords.length === 2) {
        return "signup";
    }
    return "login";
};

const pickCapturePassword = (passwords: HTMLInputElement[], kind: PasswordFormKind): HTMLInputElement => {
    if (kind === "change" || kind === "signup") {
        const byAc = passwords.find((p) => (p.getAttribute("autocomplete") ?? "").toLowerCase() === "new-password");
        if (byAc !== undefined) {
            return byAc;
        }
        // SAFETY: callers pass the form's password fields, never an empty list (a form without one is no capture).
        return passwords.at(-1) as HTMLInputElement;
    }
    // SAFETY: as above, the list holds at least one field.
    return passwords[0] as HTMLInputElement;
};

const nearestBefore = (pool: readonly HTMLInputElement[], password: HTMLInputElement): HTMLInputElement | undefined =>
    // The candidates come in the page's order, so the last one before the password is the nearest.
    pool.findLast((candidate) => (candidate.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? pool[0];

const findUsernameNear = (password: HTMLInputElement, root: Document | Element): HTMLInputElement | undefined => {
    const form = password.form;
    if (form !== null) {
        const inForm: HTMLInputElement[] = [];
        for (const el of form.elements) {
            if (el instanceof HTMLInputElement && isUsernameField(el)) {
                inForm.push(el);
            }
        }
        if (inForm.length > 0) {
            return nearestBefore(inForm, password);
        }
    }
    const candidates: HTMLInputElement[] = [];
    for (const el of root.querySelectorAll("input")) {
        if (isUsernameField(el)) {
            candidates.push(el);
        }
    }
    return nearestBefore(candidates, password);
};

export const detectPasswordForm = (doc: Document = document): PasswordFieldSet | undefined => {
    const passwords = visiblePasswordFields(doc);
    if (passwords.length === 0) {
        return undefined;
    }
    const kind = classifyPasswordFields(passwords);
    const capturePassword = pickCapturePassword(passwords, kind);
    const username = findUsernameNear(capturePassword, doc);
    return username === undefined
        ? { kind, password: passwords[0]!, capturePassword }
        : { kind, password: passwords[0]!, username, capturePassword };
};

/** What the site calls itself, for a saved sign-in's name. A page's title is no such name: "Sign in to GitHub · GitHub". */
export const siteNameForCapture = (doc: Document = document): string | undefined => {
    for (const from of [`meta[property="og:site_name"]`, `meta[name="application-name"]`]) {
        const name = doc.querySelector(from)?.getAttribute("content")?.trim();
        if (name !== undefined && name !== "") {
            return name.slice(0, 200);
        }
    }
    return undefined;
};

/** Fill like driver.fillRef: native setter plus input/change events, never submit. */
export const fillInputValue = (el: HTMLInputElement, text: string): void => {
    el.focus();
    setInputValue(el, text);
};

/** The same, leaving the person where they are on the page. */
export const setInputValue = (el: HTMLInputElement, text: string): void => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter === undefined) {
        el.value = text;
    } else {
        setter.call(el, text);
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
};
