// THE SYSTEM'S NOTIFICATIONS, stood in for: the service browsers hand theirs to (org.freedesktop.Notifications), which draws
// nothing, remembers what it was given and presses it when a check says so. It speaks D-Bus as far as that takes, for no
// system comes with a program that would.
import { connect, type Socket } from "node:net";

const NAME = "org.freedesktop.Notifications";
const PATH = "/org/freedesktop/Notifications";
const BUS = "org.freedesktop.DBus";

/** A bus nobody starts anything through, open to whoever runs the checks, for `dbus-daemon --config-file`. */
export const BUS_CONFIG = `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth>
<policy context="default"><allow user="*"/><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`;

const [CALL, RETURN, SIGNAL] = [1, 2, 4];
// What a message's head names, by its number there and the type it has.
const HEAD = { path: [1, "o"], interface: [2, "s"], member: [3, "s"], answers: [5, "u"], to: [6, "s"], from: [7, "s"], signature: [8, "g"] } as const;
type Head = Partial<Record<keyof typeof HEAD, string | number>>;

/** Values as D-Bus lays them out: a number at a multiple of its size, a text behind its length and before a nought. */
class Writer {
    bytes = Buffer.alloc(0);

    add(bytes: Uint8Array): this {
        this.bytes = Buffer.concat([this.bytes, bytes]);
        return this;
    }

    align(to: number): this {
        return this.add(Buffer.alloc((to - (this.bytes.length % to)) % to));
    }

    number(value: number): this {
        const bytes = Buffer.alloc(4);
        bytes.writeUInt32LE(value);
        return this.align(4).add(bytes);
    }

    text(value: string): this {
        return this.number(Buffer.byteLength(value)).add(Buffer.from(`${value}\0`));
    }

    value(type: string, value: string | number): this {
        if (type === "g") {
            return this.add(Buffer.from([Buffer.byteLength(String(value))])).add(Buffer.from(`${value}\0`));
        }
        return type === "u" ? this.number(Number(value)) : this.text(String(value));
    }
}

class Reader {
    private readonly bytes: Buffer;
    at: number;

    constructor(bytes: Buffer, at = 0) {
        this.bytes = bytes;
        this.at = at;
    }

    align(to: number): void {
        this.at += (to - (this.at % to)) % to;
    }

    byte(): number {
        this.at += 1;
        return this.bytes.readUInt8(this.at - 1);
    }

    number(): number {
        this.align(4);
        this.at += 4;
        return this.bytes.readUInt32LE(this.at - 4);
    }

    /** One as long as said, or as its own length before it says. */
    text(long = this.number()): string {
        this.at += long + 1;
        return this.bytes.toString("utf8", this.at - long - 1, this.at - 1);
    }

    value(type: string): string | number {
        return type === "u" ? this.number() : this.text(type === "g" ? this.byte() : undefined);
    }
}

const message = (type: number, serial: number, head: Head, body: Uint8Array): Buffer => {
    const fields = new Writer();
    for (const [name, value] of Object.entries(head)) {
        const [number, of] = HEAD[name as keyof typeof HEAD];
        fields
            .align(8)
            .add(Buffer.from([number]))
            .value("g", of)
            .value(of, value);
    }
    return new Writer()
        .add(Buffer.from([0x6c, type, 0, 1]))
        .number(body.length)
        .number(serial)
        .number(fields.bytes.length)
        .add(fields.bytes)
        .align(8)
        .add(body).bytes;
};

export class Notices {
    /** What is up or was, the last one last. */
    readonly given: { readonly id: number; readonly title: string; readonly body: string }[] = [];
    private readonly socket: Socket;
    private left = Buffer.alloc(0);
    private serial = 0;
    private begun = false;

    private constructor(socket: Socket) {
        this.socket = socket;
    }

    /** The service on the bus at `path`, once browsers can find it there. */
    static async on(path: string): Promise<Notices> {
        const notices = new Notices(connect(path));
        const { promise, resolve } = Promise.withResolvers<void>();
        notices.socket.on("data", (more: Buffer) => notices.take(more, resolve));
        notices.socket.write(`\0AUTH EXTERNAL ${Buffer.from(String(process.getuid?.())).toString("hex")}\r\n`);
        await promise;
        return notices;
    }

    press(id: number, action = "default"): void {
        const signal = (member: string, signature: string, body: Writer): void =>
            this.say(SIGNAL, { path: PATH, interface: NAME, member, signature }, body.bytes);
        signal("ActionInvoked", "us", new Writer().number(id).text(action));
        // Put away by the person, by that very press.
        signal("NotificationClosed", "uu", new Writer().number(id).number(2));
    }

    end(): void {
        this.socket.destroy();
    }

    private say(type: number, head: Head, body: Uint8Array = Buffer.alloc(0)): void {
        this.serial += 1;
        this.socket.write(message(type, this.serial, head, body));
    }

    private ask(member: string, signature = "", body?: Uint8Array): void {
        this.say(CALL, { path: "/org/freedesktop/DBus", interface: BUS, member, to: BUS, ...(signature === "" ? {} : { signature }) }, body);
    }

    private take(more: Buffer, isThere: () => void): void {
        this.left = Buffer.concat([this.left, more]);
        if (!this.begun) {
            if (!this.left.includes("\r\n")) {
                return;
            }
            this.begun = true;
            this.left = this.left.subarray(this.left.indexOf("\r\n") + 2);
            this.socket.write("BEGIN\r\n");
            this.ask("Hello");
            this.ask("RequestName", "su", new Writer().text(NAME).number(0).bytes);
        }
        while (this.left.length >= 16) {
            const ends = 16 + this.left.readUInt32LE(12);
            const body = ends + ((8 - (ends % 8)) % 8);
            const whole = body + this.left.readUInt32LE(4);
            if (this.left.length < whole) {
                return;
            }
            const [one, type] = [Buffer.from(this.left.subarray(0, whole)), this.left.readUInt8(1)];
            this.left = this.left.subarray(whole);
            const head = headOf(one, ends);
            if (type === CALL) {
                this.answer(head, one.readUInt32LE(8), new Reader(one.subarray(body)));
            } else if (type === RETURN && head.answers === 2) {
                isThere();
            }
        }
    }

    private answer(head: Head, serial: number, body: Reader): void {
        const says = (signature: string, answer = new Writer()): void =>
            this.say(RETURN, { answers: serial, to: head.from ?? "", ...(signature === "" ? {} : { signature }) }, answer.bytes);
        switch (head.member) {
            case "GetCapabilities": {
                const can = new Writer().text("body").text("body-markup").text("actions");
                says("as", new Writer().number(can.bytes.length).add(can.bytes));
                return;
            }
            case "GetServerInformation": {
                says("ssss", new Writer().text("check").text("intentic").text("1").text("1.2"));
                return;
            }
            case "Notify": {
                body.text();
                const replaces = body.number();
                body.text();
                const id = replaces === 0 ? this.given.length + 1 : replaces;
                this.given.push({ id, title: body.text(), body: body.text() });
                says("u", new Writer().number(id));
                return;
            }
            default: {
                says("");
            }
        }
    }
}

const headOf = (bytes: Buffer, ends: number): Head => {
    const [head, reader] = [{} as Head, new Reader(bytes, 16)];
    while (reader.at < ends) {
        reader.align(8);
        const number = reader.byte();
        const value = reader.value(reader.text(reader.byte()));
        const named = Object.entries(HEAD).find(([, [is]]) => is === number)?.[0];
        if (named !== undefined) {
            head[named as keyof Head] = value;
        }
    }
    return head;
};
