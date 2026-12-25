# Documents that are apps

`mcp__ui__show_document` takes an `app` beside its parts: a WebAssembly module that redraws the document as its reader
presses and fills in what is on it. Use it when the reader has values to try or to enter. For a fixed answer the parts
alone do, and a question of yours is a question card.

`app: { module: "app.wasm", needs: [{ write: "reports/install.txt" }] }`

The document's own `parts` are what is shown until the app runs, and all that a share or a download holds. A refused
module says why in the tool's answer. Redraw it with `replaces`.

## What it can reach

Nothing by itself: a module that imports anything is refused. It asks in its answer, the reader's app does it, and only
for what `needs` lists and the reader allowed. At most 12 needs, each one thing: `{ "read": path }`, `{ "write": path }`
(plain paths in the workspace, no name starting with a dot), `{ "site": "https://api.example.com" }` (it must allow
other origins). Ask only for what it uses: the reader sees each one and can refuse it.

## What the module exports

- `memory`
- `alloc(length) -> pointer`: room for the next event
- `handle(pointer, length) -> pointer`: reads the event, UTF-8 JSON, and answers with where its screen is: the length in
  four bytes, little end first, then UTF-8 JSON

Events, each with `now` (ms since 1970, its only clock):

- `{"event":"start","allowed":[…],"kept":null}`
- `{"event":"press","id":"save"}`
- `{"event":"change","id":"runs","value":900}`
- `{"event":"answer","id":"saved","text":"…"}`
- `{"event":"refused","id":"saved","why":"not-allowed"}`, or `missing`, `failed`

A screen is the whole of what to draw, `{"parts":[…],"asks":[…],"keep":"…"}`:

- `parts`: the document's kinds and two more. `fields` holds `items` of `type` `text` (`lines`), `number` (`unit`),
  `switch` or `choice` (`options` of `value` and `label`), each with an `id`, a `label` and the `value` to show, so give a
  changed one back. `buttons` holds `items` of `id`, `label`, `main`, `off`. A picture is a `data:image/…` address.
- `asks`, at most 8, each with an `id` its answer carries: `{"id","read":path}`, `{"id","write":path,"text"}`,
  `{"id","get":address}`, `{"id","post":address,"body","type"}`.
- `keep`: text it is started with the next time. It runs only while it is on screen.

It is stopped, with a way to start it again, when an event takes over 5 seconds, an answer is no screen, its memory
passes 256 MB, or one press leads to more than 64 asks. The module is at most 2 MB.

## An example

`clang --target=wasm32 -Os -nostdlib -Wl,--no-entry -Wl,--strip-all -o app.wasm app.c`

```c
typedef unsigned int u32;
#define EXPORT(name) __attribute__((export_name(#name)))

static char event[1 << 16];
static struct { u32 length; char text[1 << 16]; } screen;

EXPORT(alloc) char *alloc(u32 length) { return length < sizeof event ? event : 0; }

static void put(const char *text) { while (*text) screen.text[screen.length++] = *text++; }
static void put_number(double value) {
    char digits[24]; int n = 0;
    unsigned long long whole = value > 0 ? value + 0.5 : 0;
    do digits[n++] = '0' + whole % 10; while (whole /= 10);
    while (n) screen.text[screen.length++] = digits[--n];
}
/* Where the value of `key` starts. Enough for these events, which are flat; a larger app wants a JSON parser. */
static const char *find(const char *key) {
    for (const char *at = event; *at; at++) {
        const char *a = at, *b = key;
        if (*a++ != '"') continue;
        while (*b && *a == *b) a++, b++;
        if (!*b && a[0] == '"' && a[1] == ':') return a + 2;
    }
    return "";
}
static int is(const char *key, const char *said) {
    const char *at = find(key);
    if (*at++ != '"') return 0;
    while (*said && *at == *said) at++, said++;
    return !*said && *at == '"';
}
static double number(const char *at) {
    double value = 0;
    if (*at == '"') at++;
    for (; *at >= '0' && *at <= '9'; at++) value = value * 10 + (*at - '0');
    return value;
}

static double runs = 212;
static int warm = 1;

EXPORT(handle) void *handle(const char *at, u32 length) {
    const char *notice = "";
    event[length] = 0;
    if (is("event", "start") && *find("kept") == '"') runs = number(find("kept"));
    if (is("id", "runs")) runs = number(find("value"));
    if (is("id", "warm")) warm = *find("value") == 't';
    if (is("event", "answer")) notice = ",{\"kind\":\"notice\",\"tone\":\"good\",\"text\":\"Saved.\"}";
    if (is("event", "refused")) notice = ",{\"kind\":\"notice\",\"tone\":\"warning\",\"text\":\"It was not saved.\"}";
    double each = warm ? 41 : 168, minutes = runs * each / 60;

    screen.length = 0;
    put("{\"parts\":[{\"kind\":\"fields\",\"items\":[{\"type\":\"number\",\"id\":\"runs\",\"label\":\"Runs a day\",\"value\":"); put_number(runs);
    put("},{\"type\":\"switch\",\"id\":\"warm\",\"label\":\"Keep the lockfile\",\"value\":"); put(warm ? "true" : "false");
    put("}]},{\"kind\":\"stats\",\"items\":[{\"label\":\"One install\",\"value\":\""); put_number(each);
    put(" s\"},{\"label\":\"A day\",\"value\":\""); put_number(minutes);
    put(" min\",\"tone\":\""); put(minutes > 300 ? "bad" : "good");
    put("\"}]},{\"kind\":\"buttons\",\"items\":[{\"id\":\"save\",\"label\":\"Save to the report\",\"main\":true}]}"); put(notice);
    put("],\"keep\":\""); put_number(runs); put("\"");
    if (is("event", "press")) {
        put(",\"asks\":[{\"id\":\"saved\",\"write\":\"reports/install.txt\",\"text\":\""); put_number(minutes); put(" minutes a day\"}]");
    }
    put("}");
    return &screen;
}
```
