import "@intentic/testing/dom";
import { tellTimes } from "../tellTimes";

// One row at a time tells when it happened: where its clock stands, and what lights it and puts it out.

const COLUMN = `
    <section class="chat-turn">
        <div><button id="band" class="chat-spine-wash chat-clock-host" data-led-to="2"><span id="in-band" class="chat-clock">18:11</span></button></div>
        <div id="led" class="chat-clock-host" data-said="2"><time id="over-led" class="chat-clock">18:11</time><p>words</p></div>
        <div class="chat-clock-host" data-said="3">
            <button class="chat-spine-wash chat-clock-host" data-led-to="3"><span>18:41</span></button>
            <time class="chat-clock">18:41</time><p id="marked">words</p>
        </div>
        <div class="chat-clock-host" data-said="4"><time id="plain" class="chat-clock">18:47</time><p id="bare">words</p></div>
        <p id="gap">between</p>
    </section>`;

const listening = () => {
    document.body.innerHTML = COLUMN;
    const on = tellTimes();
    const at = (selector: string, pointerType: string) => ({ target: document.querySelector(selector), pointerType }) as unknown as PointerEvent;
    const told = (): string[] => [...document.querySelectorAll(`[data-told]`)].map((clock) => clock.id);
    return {
        rest: (selector: string): string[] => (on.pointerover(at(selector, `mouse`)), told()),
        leave: (pointerType = `mouse`): string[] => (on.pointerleave(at(`#gap`, pointerType)), told()),
        // What a finger sends, in the order it sends it.
        tap: (selector: string): string[] => {
            const event = at(selector, `touch`);
            on.pointerover(event);
            on.pointerdown(event);
            on.pointerleave(event);
            on.click(event);
            return told();
        },
        told,
    };
};

it(`lights the clock of the row a pointer rests on, in the band above it where one stands there`, () => {
    const { rest, leave } = listening();
    expect(rest(`#led p`)).toEqual([`in-band`]);
    expect(rest(`#band`)).toEqual([`in-band`]);
    expect(rest(`#bare`)).toEqual([`plain`]);
    // Its band says it at rest already.
    expect(rest(`#marked`)).toEqual([]);
    expect(rest(`#bare`)).toEqual([`plain`]);
    expect(rest(`#gap`)).toEqual([]);
    rest(`#bare`);
    expect(leave()).toEqual([]);
});

it(`finds the clock again when the band was opened under the pointer`, () => {
    const { rest } = listening();
    rest(`#led p`);
    document.querySelector(`#band`)!.remove();
    expect(rest(`#led p`)).toEqual([`over-led`]);
});

it(`lights a row at a tap and puts it out at the next, a finger having no hover`, () => {
    const { tap, leave } = listening();
    expect(tap(`#bare`)).toEqual([`plain`]);
    expect(leave(`touch`)).toEqual([`plain`]);
    expect(tap(`#led p`)).toEqual([`in-band`]);
    expect(tap(`#led p`)).toEqual([]);
    tap(`#bare`);
    expect(tap(`#gap`)).toEqual([]);
});
