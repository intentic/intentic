import type { DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";

// WHAT THE DEMO PC'S WEBCAM SEES: a hallway and its front door, drawn in the tab, since the demo has no camera to read.
// A wall clock keeps the computer's own time and a cloud drifts past the window, so a live preview visibly moves; a
// neighbour walks past the door now and then, which is what a watching session keeps as a change. The camera's controls
// act on the picture as a real camera's would (zoom crops in, exposure and brightness lighten it, a hand-set focus away
// from the door blurs it, backlight compensation lifts the shadows), so a change on the device page shows in the preview.

export interface SceneLook {
    // When the picture is of, the computer's wall clock in ms.
    readonly at: number;
    // The neighbour's walk across the door, 0 to 1, or undefined while nobody is there.
    readonly walker?: number | undefined;
    readonly controls: readonly DeviceCameraControl[];
    readonly device: string;
}

// The neighbour walks past for this long, every so often.
const WALK_EVERY_MS = 25_000;
const WALK_MS = 6_000;

/** Where the neighbour is in their walk at wall time `at`, undefined while nobody is in the picture. */
export const walkerAt = (at: number): number | undefined => {
    const into = at % WALK_EVERY_MS;
    return into < WALK_MS ? into / WALK_MS : undefined;
};

const valueOf = (controls: readonly DeviceCameraControl[], id: string): DeviceCameraControl | undefined => controls.find((control) => control.id === id);

// The filter a camera's settings lay on its picture, in canvas filter terms.
const filterOf = (controls: readonly DeviceCameraControl[]): string => {
    const brightness = valueOf(controls, `brightness`);
    const exposure = valueOf(controls, `exposure`);
    const focus = valueOf(controls, `focus`);
    const backlight = valueOf(controls, `backlight-compensation`);
    const exposed = exposure === undefined || exposure.auto ? 1 : 2 ** ((exposure.value - exposure.default) / 2);
    const lit = brightness === undefined ? 1 : 0.55 + (brightness.value / 255) * 0.9;
    const blur = focus === undefined || focus.auto ? 0 : Math.min(8, Math.abs(focus.value - 120) / 18);
    const lifted = backlight?.value === 1 ? ` contrast(0.85) saturate(1.1)` : ``;
    return `brightness(${(exposed * lit).toFixed(3)})${lifted}${blur > 0.2 ? ` blur(${blur.toFixed(1)}px)` : ``}`;
};

type Ctx = OffscreenCanvasRenderingContext2D;

const circle = (ctx: Ctx, x: number, y: number, r: number): void => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
};

// The wall, warm and lit from the window's side, and the floor's boards.
const drawWallAndFloor = (ctx: Ctx, width: number, height: number, floorTop: number, unit: number): void => {
    const wall = ctx.createLinearGradient(0, 0, width, 0);
    wall.addColorStop(0, `#e9dcc6`);
    wall.addColorStop(1, `#cdbb9f`);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, floorTop);
    ctx.fillStyle = `#8a6143`;
    ctx.fillRect(0, floorTop, width, height - floorTop);
    ctx.strokeStyle = `rgba(0,0,0,0.18)`;
    ctx.lineWidth = Math.max(1, unit * 0.15);
    for (let x = -width; x < width * 2; x += unit * 9) {
        ctx.beginPath();
        ctx.moveTo(x, height);
        ctx.lineTo(width / 2 + (x - width / 2) * 0.45, floorTop);
        ctx.stroke();
    }
};

// The window, its sky as the hour has it, and a cloud drifting across.
const drawWindow = (ctx: Ctx, height: number, unit: number, at: number): void => {
    const hour = new Date(at).getHours() + new Date(at).getMinutes() / 60;
    const day = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI));
    const sky = ctx.createLinearGradient(0, height * 0.12, 0, height * 0.52);
    sky.addColorStop(0, `hsl(212 ${String(30 + day * 40)}% ${String(18 + day * 50)}%)`);
    sky.addColorStop(1, `hsl(200 ${String(25 + day * 35)}% ${String(28 + day * 52)}%)`);
    ctx.fillStyle = `#f4efe6`;
    ctx.fillRect(unit * 6, height * 0.1, unit * 26, height * 0.44);
    ctx.fillStyle = sky;
    ctx.fillRect(unit * 7.2, height * 0.12, unit * 23.6, height * 0.4);
    const drift = ((at / 90_000) % 1) * unit * 40 - unit * 8;
    ctx.save();
    ctx.beginPath();
    ctx.rect(unit * 7.2, height * 0.12, unit * 23.6, height * 0.4);
    ctx.clip();
    ctx.fillStyle = `rgba(255,255,255,${String(0.45 + day * 0.4)})`;
    for (const [dx, dy, r] of [
        [0, 0, 3.2],
        [3, -1, 3.8],
        [6.5, 0.4, 3],
    ] as const) {
        circle(ctx, unit * 7 + drift + dx * unit, height * 0.25 + dy * unit, r * unit);
    }
    ctx.restore();
    ctx.fillStyle = `#f4efe6`;
    ctx.fillRect(unit * 18.6, height * 0.12, unit * 0.8, height * 0.4);
    ctx.fillRect(unit * 7.2, height * 0.31, unit * 23.6, unit * 0.8);
};

// The door in its frame with its handle, and the plant beside it.
const drawDoorAndPlant = (ctx: Ctx, height: number, floorTop: number, unit: number): void => {
    ctx.fillStyle = `#f1eadf`;
    ctx.fillRect(unit * 52, height * 0.08, unit * 26, floorTop - height * 0.08);
    ctx.fillStyle = `#2f5d62`;
    ctx.fillRect(unit * 54, height * 0.12, unit * 22, floorTop - height * 0.12);
    ctx.strokeStyle = `rgba(0,0,0,0.25)`;
    ctx.lineWidth = unit * 0.3;
    ctx.strokeRect(unit * 56.5, height * 0.17, unit * 17, height * 0.2);
    ctx.strokeRect(unit * 56.5, height * 0.42, unit * 17, height * 0.26);
    ctx.fillStyle = `#d4b15f`;
    circle(ctx, unit * 73.5, height * 0.46, unit * 0.9);
    ctx.fillStyle = `#b4553a`;
    ctx.fillRect(unit * 84, floorTop - height * 0.12, unit * 8, height * 0.12);
    ctx.fillStyle = `#3f7d4e`;
    for (const [dx, dy, r] of [
        [88, -0.2, 4],
        [85, -0.27, 3],
        [91, -0.28, 3.2],
        [88, -0.34, 2.8],
    ] as const) {
        circle(ctx, unit * dx, floorTop + height * dy, unit * r);
    }
};

// The clock on the wall, keeping the computer's time to the second.
const drawClock = (ctx: Ctx, height: number, unit: number, at: number): void => {
    const x = unit * 40;
    const y = height * 0.22;
    const radius = unit * 4.5;
    ctx.fillStyle = `#fbfaf7`;
    ctx.strokeStyle = `#3b3b3b`;
    ctx.lineWidth = unit * 0.5;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const time = new Date(at);
    const hand = (turn: number, length: number, thickness: number): void => {
        const angle = turn * Math.PI * 2 - Math.PI / 2;
        ctx.lineWidth = thickness;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
        ctx.stroke();
    };
    hand(((time.getHours() % 12) + time.getMinutes() / 60) / 12, radius * 0.5, unit * 0.5);
    hand(time.getMinutes() / 60, radius * 0.8, unit * 0.35);
    ctx.strokeStyle = `#c0392b`;
    hand(time.getSeconds() / 60, radius * 0.85, unit * 0.15);
};

// The neighbour, `walk` of the way across the door.
const drawWalker = (ctx: Ctx, height: number, floorTop: number, unit: number, walk: number): void => {
    const x = unit * (44 + walk * 44);
    ctx.fillStyle = `#2b2b33`;
    circle(ctx, x, height * 0.3, unit * 2.6);
    ctx.beginPath();
    ctx.roundRect(x - unit * 4, height * 0.36, unit * 8, floorTop - height * 0.36 + unit, unit * 3);
    ctx.fill();
};

const drawRoom = (ctx: Ctx, width: number, height: number, look: SceneLook): void => {
    const unit = width / 100;
    const floorTop = height * 0.74;
    drawWallAndFloor(ctx, width, height, floorTop, unit);
    drawWindow(ctx, height, unit, look.at);
    drawDoorAndPlant(ctx, height, floorTop, unit);
    drawClock(ctx, height, unit, look.at);
    if (look.walker !== undefined) {
        drawWalker(ctx, height, floorTop, unit, look.walker);
    }
};

/** One picture of the hallway as the camera's settings show it, as a JPEG of `width` by `height`. */
export const drawScene = async (width: number, height: number, look: SceneLook): Promise<Blob> => {
    const room = new OffscreenCanvas(width, height);
    const roomCtx = room.getContext(`2d`);
    const out = new OffscreenCanvas(width, height);
    const ctx = out.getContext(`2d`);
    if (roomCtx === null || ctx === null) {
        throw new Error(`this browser cannot draw the demo camera's picture`);
    }
    drawRoom(roomCtx, width, height, look);
    // Zoom crops in about the middle, as a digital zoom does; the filter is the camera's exposure and focus.
    const zoom = valueOf(look.controls, `zoom`);
    const scale = zoom === undefined ? 1 : zoom.value / 100;
    ctx.filter = filterOf(look.controls);
    ctx.drawImage(room, (width - width / scale) / 2, (height - height / scale) / 2, width / scale, height / scale, 0, 0, width, height);
    ctx.filter = `none`;
    // The webcam's own stamp, as a security camera writes it.
    // The camera's own clock, as its firmware prints it whatever the reader's language: HH:MM:SS.
    const time = new Date(look.at);
    const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map((part) => String(part).padStart(2, `0`)).join(`:`);
    const stamp = `${look.device}  ${clock}`;
    ctx.font = `${String(Math.round(height / 28))}px ui-monospace, monospace`;
    ctx.textAlign = `right`;
    ctx.fillStyle = `rgba(0,0,0,0.55)`;
    ctx.fillText(stamp, width - height / 40 + 1, height - height / 40 + 1);
    ctx.fillStyle = `rgba(255,255,255,0.92)`;
    ctx.fillText(stamp, width - height / 40, height - height / 40);
    return out.convertToBlob({ type: `image/jpeg`, quality: 0.8 });
};
