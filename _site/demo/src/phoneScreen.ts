import { formatClock, formatDayLong } from "@intentic/ui/format";
import { type ClientFrame, clientFrame } from "./daemon/machine/machineKit";
import { remoteAllowed } from "./daemon/machine/remote.handler";
import { demoState } from "./states";
import type { DemoSession, DemoSocket } from "./transport";
import { type CastWire, startVideoCast, type VideoCast } from "./videoCast";

/* A PHONE'S SCREEN, as the Intentic app on it streams it on the same media socket a computer's comes on (deviceScreen.ts):
   the home screen, and the shop's group chat a tap opens, where a finger, the keyboard and the phone's own keys land. In
   the states a phone has and a computer does not (states.ts `phoneScreen`): asleep until it is woken, waiting for a yes on
   the phone, or stills until the viewer asks for its live screen. */

const WIDTH = 540;
const HEIGHT = 1200;
const FONT = `Roboto, "Google Sans", system-ui, sans-serif`;

type Context = OffscreenCanvasRenderingContext2D;

/** What a hello says besides the picture's size and codec. */
export interface MediaHelloExtras {
    readonly readOnly: boolean;
    readonly stills?: true;
}

interface Phone {
    app: `home` | `chat`;
    typed: string;
    sent: string[];
    // Where a finger is, for the ripple under it.
    finger: { readonly x: number; readonly y: number } | undefined;
}

const APPS = [
    { label: `Chat`, colour: `#34a853`, glyph: `✉` },
    { label: `Camera`, colour: `#5f6368`, glyph: `◉` },
    { label: `Maps`, colour: `#4285f4`, glyph: `➤` },
    { label: `Shop`, colour: `#c2703d`, glyph: `⌂` },
    { label: `Music`, colour: `#ea4335`, glyph: `♪` },
    { label: `Notes`, colour: `#fbbc04`, glyph: `✎` },
    { label: `Files`, colour: `#1a73e8`, glyph: `▤` },
    { label: `Clock`, colour: `#202124`, glyph: `◷` },
] as const;

const CHAT = [
    { from: `Noa`, text: `The checkout works on my phone now` },
    { from: `Dana`, text: `Card or wallet?` },
    { from: `Noa`, text: `Both. The confirmation mail came too` },
] as const;

const fill = (context: Context, colour: string, x: number, y: number, w: number, h: number, radius: number): void => {
    context.beginPath();
    context.roundRect(x, y, w, h, radius);
    context.fillStyle = colour;
    context.fill();
};

const words = (
    context: Context,
    text: string,
    x: number,
    y: number,
    look: { readonly size: number; readonly colour: string; readonly weight?: number; readonly align?: CanvasTextAlign },
): void => {
    context.font = `${look.weight ?? 400} ${look.size}px ${FONT}`;
    context.fillStyle = look.colour;
    context.textAlign = look.align ?? `left`;
    context.fillText(text, x, y, WIDTH - 40);
};

const statusBar = (context: Context, now: number, colour: string): void => {
    words(context, formatClock(now), 34, 44, { size: 20, colour, weight: 500 });
    words(context, `64%`, WIDTH - 34, 44, { size: 20, colour, weight: 500, align: `right` });
};

const drawHome = (context: Context, now: number): void => {
    const sky = context.createLinearGradient(0, 0, WIDTH, HEIGHT);
    sky.addColorStop(0, `#20355c`);
    sky.addColorStop(0.55, `#5b5f97`);
    sky.addColorStop(1, `#d98e73`);
    context.fillStyle = sky;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    statusBar(context, now, `#ffffff`);
    words(context, formatClock(now), WIDTH / 2, 220, { size: 104, colour: `#ffffff`, weight: 300, align: `center` });
    words(context, formatDayLong(now), WIDTH / 2, 270, { size: 26, colour: `#ffffff`, align: `center` });
    APPS.forEach((app, index) => {
        const x = 40 + (index % 4) * 122;
        const y = 760 + Math.floor(index / 4) * 170;
        fill(context, app.colour, x, y, 94, 94, 47);
        words(context, app.glyph, x + 47, y + 62, { size: 42, colour: `#ffffff`, align: `center` });
        words(context, app.label, x + 47, y + 126, { size: 20, colour: `#ffffff`, align: `center` });
    });
};

const drawChat = (context: Context, now: number, phone: Phone): void => {
    context.fillStyle = `#f7f9f8`;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    statusBar(context, now, `#202124`);
    words(context, `‹`, 34, 118, { size: 48, colour: `#202124` });
    words(context, `Acme shop`, 78, 114, { size: 30, colour: `#202124`, weight: 500 });
    CHAT.forEach((message, index) => {
        const y = 190 + index * 130;
        words(context, message.from, 34, y, { size: 19, colour: `#5f6368`, weight: 500 });
        fill(context, `#e4ebe7`, 30, y + 14, 440, 68, 24);
        words(context, message.text, 52, y + 56, { size: 23, colour: `#202124` });
    });
    phone.sent.slice(-4).forEach((text, index) => {
        const y = 590 + index * 92;
        fill(context, `#1e7a4c`, 130, y, 380, 68, 24);
        words(context, text, 152, y + 42, { size: 23, colour: `#ffffff` });
    });
    fill(context, `#ffffff`, 24, 1068, WIDTH - 48, 76, 38);
    words(context, phone.typed === `` ? `Message` : phone.typed, 58, 1115, { size: 24, colour: phone.typed === `` ? `#80868b` : `#202124` });
    if (Math.floor(now / 530) % 2 === 0 && phone.typed !== ``) {
        context.font = `400 24px ${FONT}`;
        fill(context, `#1e7a4c`, 60 + context.measureText(phone.typed).width, 1092, 3, 30, 1);
    }
};

const paint =
    (phone: Phone) =>
    (context: Context, now: number): void => {
        if (phone.app === `home`) {
            drawHome(context, now);
        } else {
            drawChat(context, now, phone);
        }
        if (phone.finger !== undefined) {
            fill(context, `rgba(127, 127, 127, 0.35)`, phone.finger.x - 34, phone.finger.y - 34, 68, 68, 34);
        }
    };

const KEYS = new Map<string, (phone: Phone) => void>([
    [`GoBack`, (phone) => (phone.app = `home`)],
    [`GoHome`, (phone) => (phone.app = `home`)],
    [`AppSwitch`, (phone) => (phone.app = phone.app === `home` ? `chat` : `home`)],
    [`Backspace`, (phone) => (phone.typed = phone.typed.slice(0, -1))],
    [
        `Enter`,
        (phone) => {
            phone.sent = phone.typed === `` ? phone.sent : [...phone.sent, phone.typed];
            phone.typed = ``;
        },
    ],
]);

const use = (phone: Phone, said: ClientFrame): void => {
    if (said.type === `mouse`) {
        const at = { x: Number(said.x), y: Number(said.y) };
        // A mouse moving over the picture with nothing pressed is no finger on the phone.
        if (said.action === `down` || (said.action === `move` && phone.finger !== undefined)) {
            phone.finger = at;
        } else if (said.action === `up`) {
            phone.finger = undefined;
            phone.app = phone.app === `home` ? (at.y > 740 ? `chat` : `home`) : at.y < 140 && at.x < 90 ? `home` : `chat`;
        }
    } else if (phone.app === `chat` && said.type === `text`) {
        phone.typed += String(said.text ?? ``);
    } else if (said.type === `key` && said.action !== `up`) {
        const key = String(said.key ?? ``);
        const act = KEYS.get(key);
        if (act !== undefined) {
            act(phone);
        } else if (phone.app === `chat` && key.length === 1) {
            phone.typed += key;
        }
    }
};

/** One viewer of a demo phone's screen, over the wire a computer's screen uses. */
export const phoneScreenSession =
    (device: string, wire: (hello: MediaHelloExtras) => CastWire): DemoSession =>
    (socket: DemoSocket) => {
        const readOnly = !remoteAllowed(device).control;
        const state = demoState(`phoneScreen`);
        const phone: Phone = { app: `home`, typed: ``, sent: [], finger: undefined };
        let cast: VideoCast | undefined;
        const show = (stills: boolean): void => {
            cast?.stop();
            cast = startVideoCast(socket, { width: WIDTH, height: HEIGHT }, paint(phone), wire(stills ? { readOnly, stills } : { readOnly }));
        };
        if (state === `off` || state === `approval`) {
            socket.emit(JSON.stringify({ type: `standby`, cause: state === `off` ? `screen-off` : `approval` }));
        } else {
            show(state === `stills`);
        }
        socket.addEventListener(`client`, (event) => {
            const said: ClientFrame = clientFrame(event);
            if (said.type === `ping`) {
                socket.emit(JSON.stringify({ type: `pong`, t: Number(said.t) }));
            } else if (said.type === `pause`) {
                cast?.pause();
            } else if (said.type === `resume`) {
                cast?.resume();
            } else if (said.type === `keyframe`) {
                cast?.keyframe();
            } else if (!readOnly && said.type === `key` && (said.key === `WakeUp` || said.key === `ScreenShare`)) {
                show(false);
            } else if (!readOnly && (said.type === `mouse` || said.type === `text` || said.type === `key`)) {
                use(phone, said);
                cast?.repaint();
            }
        });
    };
