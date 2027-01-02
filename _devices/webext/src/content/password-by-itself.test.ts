import "@intentic/testing/dom";
import { type Asks, fillByItself, type KeptSignIn, meant } from "./password-by-itself.js";

beforeEach(() => {
    // jsdom lays out nothing, and a field without a box is not one the person sees.
    Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
});

const SIGN_IN = `<form><input id="user" autocomplete="username" /><input type="password" id="pass" autocomplete="current-password" /></form>`;
const ANN: KeptSignIn = { name: "SHOP", title: "Shop", username: "ann" };
const BO: KeptSignIn = { name: "SHOP_2", title: "Shop", username: "bo" };

interface Page {
    readonly asked: string[];
    readonly arrives: () => void;
}

// A page of its own each time: what one test listens for is not left in the next one's.
const page = (html: string, items: KeptSignIn[] = [ANN], unasked = true, isPerson: (event: Event) => boolean = () => true): Page & { readonly doc: Document } => {
    document.body.innerHTML = html;
    const asked: string[] = [];
    const asks: Asks = {
        candidates: () => {
            asked.push("candidates");
            return Promise.resolve({ ok: true, items, unasked });
        },
        fill: (name) => {
            asked.push(name);
            return Promise.resolve({ ok: true, username: items.find((item) => item.name === name)?.username ?? "", password: `of ${name}` });
        },
        stepUsername: () => undefined,
    };
    fillByItself(document, asks, isPerson);
    return {
        doc: document,
        asked,
        arrives: () => {
            mouse(100);
            mouse(101);
        },
    };
};

const mouse = (screenX: number): void => {
    document.dispatchEvent(Object.assign(new Event("pointermove"), { screenX, screenY: 200 }));
};

const settled = async (ms = 0): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));
const value = (id: string): string | undefined => document.querySelector<HTMLInputElement>(`#${id}`)?.value;

test("a page has the password once the person is there, and not before", async () => {
    const { asked, arrives } = page(SIGN_IN);
    await settled(5);
    expect([asked, value("pass")]).toEqual([[], ""]);
    arrives();
    await settled(5);
    expect([value("user"), value("pass")]).toEqual(["ann", "of SHOP"]);
    // Emptied by the person, it stays empty.
    document.querySelector<HTMLInputElement>("#pass")!.value = "";
    document.body.append(document.createElement("p"));
    await settled(300);
    expect(value("pass")).toBe("");
});

test("a page that opens under a mouse at rest is told of it, and nobody is there yet", async () => {
    const { asked } = page(SIGN_IN);
    mouse(100);
    mouse(100);
    await settled(5);
    expect(asked).toEqual([]);
    mouse(103);
    await settled(5);
    expect(value("pass")).toBe("of SHOP");
});

test("a page's own script is nobody", async () => {
    const { asked, arrives } = page(SIGN_IN, [ANN], true, (event) => event.isTrusted);
    arrives();
    await settled(5);
    expect(asked).toEqual([]);
});

test("nothing is filled where Passwords asks the person first", async () => {
    const { asked, arrives } = page(SIGN_IN, [ANN], false);
    arrives();
    await settled(5);
    expect([asked, value("pass")]).toEqual([["candidates"], ""]);
});

test("a sign-in that is drawn later is filled as it appears", async () => {
    const { arrives } = page(`<p>Loading</p>`);
    arrives();
    document.body.innerHTML = SIGN_IN;
    await settled(300);
    expect(value("pass")).toBe("of SHOP");
});

test("an input revealed by style/class or switched to type=password later is still filled", async () => {
    // Hidden password field already in DOM (zero box), revealed later via class change.
    const origRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
        return this.classList.contains("hidden") ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 100, 20);
    };
    try {
        const { arrives } = page(`<form><input id="pass" type="password" class="hidden" /></form>`);
        arrives();
        await settled(5);
        expect(value("pass")).toBe("");
        document.getElementById("pass")!.classList.remove("hidden");
        await settled(300);
        expect(value("pass")).toBe("of SHOP");
    } finally {
        Element.prototype.getBoundingClientRect = origRect;
    }

    // Ordinary text input switched dynamically to type=password.
    const second = page(`<form><input id="p2" type="text" /></form>`);
    second.arrives();
    await settled(5);
    expect(value("p2")).toBe("");
    document.getElementById("p2")!.setAttribute("type", "password");
    await settled(300);
    expect(value("p2")).toBe("of SHOP");
});

test("the first step of a sign-in takes the user name alone", async () => {
    const { asked, arrives } = page(`<input id="user" autocomplete="username webauthn" />`);
    arrives();
    await settled(5);
    expect([value("user"), asked]).toEqual(["ann", ["candidates"]]);
});

test.each([
    ["a sign-up", `<input id="user" name="email" /><input type="password" id="pass" autocomplete="new-password" />`],
    ["a change of password", `<input type="password" id="pass" autocomplete="current-password" /><input type="password" autocomplete="new-password" />`],
    ["a newsletter's box", `<input id="user" type="email" name="email" />`],
])("%s is left alone", async (_, html) => {
    const { asked, arrives } = page(html);
    arrives();
    await settled(5);
    expect([asked, value("user") ?? "", value("pass") ?? ""]).toEqual([[], "", ""]);
});

test("the sign-in meant is the one named on the page, else the one used last", () => {
    expect(meant([ANN, BO], " Bo ", true)).toBe(BO);
    expect(meant([ANN, BO], "", true)).toBe(ANN);
    expect(meant([ANN, BO], "cy", true)).toBeUndefined();
    // A password field alone does not say whose it takes.
    expect(meant([ANN, BO], undefined, false)).toBeUndefined();
    expect(meant([ANN], undefined, false)).toBe(ANN);
});
