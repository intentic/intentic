# intentic-browser-window

The program the desktop app's browser windows are in, on our own Chromium. It draws what the desktop app tells it to and says what happens there.

The app starts it with one end of a [socket](../wire). A window is the app's own page (the strip, its menus) lying over the web pages, so a menu can hang over a page that is still live.

## Rules

- It comes with the app and the engine does not: `LD_LIBRARY_PATH` names the engine's folder.
- It decides nothing about tabs, history, blocking or permission: it asks the app.
- Lay a page out with its panel's insets. A CEF panel fills its window whatever bounds it is given.
- A page ends when the panel holding it is let go. Asked to close, it takes its whole window along.
- A page the app says `Hold` of keeps to its site: a pressed link to another is told to the app and not followed. Where the site itself sends it, and a link that says where to come back to, go through, or nobody could sign in.
- With `--picks` it sees none of the person's files (Intentic OS): the app picks what a page asks for, says where a page printed goes and on which paper, and pages are told they cannot write to files (`WRITES` in `src/main.rs`).
- A download ends with the browser it began in. So a page closed meanwhile stays, out of sight, blank and muted, until its last one is done.
- Chrome opens windows of its own for a site's notification that is pressed once its page is gone, and for what the site's worker opens. `src/strays.rs` closes each before it is drawn and tells the app its address. Whoever shows the developer tools hands them `Tools`, or they are closed too.
- A page that was never on screen takes itself to be on it, runs at full speed and never rests. So each is shown for a moment, with nothing drawn, and hidden (`unseen` in `src/windows.rs`).
- A handler's method left out answers 0, which for some is a refusal: without `can_download` no link to a file did anything.
- The engine's own processes are handed the arguments where the system put them ([processes.rs](src/processes.rs)), and it writes over them what each has become. By that the app knows which processes a page is in and counts what it uses. With a copy, they are all called `--type=zygote`.
- DevTools messages get no answer before a page has a document, so every page begins on `about:blank`.
- Tests that need a screen are in [scripts/check/windows.ts](../scripts/check/windows.ts). `cargo test` covers only the sums.

## Key files

- [src/main.rs](src/main.rs): the socket and what each order does.
- [src/windows.rs](src/windows.rs): windows, pages, where they lie and who has the keyboard.
- [src/profiles.rs](src/profiles.rs): whose cookies and storage a page has, and deleting an account's.
- [src/client.rs](src/client.rs): what the engine says of a page.
- [src/fetches.rs](src/fetches.rs): downloads, `.part` until they are whole.
- [src/prints.rs](src/prints.rs): a page printed, as a PDF the app asked for.
- [src/strays.rs](src/strays.rs): the windows the engine would open by itself.
- [src/processes.rs](src/processes.rs): which of the engine's processes each page is in.
- [src/shades.rs](src/shades.rs): the app's colours, on a page's menu and its dialogs.
- [src/assets.rs](src/assets.rs): the app's own page, served over the socket.
