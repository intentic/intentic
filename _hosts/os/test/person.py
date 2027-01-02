"""A person at the machine: things plugged in and pressed, a page that says what reached it, and what the headphones played."""
import http.server, json, math, pathlib, struct, threading, time

PAGE = b"""<!doctype html><meta charset=utf-8><title>probe</title>
<body style="font:24px sans-serif;background:#123;color:#fff;margin:0;height:100vh;overflow:hidden"><pre id=out>press, click, listen</pre><script>
const who = new URLSearchParams(location.search).get('who'), to = new URLSearchParams(location.search).get('to') ?? '';
const say = (kind, value) => {
    out.textContent = (kind + ' ' + JSON.stringify(value) + '\\n' + out.textContent).slice(0, 900);
    fetch(to + '/seen', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ who, kind, value }) });
};
let sound, moved = 0;
addEventListener('keydown', e => {
    say('key', e.key);
    // D hands a file over to keep, U asks for some.
    if (e.key === 'd') Object.assign(document.createElement('a'), { download: 'kept.txt', href: URL.createObjectURL(new Blob(['from a page'])) }).click();
    if (e.key === 'u') asks.click();
    // N puts up a notification, as long as somebody writes.
    if (e.key === 'n') Notification.requestPermission().then(() => {
        new Notification('Ada', { body: 'Are you coming tonight? Bring the blue folder with you.' }).onshow = () => say('told', 1);
    });
});
const asks = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
// P puts a field with a password there, then shows it, then hides it again.
const secret = Object.assign(document.createElement('input'), { type: 'password', value: 'sesame' });
addEventListener('keydown', e => {
    if (e.key !== 'p') return;
    if (secret.isConnected) secret.type = secret.type === 'text' ? 'password' : 'text';
    else document.body.prepend(secret);
    say('secret', secret.type);
});
asks.onchange = async () => say('given', await Promise.all([...asks.files].map(async file => [file.name, await file.text()])));
document.addEventListener('visibilitychange', () => say('seen', !document.hidden));
addEventListener('wheel', e => say('wheel', e.deltaY));
addEventListener('contextmenu', e => { e.preventDefault(); say('right', 1); });
addEventListener('mousemove', e => { if (Date.now() - moved > 60) { moved = Date.now(); say('move', [e.clientX, e.clientY]); } });
addEventListener('mousedown', async e => {
    say('down', e.button);
    if (e.button || sound) return;
    sound = new AudioContext();
    await sound.resume();
    const tone = sound.createOscillator(), quieter = sound.createGain();
    tone.frequency.value = 440;
    quieter.gain.value = .5;
    tone.connect(quieter).connect(sound.destination);
    tone.start();
    say('tone', sound.state);
});
if (new URLSearchParams(location.search).has('beat')) {
    // How the page lives: its timers and the frames it is asked to draw, every second, and something to see change.
    let ticks = 0, frames = 0;
    setInterval(() => ticks++, 50);
    const draw = () => { frames++; document.body.style.background = `hsl(${frames % 360} 60% 40%)`; requestAnimationFrame(draw); };
    requestAnimationFrame(draw);
    setInterval(() => { say('beat', { ticks, frames }); ticks = frames = 0; }, 1000);
}
if (new URLSearchParams(location.search).has('film')) {
    // A video that plays, in the page as any other.
    const canvas = document.createElement('canvas'), film = document.createElement('video'), pen = canvas.getContext('2d');
    setInterval(() => { pen.fillStyle = `hsl(${Date.now() / 20 % 360} 60% 40%)`; pen.fillRect(0, 0, canvas.width, canvas.height); }, 40);
    film.muted = true; film.srcObject = canvas.captureStream(25);
    document.body.append(film);
    film.play().then(() => say('film', 'plays'), (error) => say('film', String(error)));
}
if (new URLSearchParams(location.search).has('camera')) {
    // A call's own side: which cameras there are, and every second how many pictures came from the first one and what is in the
    // last, at the middle of eight columns.
    const film = Object.assign(document.createElement('video'), { muted: true }), canvas = document.createElement('canvas');
    document.body.append(film);
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    const calls = async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
        say('cameras', (await navigator.mediaDevices.enumerateDevices()).filter(one => one.kind === 'videoinput').map(one => one.label));
        film.srcObject = stream;
        await film.play();
        let pictures = 0;
        const counts = () => { pictures++; film.requestVideoFrameCallback(counts); };
        film.requestVideoFrameCallback(counts);
        const each = setInterval(() => {
            [canvas.width, canvas.height] = [film.videoWidth, film.videoHeight];
            pen.drawImage(film, 0, 0);
            const bars = [0, 1, 2, 3, 4, 5, 6, 7].map(at => [...pen.getImageData(canvas.width * (at + .5) / 8, canvas.height / 2, 1, 1).data].slice(0, 3));
            say('camera', { size: [canvas.width, canvas.height], pictures, bars });
            pictures = 0;
        }, 1000);
        // H hangs up.
        addEventListener('keydown', e => { if (e.key === 'h') { clearInterval(each); for (const track of stream.getTracks()) track.stop(); say('hung up', 1); } });
    };
    calls().catch(error => say('camera', String(error)));
}
if (new URLSearchParams(location.search).has('keep')) {
    // What a site keeps of who came: the moment of their first visit. A tab that is opened again finds that one, or makes
    // another where nothing was kept, so nobody takes the second for the first.
    const kept = () => [document.cookie.replace('who=', ''), localStorage.who ?? ''], had = kept();
    say('had', had);
    if (!had[0]) document.cookie = `who=${Date.now()}; max-age=864000`;
    if (!had[1]) localStorage.who = Date.now();
    say('kept', kept());
}
if (new URLSearchParams(location.search).has('sign')) {
    // A sign-in as any site has one, over all of the page. It says what is in the password's field, whoever put it there.
    const form = document.createElement('form');
    form.innerHTML = '<input name=user autocomplete=username autofocus><input name=pass type=password autocomplete=current-password><button>Sign in</button>';
    form.style.cssText = 'position:fixed;inset:120px 60px auto';
    for (const field of form.querySelectorAll('input')) { field.style.cssText = 'display:block;width:90%;font-size:28px;margin:12px'; field.oninput = () => say(field.name, field.value); }
    form.onsubmit = event => { event.preventDefault(); say('signed', [form.user.value, form.pass.value]); location.href = '/?who=' + who + '&in=1'; };
    document.body.append(form);
    form.user.focus();
    // Only then does typing get here.
    const waits = setInterval(() => { if (document.hasFocus()) { clearInterval(waits); say('hears', true); } }, 100);
}
say('ready', navigator.userAgent);
</script>"""


class Page:
    """A page served to the machine, which reports what reached it. The machine finds it at 10.0.2.2."""

    def __init__(self):
        self.seen, page = [], self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("content-type", "text/html")
                self.end_headers()
                self.wfile.write(PAGE)

            def do_POST(self):
                page.seen.append(json.loads(self.rfile.read(int(self.headers["content-length"]))))
                self.send_response(204)
                self.end_headers()

            def log_message(self, *_):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def wait(self, who, kind, test=lambda value: True, timeout=10):
        """What the page opened as `who` first said of `kind`."""
        until = time.time() + timeout
        while time.time() < until:
            for said in list(self.seen):
                if said["who"] == who and said["kind"] == kind and test(said["value"]):
                    return said["value"]
            time.sleep(0.05)
        raise TimeoutError(f"the page never said {kind}, but {self.seen[-6:]}")

    def beats(self, who, seconds):
        """How often the page opened as `who` was called and drawn a second, over the next `seconds`."""
        said = len(self.seen)
        time.sleep(seconds + 1)
        beats = [one["value"] for one in list(self.seen)[said:] if one["who"] == who and one["kind"] == "beat"]
        return tuple(round(sum(beat[of] for beat in beats) / seconds, 1) for of in ("ticks", "frames"))


def headphones(name, path):
    """The words QEMU needs for headphones that record what they play. Plugged in with `plug(vm, "usb-audio", …, audiodev=name)`."""
    return ["-audiodev", f"wav,id={name},path={path},out.frequency=48000,out.format=s16"]


def plug(vm, driver, name, **more):
    vm.qmp("device_add", driver=driver, id=name, bus="xhci.0", **more)


def unplug(vm, name):
    vm.qmp("device_del", id=name)


def move(vm, x, y):
    """The mouse, in small steps as a hand makes them."""
    steps = max(abs(x), abs(y)) // 20 + 1
    for i in range(steps):
        by = [("x", x * (i + 1) // steps - x * i // steps), ("y", y * (i + 1) // steps - y * i // steps)]
        vm.qmp("input-send-event", events=[{"type": "rel", "data": {"axis": axis, "value": value}} for axis, value in by])
        time.sleep(0.008)


def click(vm, which="left"):
    for down in (True, False):
        vm.qmp("input-send-event", events=[{"type": "btn", "data": {"button": which, "down": down}}])
        time.sleep(0.08)


def press(vm, *keys):
    """Keys held together, by QEMU's names for them."""
    vm.qmp("send-key", keys=[{"type": "qcode", "data": key} for key in keys], **{"hold-time": 60})
    time.sleep(0.2)


def played(path, hertz=440, rate=48000):
    """How loud the last second of a recording is, and how much of that is one pitch (0 to 1)."""
    raw = pathlib.Path(path).read_bytes()[44:]
    raw = raw[: len(raw) // 4 * 4][-rate * 4 :]
    left = [value / 32768 for value in struct.unpack(f"<{len(raw) // 2}h", raw)[::2]]
    power = sum(value * value for value in left) / max(len(left), 1)
    if len(left) < rate / 4 or power < 1e-9:
        return 0.0, 0.0
    turn = 2 * math.pi * hertz / rate
    re, im = (sum(value * wave(turn * i) for i, value in enumerate(left)) for wave in (math.cos, math.sin))
    return math.sqrt(power), min(2 * (re * re + im * im) / len(left) ** 2 / power, 1.0)
