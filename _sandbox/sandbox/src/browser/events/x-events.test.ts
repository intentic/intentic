import { type XEvent, xevArgs, xevReader } from "./x-events.js";

// xev's own output, as measured on this image's x11-utils (2026-12-07): each event opens with its name, and a
// PropertyNotify names its atom on the line after.
const OUTPUT = `
ConfigureNotify event, serial 18, synthetic YES, window 0x400020,
    event 0x400020, window 0x400020, (200,200), width 300, height 100,
    border_width 0, above 0x0, override NO

PropertyNotify event, serial 18, synthetic NO, window 0x21f,
    atom 0xe4 (AT_SPI_BUS), time 62962985, state PropertyNewValue

DestroyNotify event, serial 19, synthetic NO, window 0x400020,
    event 0x400020, window 0x400020
`;

describe("xevReader", () => {
    test("one event per event xev prints, a property's named by its atom", () => {
        const heard: XEvent[] = [];
        const read = xevReader((event) => heard.push(event));
        for (const line of OUTPUT.split("\n")) {
            read(line);
        }
        expect(heard).toEqual([{ kind: "ConfigureNotify" }, { kind: "PropertyNotify", atom: "AT_SPI_BUS" }, { kind: "DestroyNotify" }]);
    });
});

describe("xevArgs", () => {
    test("the root window or one window by id, with each mask asked for", () => {
        expect(xevArgs("root", ["property"])).toEqual(["-root", "-event", "property"]);
        expect(xevArgs("0x400020", ["structure", "randr"])).toEqual(["-id", "0x400020", "-event", "structure", "-event", "randr"]);
    });
});
