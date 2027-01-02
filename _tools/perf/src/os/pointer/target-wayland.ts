import { type Event, type Happened, Log, type Screen, type Target } from "./target.js";
import { WaylandClient, type Words } from "./wayland.js";

const OVERLAY = 3;
const EVERY_EDGE = 15;
const TOP_LEFT = 1 | 4;
const DARK = 0x20;
const GREY = 0x60;
const WHITE = 0xff;
const HAS_POINTER = 1;
const HAS_KEYBOARD = 2;
const HAS_TOUCH = 4;
const KEYS_ARE_MINE = 1;
const FULL = 0xffff_ffff;
const CARRIED = "text/plain";
const MOVES = 2;
const DRAG_REFUSED = 2;
const DRAG_DONE = 4;
// What a toolkit takes for a drag and not a shaky click.
const PICKS_UP_PX = 4;

interface Output {
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    across: number;
    transform: number;
    down: number;
}

interface Surface {
    readonly id: number;
    readonly output: Output & { readonly id: number };
    /** Where it starts on its screen, in the layout's units. */
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

// Binds every screen and waits until the compositor said where each one is.
const outputsOf = async (client: WaylandClient, places: number): Promise<(Output & { readonly id: number })[]> => {
    const outputs: (Output & { readonly id: number })[] = [];
    for (let which = 0; which < client.offers("wl_output"); which += 1) {
        const output = { id: 0, name: `screen ${which}`, x: 0, y: 0, width: 0, height: 0, across: 0, down: 0, transform: 0 };
        output.id =
            client.bind(
                "wl_output",
                2,
                (event, words) => {
                    if (event === 0) {
                        for (let skipped = 0; skipped < 5; skipped += 1) {
                            words.int();
                        }
                        words.text();
                        words.text();
                        output.transform = words.int();
                    } else if (event === 1 && (words.uint() & 1) === 1) {
                        output.across = words.int();
                        output.down = words.int();
                    }
                },
                which,
            ) ?? 0;
        const place = client.create((event, words) => {
            if (event === 0) {
                output.x = words.int();
                output.y = words.int();
            } else if (event === 1) {
                output.width = words.int();
                output.height = words.int();
            } else if (event === 3) {
                output.name = words.text();
            }
        });
        client.ask(places, 1, place, output.id);
        outputs.push(output);
    }
    await client.sync();
    await client.sync();
    return outputs;
};

/** `picture` is the size of the desktop's picture of every screen, whose pixels an agent points in. */
export const waylandTarget = async (env: NodeJS.ProcessEnv, picture: { readonly width: number; readonly height: number }): Promise<Target> => {
    const client = await WaylandClient.connect(env);
    const need = (wanted: string, version: number): number => {
        const id = client.bind(wanted, version);
        if (id === undefined) {
            throw new Error(`This compositor has no ${wanted}, which the target is made of.`);
        }
        return id;
    };
    const compositor = need("wl_compositor", 4);
    const layers = need("zwlr_layer_shell_v1", 1);
    const pixels = need("wp_single_pixel_buffer_manager_v1", 1);
    const viewporter = need("wp_viewporter", 1);
    const outputs = await outputsOf(client, need("zxdg_output_manager_v1", 2));
    const left = Math.min(...outputs.map((output) => output.x));
    const top = Math.min(...outputs.map((output) => output.y));
    // An agent points at a pixel of the desktop's picture of all its screens, which has a size of its own: a screen scaled by
    // one and a half is no whole number of units wide.
    const across = picture.width / (Math.max(...outputs.map((output) => output.x + output.width)) - left);
    const down = picture.height / (Math.max(...outputs.map((output) => output.y + output.height)) - top);
    const screens = outputs.map((output): Screen => ({
        name: output.name,
        x: (output.x - left) * across,
        y: (output.y - top) * down,
        width: output.width * across,
        height: output.height * down,
    }));

    const log = new Log();
    const surfaces: Surface[] = [];
    let shade = DARK;
    let answerMs: number | undefined;
    const paint = (surface: Surface, viewport: number, bright: number): void => {
        const buffer = client.create((event) => {
            if (event === 0) {
                client.ask(buffer, 0);
            }
        });
        // One grey or another, opaque.
        const grey = Math.round((bright / 0xff) * FULL);
        client.ask(pixels, 1, buffer, grey, grey, grey, FULL);
        client.ask(viewport, 2, surface.width, surface.height);
        client.ask(surface.id, 1, buffer, 0, 0);
        client.ask(surface.id, 2, 0, 0, surface.width, surface.height);
        client.ask(surface.id, 6);
        client.send();
    };
    /** Stands over whatever is on its screen; `asked` asks for the place it wants there. */
    const stand = (
        surface: Surface,
        asked: (layer: number) => void,
        bright: () => number,
    ): { readonly again: () => void; readonly gone: () => void } => {
        client.ask(compositor, 0, surface.id);
        const viewport = client.create();
        client.ask(viewporter, 1, viewport, surface.id);
        const layer = client.create((event, words) => {
            if (event === 0) {
                client.ask(layer, 6, words.uint());
                paint(surface, viewport, bright());
            }
        });
        client.ask(layers, 0, layer, surface.id, surface.output.id, OVERLAY, "pointer-target");
        asked(layer);
        client.ask(layer, 2, -1);
        client.ask(surface.id, 6);
        surfaces.push(surface);
        return {
            again: () => paint(surface, viewport, bright()),
            gone: () => {
                surfaces.splice(surfaces.indexOf(surface), 1);
                client.ask(layer, 7);
                client.ask(viewport, 0);
                client.ask(surface.id, 0);
                client.send();
            },
        };
    };
    const painted = outputs.map((output, index) =>
        stand(
            { id: client.create(), output, x: 0, y: 0, width: output.width, height: output.height },
            (layer) => {
                client.ask(layer, 1, EVERY_EDGE);
                client.ask(layer, 4, index === 0 ? KEYS_ARE_MINE : 0);
            },
            () => shade,
        ),
    );

    const surfaceOf = (id: number): Surface | undefined => surfaces.find((surface) => surface.id === id);
    const placed = (surface: Surface | undefined, x: number, y: number): { readonly x: number; readonly y: number } => ({
        x: ((surface?.output.x ?? 0) - left + (surface?.x ?? 0) + x) * across,
        y: ((surface?.output.y ?? 0) - top + (surface?.y ?? 0) + y) * down,
    });
    let over: Surface | undefined;
    let here = { x: 0, y: 0 };
    const add = (what: Happened, more: Partial<Event> = {}): void =>
        log.add({ what, ...here, at: performance.now(), ...(over === undefined ? {} : { over: over.id }), ...more });
    const answer = (): void => {
        if (answerMs === undefined) {
            return;
        }
        setTimeout(() => {
            shade = shade === DARK ? GREY : DARK;
            for (const { again } of painted) {
                again();
            }
        }, answerMs);
    };

    /* Something to drag: a program hears that the pointer moved on with the button down, makes up its mind, and hands the
       drag to the desktop, which from then on tells whoever is under the pointer. Both are this target. */
    const carrying = client.bind("wl_data_device_manager", 3);
    let pickMs: number | undefined;
    let pressedAt: { readonly serial: number; readonly surface: number; readonly x: number; readonly y: number } | undefined;
    const pickUp = (serial: number, surface: number): void => {
        let ended = false;
        const source = client.create((event) => {
            // Sway says both of a drag that was taken, the good news first.
            if (!ended && (event === DRAG_REFUSED || event === DRAG_DONE)) {
                ended = true;
                add(event === DRAG_DONE ? "dropped" : "refused");
                client.ask(source, 1);
                client.send();
            }
        });
        client.ask(carrying as number, 0, source);
        client.ask(source, 0, CARRIED);
        client.ask(source, 2, MOVES);
        client.ask(carrier as number, 0, source, surface, 0, serial);
        client.send();
    };
    const heardCarrier = (event: number, words: Words): void => {
        if (event === 1) {
            const serial = words.uint();
            over = surfaceOf(words.uint());
            const x = words.fixed();
            here = placed(over, x, words.fixed());
            offered = words.uint();
            if (offered !== 0) {
                client.ask(offered, 0, serial, CARRIED);
                client.ask(offered, 4, MOVES, MOVES);
                client.send();
            }
        } else if (event === 3) {
            words.uint();
            const x = words.fixed();
            here = placed(over, x, words.fixed());
        } else if (event === 4 && offered !== 0) {
            client.ask(offered, 3);
            client.ask(offered, 2);
            client.send();
            offered = 0;
        }
    };
    let offered = 0;
    let carrier: number | undefined;

    // A wheel's notches are said beside how far it scrolled, and belong to one thing it did.
    let notches: number | undefined;
    const heardPointer = (event: number, words: Words): void => {
        if (event === 0 || event === 2) {
            words.uint();
            if (event === 0) {
                over = surfaceOf(words.uint());
            }
            const x = words.fixed();
            here = placed(over, x, words.fixed());
            add("move");
            if (pressedAt !== undefined && pickMs !== undefined && Math.hypot(here.x - pressedAt.x, here.y - pressedAt.y) >= PICKS_UP_PX) {
                const { serial, surface } = pressedAt;
                pressedAt = undefined;
                setTimeout(() => pickUp(serial, surface), pickMs);
            }
        } else if (event === 3) {
            const serial = words.uint();
            words.uint();
            const which = words.uint();
            const pressed = words.uint() === 1;
            add(pressed ? "press" : "release", { which, ...(pressed ? { holding } : {}) });
            pressedAt = pressed && over !== undefined ? { serial, surface: over.id, ...here } : undefined;
            if (pressed) {
                answer();
            }
        } else if (event === 4) {
            words.uint();
            const sideways = words.uint() === 1;
            add("scroll", { sideways, by: words.fixed(), ...(notches === undefined ? {} : { notches }) });
            notches = undefined;
        } else if (event === 7) {
            words.uint();
            add("scroll-stop", { sideways: words.uint() === 1 });
        } else if (event === 8) {
            words.uint();
            notches = words.int();
        }
    };
    let holding = 0;
    const heardKeys = (event: number, words: Words): void => {
        words.uint();
        if (event === 3) {
            words.uint();
            const which = words.uint();
            if (words.uint() === 1) {
                add("key", { which });
                answer();
            }
        } else if (event === 4) {
            holding = words.uint();
        }
    };
    const fingers = new Map<number, { surface: Surface | undefined; x: number; y: number }>();
    const heardTouch = (event: number, words: Words): void => {
        if (event === 0) {
            words.uint();
            words.uint();
            const surface = surfaceOf(words.uint());
            const which = words.int();
            const x = words.fixed();
            const at = placed(surface, x, words.fixed());
            fingers.set(which, { surface, ...at });
            add("finger-down", { which, ...at });
            answer();
        } else if (event === 1) {
            words.uint();
            words.uint();
            const which = words.int();
            const finger = fingers.get(which);
            add("finger-up", { which, x: finger?.x ?? 0, y: finger?.y ?? 0 });
            fingers.delete(which);
        } else if (event === 2) {
            words.uint();
            const which = words.int();
            const x = words.fixed();
            const surface = fingers.get(which)?.surface;
            const at = placed(surface, x, words.fixed());
            fingers.set(which, { surface, ...at });
            add("finger-move", { which, ...at });
        }
    };

    let pointer: number | undefined;
    let touch: number | undefined;
    let keys: number | undefined;
    let gestures: number | undefined;
    const seat = client.bind("wl_seat", 5, (event, words) => {
        if (event !== 0) {
            return;
        }
        const has = words.uint();
        if ((has & HAS_POINTER) !== 0 && pointer === undefined) {
            pointer = client.create(heardPointer);
            client.ask(seat, 0, pointer);
            gestures ??= client.bind("zwp_pointer_gestures_v1", 1);
            if (gestures !== undefined) {
                const swiped = client.create((what, said) => {
                    said.uint();
                    add(what === 2 ? "swipe-end" : "swipe", what === 1 ? { by: said.fixed(), which: 0 } : {});
                });
                client.ask(gestures, 0, swiped, pointer);
                const pinched = client.create((what, said) => {
                    said.uint();
                    if (what === 1) {
                        said.fixed();
                        said.fixed();
                    }
                    add(what === 2 ? "pinch-end" : "pinch", what === 1 ? { by: said.fixed() } : {});
                });
                client.ask(gestures, 1, pinched, pointer);
            }
        } else if ((has & HAS_POINTER) === 0) {
            pointer = undefined;
        }
        if ((has & HAS_TOUCH) !== 0 && touch === undefined) {
            touch = client.create(heardTouch);
            client.ask(seat, 2, touch);
        } else if ((has & HAS_TOUCH) === 0) {
            touch = undefined;
        }
        if ((has & HAS_KEYBOARD) !== 0 && keys === undefined) {
            keys = client.create(heardKeys);
            client.ask(seat, 1, keys);
        } else if ((has & HAS_KEYBOARD) === 0) {
            keys = undefined;
        }
        client.send();
    }) as number;
    if (carrying !== undefined) {
        carrier = client.create(heardCarrier);
        client.ask(carrying, 1, carrier, seat);
    }
    await client.sync();
    await client.sync();

    const hands = client.bind("zwlr_virtual_pointer_manager_v1", 1);
    return {
        screens,
        get events() {
            return log.events;
        },
        clear: () => log.clear(),
        until: async (wanted, withinMs) => await log.until(wanted, withinMs),
        caughtUp: async () => await client.sync(),
        answers: (afterMs) => {
            answerMs = afterMs;
        },
        wholeNotches: false,
        control: async (at, side) => {
            const output = outputs.find(({ name }) => name === at.screen) ?? outputs[0];
            if (output === undefined) {
                throw new Error("There is no screen.");
            }
            const surface = {
                id: client.create(),
                output,
                x: Math.round(at.x / across + left - output.x),
                y: Math.round(at.y / down + top - output.y),
                width: Math.ceil(side / across),
                height: Math.ceil(side / down),
            };
            const { gone } = stand(
                surface,
                (layer) => {
                    client.ask(layer, 0, surface.width, surface.height);
                    client.ask(layer, 1, TOP_LEFT);
                    client.ask(layer, 3, surface.y, 0, 0, surface.x);
                },
                () => WHITE,
            );
            await client.sync();
            await client.sync();
            return { on: ({ over: under }) => under === surface.id, gone };
        },
        ...(carrying === undefined
            ? {}
            : {
                  carries: (afterMs: number | undefined) => {
                      pickMs = afterMs;
                  },
              }),
        ...(hands === undefined
            ? {}
            : {
                  hand: (everyMs: number) => {
                      const mouse = client.create();
                      client.ask(hands, 0, seat, mouse);
                      let way = 7;
                      const timer = setInterval(() => {
                          way = -way;
                          client.ask(mouse, 0, Math.round(performance.now()) >>> 0, { fixed: way }, { fixed: way / 2 });
                          client.ask(mouse, 4);
                          client.send();
                      }, everyMs);
                      return {
                          stop: () => {
                              clearInterval(timer);
                              client.ask(mouse, 8);
                              client.send();
                          },
                      };
                  },
              }),
        close: () => client.close(),
    };
};
