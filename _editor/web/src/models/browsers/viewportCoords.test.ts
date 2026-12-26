import { pictureRect, viewportCoords } from "./viewportCoords";

// A remote viewport, 8:5.
const WIDTH = 1280;
const HEIGHT = 800;

// A pane and a click inside it; only the four fields the rule reads are stubbed.
const at = (box: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number) => {
    const element = { getBoundingClientRect: () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) } as HTMLElement;
    return viewportCoords({ clientX, clientY } as MouseEvent, element, WIDTH, HEIGHT);
};

// The frame is object-contain'd, so a pane of another shape letterboxes; measuring the pane instead of the picture drags
// the point toward the middle.
test.each([
    [`the remote shape, one for one`, { left: 0, top: 0, width: WIDTH, height: HEIGHT }, [640, 400], { x: 640, y: 400 }],
    [`a wide pane, at the picture's own left edge`, { left: 0, top: 0, width: 2560, height: HEIGHT }, [640, 0], { x: 0, y: 0 }],
    [`a tall pane, at the picture's own top edge`, { left: 0, top: 0, width: WIDTH, height: 1600 }, [640, 400], { x: 640, y: 0 }],
    [`a click in the letterbox, held to the nearest edge`, { left: 0, top: 0, width: 2560, height: HEIGHT }, [2560, HEIGHT], { x: WIDTH, y: HEIGHT }],
    [`a pane off the page's corner`, { left: 240, top: 96, width: WIDTH, height: HEIGHT }, [340, 146], { x: 100, y: 50 }],
    [`a pane at half size`, { left: 0, top: 0, width: WIDTH / 2, height: HEIGHT / 2 }, [100, 50], { x: 200, y: 100 }],
] as const)("%s", (_name, box, [x, y], page) => {
    expect(at(box, x, y)).toEqual(page);
});

// A hidden canvas (`v-show` before the first frame) reports an all-zero rect. Answering the origin would have been a
// coordinate, and every event carrying it drove the remote pointer into the display's top-left corner.
test("a pane with no area yet yields no coordinate at all", () => {
    expect(at({ left: 0, top: 0, width: 0, height: 0 }, 10, 10)).toBeUndefined();
});

// The same pane, asked the reverse question: where does something the remote page reported get painted?
const placed = (box: { left: number; top: number; width: number; height: number }, rect: { x: number; y: number; width: number; height: number }) =>
    pictureRect(
        { getBoundingClientRect: () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) } as HTMLElement,
        WIDTH,
        HEIGHT,
        rect,
    );

// The property that actually matters: click a control, and the menu drawn from what the page reports about it must
// land back on the pixels that were clicked.
test("a click and the rect it lands in agree with each other", () => {
    const box = { left: 240, top: 96, width: 1920, height: 1000 };
    const control = { x: 400, y: 300, width: 160, height: 32 };
    const painted = placed(box, control);
    // Aim at the middle of where the menu says the control is, and the page is told the middle of the control.
    const clicked = at(box, box.left + painted.left + painted.width / 2, box.top + painted.top + painted.height / 2);
    expect(clicked).toEqual({ x: control.x + control.width / 2, y: control.y + control.height / 2 });
});
