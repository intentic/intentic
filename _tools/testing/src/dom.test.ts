import { dom } from "./dom.js";

test("window events work through both jsdom's window and the shared globals", () => {
    const received: string[] = [];
    const listener = (event: Event): void => {
        received.push(event.type);
    };
    dom.window.addEventListener("dom-probe", listener);
    window.dispatchEvent(new Event("dom-probe"));
    window.removeEventListener("dom-probe", listener);
    dom.window.dispatchEvent(new Event("dom-probe"));
    expect(received).toEqual(["dom-probe"]);
});

test("a runtime AbortSignal removes a DOM event listener when aborted", () => {
    const controller = new AbortController();
    const button = document.createElement("button");
    let clicks = 0;
    button.addEventListener("click", () => clicks++, { signal: controller.signal });
    button.click();
    controller.abort();
    button.click();
    expect(clicks).toBe(1);
});
