use serde::{Deserialize, Serialize};

/* The workspace window shows remote content, so it gets no IPC at all — its capability list is empty. */

/* WHO SENT THIS LINK — the whole of what this app can know about whether to believe it. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source<'a> {
    /// One of this app's own windows, by label: the sender whose links are believed, and the window a
    /// [`WindowVerb`] works — a floating panel's bar works the floating panel's window, not the workspace.
    App {
        window: &'a str,
    },
    /// A window on a folder of the user's own disk (local.rs), by label. Local content, like the app's own
    /// faces, but it draws documents nobody vouched for (a Word file, an SVG, an EPUB), so it is believed about
    /// its own window and the folder it shows and about nothing else: never a setup, a sync, a recreate, a
    /// sign-in. Its agents' notifications are about its own window too: a press on one brings back that window and
    /// no other (notice.rs). See [`LocalVerb`].
    Files {
        window: &'a str,
    },
    External,
}

impl<'a> Source<'a> {
    pub fn is_app(self) -> bool {
        matches!(self, Source::App { .. })
    }

    /// This computer's own window, the one local window that is a face of the app's frame.
    pub fn is_home(self) -> bool {
        matches!(self, Source::Files { window } if window == crate::windows::HOME)
    }

    /// A window of Intentic Browser's, by the app's own page in it, which draws the strip.
    fn is_browser(self) -> bool {
        matches!(self, Source::Files { window } if window.starts_with(crate::browser::WINDOW))
    }

    /// The window a title-bar press came from, for the two kinds of window that draw their own bar.
    pub fn window(self) -> Option<&'a str> {
        match self {
            Source::App { window } | Source::Files { window } => Some(window),
            Source::External => None,
        }
    }
}

/// `intentic://local?do=…[&path=…]` — what a window on a local folder asks of the app, which it cannot do from
/// the page: pick another folder or file in the system dialog, or show an entry in the file manager. `path`
/// names an entry INSIDE the window's own folder, root-relative, and is resolved against that folder only
/// (local.rs); a page cannot point the app anywhere else by it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalVerb {
    OpenFolder,
    OpenFile,
    Reveal(Option<String>),
    /// "Work on this with an agent": the sandbox the window's folder has, or the question that makes one
    /// (project.rs). About the window's own folder, the only folder it could name.
    Sandbox,
    /// "Ask about this": one file of the window's own (root-relative; a document window's is its document), handed
    /// to the workspace read-only for a quarter of an hour (local.rs `ask`).
    Ask(String),
    /// What the window's project has changed in its sandbox copy, not yet brought back (project.rs).
    Changes,
    /// "Bring back changes": all of them, or only these root-relative paths. Keeps a restore point first.
    BringBack(Option<Vec<String>>),
    /// Put the folder back as it was at a restore point a bring-back kept.
    Restore(String),
    /// Which way the project's sync runs: `to-sandbox` (copy-first, the default) or `both`.
    Direction(String),
}

/// A path a local window names inside its own folder: root-relative, forward slashes, no step out of it, and
/// nothing a command line could read as a flag. No `:` anywhere either: on Windows `C:/x` and `C:x` name a drive
/// rather than an entry of the folder, and `name:stream` an alternate data stream. Everything else is refused before
/// it reaches a folder or an argument vector. The resolution against the folder itself (local.rs `inside`) is the
/// second check, not this.
pub fn is_relative_entry(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && !path.starts_with('/')
        && !path.starts_with('-')
        && !path.contains(['\\', '\0', ':'])
        && !path.chars().any(char::is_control)
        && path
            .split('/')
            .all(|segment| !matches!(segment, "" | "." | ".."))
}

/// A restore point's id as the machine agent names them: a plain token, never a flag or a path.
fn is_point_id(point: &str) -> bool {
    (1..=128).contains(&point.len())
        && !point.starts_with('-')
        && point
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// A platform sandbox id, the value a hostname carries (`<label>-<sandboxId>.<zone>`): letters, digits, `-` and `_`.
pub(crate) fn is_sandbox_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A sandbox's slug as `ic` names its containers (`intentic-sandbox-<slug>`): the leading label of its hostname, or
/// twelve hex characters of its connect token. Letters, digits, `-` and `_`, starting with a letter or a digit, so it
/// can never be read as a flag, a path or a second argument.
pub fn is_slug(slug: &str) -> bool {
    (1..=63).contains(&slug.len())
        && slug
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && slug
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A fix code as the recovery panel mints them: a short plain token, never a flag.
pub fn is_fix_code(code: &str) -> bool {
    (1..=64).contains(&code.len())
        && !code.starts_with('-')
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// `bring-back`'s `paths`: a JSON array of one or more [`is_relative_entry`] paths. Anything else, an empty array
/// included, is no answer rather than "all of them": a page that meant everything sends no `paths` at all.
fn entries_of(json: &str) -> Option<Vec<String>> {
    let paths: Vec<String> = serde_json::from_str(json).ok()?;
    (!paths.is_empty() && paths.len() <= 10_000 && paths.iter().all(|path| is_relative_entry(path)))
        .then_some(paths)
}

/// One sandbox of the account, as the workspace's sandbox switcher lists it (`intentic://roster`): what a local
/// window's switcher draws a row from and opens the workspace on (`/?sandbox=<id>`). No address or token: the row
/// needs a name and a mark, and the workspace drops an id its account no longer lists (sandboxArrival.ts), so a stale
/// entry costs a notice there, never access.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterEntry {
    pub id: String,
    pub name: String,
    /// Where it runs, as the switcher marks it (placement.ts `SandboxPlacementKind`: `cloud`, `device`, `own`,
    /// `shared`). A word rather than an enum, so a kind a later workspace adds reaches the page instead of dropping
    /// the list; the page draws a word it does not know as `own`.
    pub place: String,
    /// Somebody else's sandbox, shared with this account.
    pub shared: bool,
    /// It runs on this very computer, as the page that lists it has found over loopback; not said by a page from before.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub here: bool,
    /// Its logo as a small thumbnail the workspace drew for the row, a `data:image/…` URL ([`is_roster_image`]): the
    /// platform holds the logo itself, and this copy is what the local windows and the machine face (machine_face.rs)
    /// show while the platform cannot be asked (2026-11-09). Absent where the sandbox has none, and in a `roster.json`
    /// written before rows carried one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

/// Who is signed in to the workspace, as its account control shows them: what a local window's rail foot draws. The
/// avatar only as an `https` address: an uploaded one is an inline data URL, too long to ride a link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterAccount {
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

/// What the workspace tells the app about its account (`intentic://roster`): who is signed in, and their sandboxes in
/// the switcher's order. Both empty after a sign-out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Roster {
    #[serde(default)]
    pub account: Option<RosterAccount>,
    #[serde(default)]
    pub sandboxes: Vec<RosterEntry>,
    /// The sandbox the reader keeps at hand in Intentic OS's dock, by its platform id (`docked=…`): its windows open on
    /// the Space on screen rather than its own (shell/spaces.rs), and System settings, Sandbox windows, names it.
    /// Absent when nothing is docked, and in a `roster.json` written before the dock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docked: Option<String>,
}

/// The most rows a roster carries; more than the switcher would ever draw, and a bound on what a link can make the app
/// write.
const ROSTER_MAX: usize = 200;

/// Text a row or the account shows: present, bounded, and on one line.
fn is_shown_text(text: &str, max: usize) -> bool {
    (1..=max).contains(&text.chars().count()) && !text.chars().any(char::is_control)
}

fn is_roster_account(account: &RosterAccount) -> bool {
    is_shown_text(&account.email, 320)
        && account.email.contains('@')
        && !account.email.contains(char::is_whitespace)
        && account
            .name
            .as_deref()
            .is_none_or(|name| is_shown_text(name, 200))
        && account.image.as_deref().is_none_or(|image| {
            image.len() <= 2048 && url::Url::parse(image).is_ok_and(|url| url.scheme() == "https")
        })
}

fn is_roster_entry(entry: &RosterEntry) -> bool {
    is_sandbox_id(&entry.id)
        && is_shown_text(&entry.name, 200)
        && (1..=16).contains(&entry.place.len())
        && entry.place.bytes().all(|byte| byte.is_ascii_lowercase())
}

/// The most a row's logo may weigh as it rides: the workspace sends thumbnails of a few tens of kilobytes, and this
/// bounds what one row can make the app keep in `roster.json` and hand every window.
const ROSTER_IMAGE_MAX: usize = 64 * 1024;

/// A row's logo as the app keeps one: an inline image, so a window draws it with no network and no address of anyone's
/// to fetch, and small. Pure.
pub(crate) fn is_roster_image(image: &str) -> bool {
    image.len() <= ROSTER_IMAGE_MAX && image.starts_with("data:image/")
}

/// `roster`'s `list`, a JSON array of [`RosterEntry`] (empty for an account with none, or none any more: a sign-out),
/// its `account`, a [`RosterAccount`] (absent after a sign-out), and `docked`, the platform id of the sandbox in the dock
/// (absent when the reader took it off, which clears the one before). One malformed row, or an account out of shape,
/// drops the whole link rather than drawing the rest as if it were all of it. A logo out of shape drops only itself,
/// and so does a docked id: the list is whole without either, and a list held back for its decoration would leave the
/// windows on an older one.
fn roster_of(list: &str, account: Option<&str>, docked: Option<&str>) -> Option<Roster> {
    let mut sandboxes: Vec<RosterEntry> = serde_json::from_str(list).ok()?;
    if sandboxes.len() > ROSTER_MAX || !sandboxes.iter().all(is_roster_entry) {
        return None;
    }
    for entry in &mut sandboxes {
        entry.image = entry.image.take().filter(|image| is_roster_image(image));
    }
    let account = match account {
        Some(json) => Some(
            serde_json::from_str::<RosterAccount>(json)
                .ok()
                .filter(is_roster_account)?,
        ),
        None => None,
    };
    let docked = docked.filter(|id| is_sandbox_id(id)).map(str::to_string);
    Some(Roster {
        account,
        sandboxes,
        docked,
    })
}

/* WHAT THE WORKSPACE'S TAB SAYS ABOUT ITS AGENTS, for the app's own icon (badge.rs). */

/// The mark the workspace's browser tab shows (the web's tabSignal.ts `TabMark`), or none at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BadgeMark {
    None,
    /// Something needs the reader, counted as the board's Attention lane counts it.
    Asks,
    /// A turn somebody started finished while the reader was away.
    Done,
    /// A turn is running.
    Working,
    /// The sandbox is not answering.
    Offline,
}

impl BadgeMark {
    fn parse(word: &str) -> Option<Self> {
        Some(match word {
            "none" => Self::None,
            "asks" => Self::Asks,
            "done" => Self::Done,
            "working" => Self::Working,
            "offline" => Self::Offline,
            _ => return None,
        })
    }
}

/// `intentic://badge?mark=…[&count=…][&tooltip=…][&icon=…][&overlay=…][&window=…]`: the workspace tab's mark, for the app's icon
/// in the tray, on the Windows taskbar and on a Linux dock (badge.rs). The page draws both images with the drawing its
/// tab icon is made of (the web's tabIcon.ts), so the tab, the tray and the taskbar cannot disagree, and the app only
/// puts them up. App-window only: a link from anywhere else could paint the tray with what it chose.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BadgeArgs {
    pub mark: BadgeMark,
    /// How many things need the reader, for a dock that draws a count. Zero for every mark but `asks`.
    pub count: u32,
    /// The tray's tooltip, in the reader's language: what the mark means, beside the app's name.
    pub tooltip: Option<String>,
    /// The app's icon with the mark drawn on it, a PNG: the tray's icon while the mark stands.
    pub icon: Option<Vec<u8>>,
    /// The mark alone, a PNG: the overlay on the Windows taskbar's button.
    pub overlay: Option<Vec<u8>>,
    /// The open sandbox's logo, unmarked, a PNG: the icon of the app's window (its taskbar button, its dock tile).
    /// Absent is the app's own icon.
    pub window: Option<Vec<u8>>,
    /// The sandbox open in the workspace, whose taskbar button the window's is on Windows (badge.rs): a pin made from it
    /// wears its logo and opens it. Absent is the app's own button.
    pub sandbox: Option<BadgeSandbox>,
}

/// `sandbox=<id>[&name=<text>]` on a badge: the open sandbox, by the id a shell link opens it with and the name a pin
/// made from its button is labelled with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BadgeSandbox {
    pub id: String,
    pub name: Option<String>,
}

/// The most a badge image may weigh, decoded. A 64-pixel icon is a few kilobytes; this bounds what a link can make
/// the app decode.
const BADGE_IMAGE_MAX: usize = 64 * 1024;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The tray's tooltip: Windows keeps 127 characters of it, and the app's name rides in front.
const BADGE_TOOLTIP_MAX: usize = 100;
/// More than any count a dock can draw.
const BADGE_COUNT_MAX: u32 = 9_999;
/// A pin's label: the page sends the sandbox's name cut to this many characters.
const BADGE_NAME_MAX: usize = 60;

/// A badge image as the page sends it: URL-safe base64 of a PNG, unpadded. Absent is `Some(None)`, the image the app
/// already has; present and not a PNG is `None`, which drops the whole link rather than drawing half of it.
fn png_of(encoded: Option<String>) -> Option<Option<Vec<u8>>> {
    use base64::Engine;
    let Some(encoded) = encoded else {
        return Some(None);
    };
    if encoded.len() > BADGE_IMAGE_MAX * 4 / 3 + 4 {
        return None;
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded.trim_end_matches('=').as_bytes())
        .ok()?;
    (bytes.len() <= BADGE_IMAGE_MAX && bytes.starts_with(PNG_SIGNATURE)).then_some(Some(bytes))
}

/// `badge`'s values held to their shape. The count is the reader's only for `asks`, and a count that is not a number
/// is no badge at all; nor is a sandbox id or name out of shape. A name without a sandbox names nothing.
fn badge_of(get: impl Fn(&str) -> Option<String>) -> Option<BadgeArgs> {
    let mark = BadgeMark::parse(&get("mark")?)?;
    let count = match get("count") {
        Some(count) => count.parse::<u32>().ok()?.min(BADGE_COUNT_MAX),
        None => 0,
    };
    let tooltip = match get("tooltip") {
        Some(text) if is_shown_text(&text, BADGE_TOOLTIP_MAX) => Some(text),
        Some(_) => return None,
        None => None,
    };
    let sandbox = match get("sandbox") {
        Some(id) if is_sandbox_id(&id) => Some(BadgeSandbox {
            id,
            name: match get("name") {
                Some(name) if is_shown_text(&name, BADGE_NAME_MAX) => Some(name),
                Some(_) => return None,
                None => None,
            },
        }),
        Some(_) => return None,
        None => None,
    };
    Some(BadgeArgs {
        mark,
        count: if mark == BadgeMark::Asks { count } else { 0 },
        tooltip,
        icon: png_of(get("icon"))?,
        overlay: png_of(get("overlay"))?,
        window: png_of(get("window"))?,
        sandbox,
    })
}

/* A NOTIFICATION OF THE SYSTEM'S, for what the workspace would otherwise only say on its own tab (notice.rs). */

/// What a notification is about, for the sound it is given where the system lets an app choose one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoticeKind {
    /// Something needs the reader: a question, a permission, a plan to approve, a turn that failed.
    Asks,
    /// A turn somebody started has finished.
    Finished,
}

/// `intentic://notice?do=show&key=…&kind=…&title=…[&body=…][&path=…][&silent=1]`: one notification to put up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoticeArgs {
    /// The page's own name for what it is about (an agent, a held wake), so the same key replaces the one before it
    /// and withdraws it once it is settled.
    pub key: String,
    pub kind: NoticeKind,
    pub title: String,
    pub body: Option<String>,
    /// The route of the workspace a press on it opens (`/?conversation=<id>`), or none for the workspace as it is.
    pub path: Option<String>,
    /// No sound of its own: the page rings its own chime for it, or a notification a moment ago already made one.
    pub silent: bool,
}

/// `intentic://notice?do=…`: the workspace putting up, withdrawing and clearing the system notifications it asked
/// for, and a press on one coming back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoticeVerb {
    Show(NoticeArgs),
    /// The key's notification is no longer true (the ask was answered elsewhere): taken out of the system's list.
    Withdraw(String),
    /// The reader is back: every notification the app put up goes.
    Clear,
    /// Whether the system shows the app's notifications at all (notice.rs `Standing`), answered into the window that
    /// asked: what the page's settings say beside their switches, since a system that has them off drops every one.
    Status,
    /// A press on one of the app's notifications, by the token the app gave it (notice.rs). Heard from anywhere, since
    /// Windows hands a press on a toast to the app as this link through the OS (the toast's own `launch`): a token the
    /// app did not issue in this run opens the workspace as it is, which any link to the app could have done anyway.
    Open(String),
}

/// What a notification's title holds: one line, as the system shows it.
const NOTICE_TITLE_MAX: usize = 200;
/// Its second line: a lock screen's worth.
const NOTICE_BODY_MAX: usize = 400;

/// A key the page names a notification by: one bounded line.
fn is_notice_key(key: &str) -> bool {
    is_shown_text(key, 200)
}

/// A token the app put on one of its own notifications: letters and digits, as notice.rs mints them.
pub fn is_notice_token(token: &str) -> bool {
    (1..=64).contains(&token.len()) && token.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

/// A route of the workspace page: rooted, never `//` (another host to a navigation), one line, bounded.
fn is_page_route(path: &str) -> bool {
    path.len() <= 2048
        && path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
}

/* WHERE THE WORKSPACE'S EARS ARE, for the tray and the next launch (wake.rs). */

/// What the workspace's page says its wake-word listening is doing (the web's desktop wake bridge).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeState {
    /// Not listening, and not wanted: the reader switched it off, or never on.
    Off,
    Listening,
    /// Wanted, and held for a while by the reader ("Pause listening for 1 hour").
    Paused,
    /// Wanted, and held by the browser: an audio context that will not start until somebody clicks in the page.
    Blocked,
    /// Wanted, and failing: no microphone, a refused one, a model that would not load.
    Error,
}

impl WakeState {
    fn parse(word: &str) -> Option<Self> {
        Some(match word {
            "off" => Self::Off,
            "listening" => Self::Listening,
            "paused" => Self::Paused,
            "blocked" => Self::Blocked,
            "error" => Self::Error,
            _ => return None,
        })
    }
}

/// `intentic://wake?state=…&word=…[&until=…]`: the workspace page's listening, whenever it changes (the page dedupes
/// it). `until`, the end of a pause in epoch milliseconds, rides only with `paused`; it is held to its shape and not
/// kept, since the page's own clock ends the pause and the tray says only how to end it sooner. App-window only, and
/// only the workspace's: a link from anywhere else could switch the tray's word, or what the next launch loads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeArgs {
    pub state: WakeState,
    /// The word the page listens for, as the reader set it: what the tray's row is titled with.
    pub word: String,
}

/// A wake word as the tray can show it: one line of one to forty characters.
pub fn is_wake_word(word: &str) -> bool {
    is_shown_text(word, 40)
}

/// `wake`'s values held to their shape. A word out of shape, an `until` that is not a positive whole number or that
/// rides with anything but `paused`, is no report at all, rather than one the tray would half believe.
fn wake_of(state: &str, word: String, until: Option<String>) -> Option<WakeArgs> {
    let state = WakeState::parse(state)?;
    if !is_wake_word(&word) {
        return None;
    }
    if let Some(until) = until {
        let positive = !until.is_empty()
            && until.bytes().all(|byte| byte.is_ascii_digit())
            && until.parse::<u64>().is_ok_and(|ms| ms > 0);
        if !positive || state != WakeState::Paused {
            return None;
        }
    }
    Some(WakeArgs { state, word })
}

/// `intentic://setup?code=…` — run the sandbox this setup code was minted for on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupArgs {
    pub code: String,
    /// The platform row this install is for. Grants nothing on its own — the code is the capability — and is
    /// carried so a run that stops here can hand the SAME sandbox back to /setup instead of a blank one.
    pub sandbox_id: Option<String>,
    pub name: Option<String>,
    /// Own-Cloudflare only. It rides the link ONLY from the in-app webview, where the navigation is cancelled
    /// in-process and never reaches the OS — an external browser's deep link may be logged by the protocol
    /// handler, so from there the setup asks for the token itself. [`Source`] is what enforces that.
    pub cf_token: Option<String>,
    pub sync_dir: Option<String>,
    /// The API origin the setup code is redeemed against. Local dev only, and [`Source::App`] only — see
    /// [`Source`] for what a stranger's copy of this value would buy them.
    pub platform_url: Option<String>,
    /// A folder of this computer becoming this sandbox's project (project.rs): its name inside `/work`, from the
    /// setup page. [`Source::App`] only, and never with a folder: the folder is the one this app parked when the
    /// user asked (`project::bind`), so a `syncDir` riding beside it is dropped.
    #[serde(default)]
    pub project: Option<String>,
    /// The slug `ic` names this sandbox's container by, where the app knows it before the run: a setup the app made
    /// itself (folder_setup.rs) reads it off the address its code was minted for. Never from a link: a
    /// finished setup without one finds its container as the newest (commands.rs `newest_slug`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    /// When the code was minted, in Unix seconds, as near as this app knows: the link's arrival (windows/links.rs
    /// `hand_over`, since a link does not say), or the moment the app minted it itself (handed_setup.rs
    /// `renewed`). Kept across a park, so a setup resumed after two restarts knows its code is older than
    /// either of them. Never from a link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minted_at: Option<u64>,
    /// The profile the setup page's reader arrived with (`@intentic/constants` profile.ts), which the platform folds
    /// into the code it mints: the sandbox's first claim seeds that profile's half of the machine from it. Carried so
    /// a code this app mints itself, for a setup whose own code ran out (handed_setup.rs `renewed`), asks for the
    /// same profile rather than silently none. Only a known name: anything else is dropped, as on the auth link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
}

/// `intentic://recreate?slug=…[&hash=…][&rollback=1]` — swap the sandbox onto a different image. This is what
/// turns the SPA's "paste this command on the machine that runs your sandbox" cards into buttons: the daemon
/// holds no host Docker socket, so it can never recreate its own container, and this app is the thing on that
/// machine. No hash updates to the fresh `:stable` base; a hash builds the owner-approved overlay pinned to
/// that digest — the same argument shapes the pasted command has always carried.
///
/// `rollback` is the third, and it carries no digest of its own: it names the image this sandbox ran BEFORE its
/// last update, which the machine already knows. It exists here because the card that offers it had a button on
/// every other path and a command block on this one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecreateArgs {
    pub slug: String,
    pub hash: Option<String>,
    pub rollback: bool,
}

/// `intentic://fix?slug=…[&code=…]`: the recovery panel's button for a sandbox on this machine that cannot be
/// reached. The app runs `ic sandbox fix` for it and shows the run on This device (fix.rs). `code` is a fix code the
/// browser minted, which `ic` claims so the panel that asked mirrors the run live; without one the run still reports
/// to the platform, and nothing waits for it.
///
/// [`Source::App`] only, as `recreate` is, for the same reason: the command starts the moment the link lands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixArgs {
    pub slug: String,
    pub code: Option<String>,
}

/// `intentic://sync?url=…&pair=…[&name=…][&takeover=1][&mirror=1]` — enroll THIS device in desktop sync:
/// the SPA's Desktop sync card handing over the enrollment it just minted, so the app can ask for the folder
/// in a system dialog and run the same sync script the copy-paste one-liner runs. No folder rides the link —
/// choosing one natively is the whole point of the handoff.
///
/// [`Source::App`] ONLY, refused outright from outside. The pairing token enrolls a machine into TWO-WAY file
/// sync with whatever sandbox `url` names, and both values are chosen by the sender: honoured from the OS
/// handler, any page could put a victim one folder pick away from mirroring that folder into a sandbox the
/// sender signs in to. An external browser keeps the pasted one-liner, which at least shows what it carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncArgs {
    pub url: String,
    pub pair: String,
    /// The sandbox's display name, for the screen that runs it — the URL names a host, not the thing the
    /// user called their sandbox.
    pub name: Option<String>,
    /// Move sync here from another machine already enrolled (revokes its key) — the card's own opt-in.
    pub takeover: bool,
    /// A ports-only enrollment: the daemon granted a mirror pairing, so there is no folder to pick and no
    /// SYNC_DIR to pass. The app runs the same script; the agent learns the mode from the token it redeems.
    pub mirror: bool,
    /// A folder of this computer becoming a project of a HOSTED sandbox (project.rs `sync_project`): its name
    /// inside `/work`, validated as `setup`'s is. The folder is the one this app parked, never one on the link.
    #[serde(default)]
    pub project: Option<String>,
    /// The platform's row for that sandbox, remembered with the project so opening the folder again reaches it.
    #[serde(default)]
    pub sandbox_id: Option<String>,
}

/// `intentic://auth?handoff=…&state=…[&profile=…]` — the credential coming back from a sign-in that happened
/// in the user's real browser (see auth.rs for why it never happens in the webview).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthArgs {
    pub handoff: String,
    pub state: String,
    /// The profile that browser was reading the app in (`@intentic/constants` profile.ts: `default`,
    /// `desk`), carried so the workspace this app opens is in the same look the reader arrived from. The
    /// page adopts it off its own query string; nothing here interprets it beyond checking it is a name.
    pub profile: Option<String>,
}

/// The profile names the page will adopt. Anything else is dropped rather than forwarded: the value lands
/// on a URL this app navigates to, and a name is the only thing it is allowed to be.
const PROFILES: [&str; 2] = ["default", "desk"];

/* Window links carry their action in the `do` query parameter. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowVerb {
    /* THE PAGE ANNOUNCING ITS OWN BAR IS UP, which is what keeps a frameless window from ever being a trap. */
    /// `screen_follows` (`&screen=later`) is the page saying it will also say when its first screen is drawn
    /// ([`WindowVerb::Drawn`]); a page from before that says nothing more than its bar.
    Ready {
        screen_follows: bool,
    },
    /// The page's first screen is drawn and painted (`window?do=drawn`): its route's shell, and every part of it that
    /// would otherwise come in a moment later, such as the rail's sandboxes and the chat's column. What a face just added
    /// to the frame waits for before it is swapped in (windows.rs `when_drawn`).
    Drawn,
    Minimize,
    /// Maximise or restore, one verb: it is one button, and which of the two it does is a fact about the
    /// window rather than about the press.
    Maximize,
    /// The × — which asks the same question the platform's × asked, through the same `request_close`. In a local
    /// window it is the platform's close, which the window's unsaved changes may hold (`confirmed` is the page
    /// saying it already asked, `window?do=close&confirmed=1`; windows.rs).
    Close {
        confirmed: bool,
    },
    /// The page saying whether it holds unsaved changes (`window?do=dirty&value=0|1`): what a local window's close
    /// and the app's Quit ask about first (windows.rs).
    Dirty(bool),
    /// A press on an empty stretch of the bar: hand the window to the platform's own move loop.
    Drag,
    /// Bring the window in front of the reader, out of the tray or from under other windows: what a page's
    /// `window.focus()` would do if a webview's script were allowed to raise the window it is in.
    Raise,
    /// The page entering full screen or leaving it (`window?do=fullscreen&value=1|0`): a slideshow, a video. The
    /// webview fills itself with the element and tells nobody (neither WebView2 nor wry turns the window fullscreen
    /// on the page's request), so the page says it and the window follows (windows/chrome.rs).
    Fullscreen(bool),
    /// Widen the window to at least this many CSS pixels; a window already that wide is left alone. The
    /// popped-out chat's `window.resizeTo`, which a webview ignores for the same reason as `focus()`.
    Fit(u32),
    /// The page saying which colour scheme it is drawn in, on load and whenever it changes — how the app's
    /// own faces come to be drawn in the same light as the workspace they stand in for. And beside it the look the
    /// reader keeps there (`&look=`, state.rs `Look`), which every page the app builds next is handed before it
    /// paints; absent from a page older than that, and a look this app cannot name is no look.
    Mode(crate::state::Mode, Option<crate::state::Look>),
    /// The workspace's page saying it shows this sandbox, connected and drawn (`window?do=shown&sandbox=<id>`): what a
    /// folder's setup waits for before it calls the folder ready (windows.rs `warm_workspace`).
    Shown(String),
    /// The editor's page in Intentic Browser's window saying which sandbox it is on, as it goes there
    /// (`window?do=at&sandbox=<id>`), or that it is on none: which one the window's strip has lit (browser/editor.rs).
    At(Option<String>),
    /// A page saying the preferences that follow the account (`window?do=prefs&values=<JSON>`): the workspace's whole
    /// set, or a choice made on a local page, which the app carries to its other pages (windows/prefs.rs).
    Prefs(crate::windows::prefs::Values),
    /// The face on screen saying its reader stayed (`window?do=stay`, 2026-12-21): they pressed for the other face and,
    /// while it was held back for its first screen (windows.rs `when_drawn`), went on with this one. The held face is not
    /// drawn over them when its screen comes. An older app drops the link, and draws it then as before.
    Stay,
}

/// Where `intentic://launcher` puts the reader down on this computer's face.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LauncherTo {
    /// Bare, and anything this app does not know: This device.
    Device,
    /// `to=files`: the folder the window is on, with the rail the workspace had at the press when it says it
    /// (`&rail=unrolled|folded`), so This computer comes up wearing the same one (the web's local/railArrival.ts).
    Files { rail: Option<Rail> },
    /// `to=agents` (2026-12-08): the agents that run on this computer, in the window's folder, This computer's first
    /// screen (Home's first run's "Open This computer"), with the rail as `to=files` carries it. An app older than the
    /// word reads it as anything else it does not know, This device: This computer still, on another of its screens.
    Agents { rail: Option<Rail> },
    /// `to=agent`: back to the folder whose way to an agent began the sign-in, whose own sandbox's setup starts by
    /// itself once the workspace says who signed in (windows.rs).
    Agent,
}

/// How the workspace's rail stood when it asked for This computer: unrolled onto every sandbox, or folded onto one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rail {
    Unrolled,
    Folded,
}

impl Rail {
    /// The word the local shell reads on the route it is taken to (`?rail=`). Pure.
    pub fn word(self) -> &'static str {
        match self {
            Rail::Unrolled => "unrolled",
            Rail::Folded => "folded",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ShellTarget {
    /// The desktop: the system bar over the wallpaper and nothing else, on a Space of its own (shell/spaces.rs), as
    /// Super+D opens it. The system bar's first press.
    Desktop,
    /// This computer, with nothing opened in it yet.
    Device,
    /// The system settings, over whatever is on screen, at a section when `at` names it (`open=settings&at=sound`,
    /// windows/system_settings.rs). A page from before them asks for This device's card instead (`open=device&card=sound`),
    /// which is where those settings used to be, and gets the same.
    Settings {
        section: Option<SettingsSection>,
    },
    /// One of the system bar's sign's own small panels, opened under the sign (`panel=sound&x=…&y=…&w=…`,
    /// windows/os_panel.rs), or closed when it is the one up. Kiosk mode only: anywhere else nothing draws that bar.
    Panel {
        panel: OsPanel,
        anchor: PanelAnchor,
    },
    Sandbox {
        id: String,
        at: SandboxAt,
    },
}

/// The system bar's panels, one per sign on its right (the web's shell/os/OsBar.vue).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OsPanel {
    Network,
    Sound,
    /// The battery, and the restart.
    Power,
    /// The OS update waiting.
    Update,
}

impl OsPanel {
    fn of(word: &str) -> Option<OsPanel> {
        match word {
            "network" => Some(OsPanel::Network),
            "sound" => Some(OsPanel::Sound),
            "power" => Some(OsPanel::Power),
            "update" => Some(OsPanel::Update),
            _ => None,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            OsPanel::Network => "network",
            OsPanel::Sound => "sound",
            OsPanel::Power => "power",
            OsPanel::Update => "update",
        }
    }
}

/// Where a panel hangs, in the page's CSS pixels, which are the Space's own (the face fills it, at no zoom): `x` the
/// pressed sign's middle, `y` the bar's bottom edge, `width` the page's.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PanelAnchor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
}

/// The most a panel's coordinate may be: past any screen, so a number past it is not a place on one.
const MOST_PIXELS: f64 = 20_000.0;

/// One of a panel link's coordinates: a number of pixels, finite, not negative, and on a screen. Pure.
fn pixels(value: &str) -> Option<f64> {
    value
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite() && (0.0..=MOST_PIXELS).contains(number))
}

/// One section of the system settings (windows/system_settings.rs), by the word the contract names it with
/// (`IntenticOsSettingsSectionSchema`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsSection {
    Network,
    Sound,
    Displays,
    /// The keyboard, the touchpad and the mouse.
    Input,
    /// The time zone.
    Clock,
    /// The screen lock and its PIN.
    Lock,
    /// Which sandboxes may open windows on this screen and how, the docked one first (the dock's way to it).
    Windows,
    /// The version, its updates, and Restart and Shut down.
    System,
}

impl SettingsSection {
    const ALL: [SettingsSection; 8] = [
        SettingsSection::Network,
        SettingsSection::Sound,
        SettingsSection::Displays,
        SettingsSection::Input,
        SettingsSection::Clock,
        SettingsSection::Lock,
        SettingsSection::Windows,
        SettingsSection::System,
    ];

    pub(crate) fn of(word: &str) -> Option<SettingsSection> {
        Self::ALL.into_iter().find(|section| section.word() == word)
    }

    /// The section a page of the app's own asked for, or none asked; Err for a word that is none of them.
    pub(crate) fn asked(word: Option<&str>) -> Result<Option<SettingsSection>, String> {
        word.map(|word| {
            Self::of(word).ok_or_else(|| format!("The system settings have no section {word:?}"))
        })
        .transpose()
    }

    /// The section that holds what This device's card of that name did (`open=device&card=…`). Pure.
    fn of_card(card: &str) -> Option<SettingsSection> {
        match card {
            "system" => Some(SettingsSection::System),
            "network" => Some(SettingsSection::Network),
            "sound" => Some(SettingsSection::Sound),
            "screen" => Some(SettingsSection::Windows),
            _ => None,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            SettingsSection::Network => "network",
            SettingsSection::Sound => "sound",
            SettingsSection::Displays => "displays",
            SettingsSection::Input => "input",
            SettingsSection::Clock => "clock",
            SettingsSection::Lock => "lock",
            SettingsSection::Windows => "windows",
            SettingsSection::System => "system",
        }
    }
}

/// Where in a sandbox a shell link goes (shell.rs `sandbox_path` makes the editor's path of it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SandboxAt {
    /// The sandbox's home.
    Home,
    /// Its agents (`at=agents`).
    Agents,
    /// One of its apps, an extension by its id, at one of the app's views when `view` names it (`app=…[&view=…]`):
    /// the editor's `/ext/:ext/:key?`.
    App { app: String, view: Option<String> },
    /// One of its pages by its path below the sandbox (`page=board`, `page=ext/komodo/main`), opened in the sandbox's own
    /// frame (`/s/<id>/<page>`): a tile of its rail kept at hand in the system bar's pinned sandbox (the web's
    /// shell/os/OsDock.vue).
    Page(String),
}

/// An app's extension id, as the editor routes it: lowercase letters, digits and dashes, never a path. Pure.
fn is_app_id(app: &str) -> bool {
    (1..=64).contains(&app.len())
        && !app.starts_with('-')
        && app
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// One of an app's views: letters, digits, dots, dashes and underscores, beginning with a letter or a digit, so never
/// `..` or a second path segment. Pure.
fn is_view_key(view: &str) -> bool {
    (1..=100).contains(&view.len())
        && view.as_bytes()[0].is_ascii_alphanumeric()
        && view
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// A page's path below its sandbox: one to four segments of [`is_view_key`]'s letters, so never `..`, a leading or a
/// doubled slash, a query or a fragment. Pure.
fn is_page_path(page: &str) -> bool {
    page.len() <= 200
        && (1..=4).contains(&page.split('/').count())
        && page.split('/').all(is_view_key)
}

/// Whether a shell link is a bare `intentic://shell` with a query: no path, fragment, user or port. Pure.
fn bare_shell(url: &url::Url) -> bool {
    matches!(url.path(), "" | "/")
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
}

/// A shell link's query, each key at most once and every key one a shell link has: None for anything else. It has no
/// path, fragment, user or port.
fn shell_query(url: &url::Url) -> Option<Vec<(String, String)>> {
    if !bare_shell(url) {
        return None;
    }
    let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    if pairs.iter().enumerate().any(|(i, (key, _))| {
        !matches!(
            key.as_str(),
            "open"
                | "id"
                | "at"
                | "app"
                | "view"
                | "page"
                | "status"
                | "card"
                | "panel"
                | "x"
                | "y"
                | "w"
        ) || pairs[..i].iter().any(|(seen, _)| seen == key)
    }) {
        return None;
    }
    Some(pairs)
}

/// `intentic://shell?status=hello`, exactly: a page that draws the system bar has started listening, and is told the
/// system's status as it stands (shell/status.rs). It navigates nowhere and changes nothing.
fn is_status_hello(url: &url::Url) -> bool {
    shell_query(url)
        .is_some_and(|pairs| pairs.len() == 1 && pairs[0].0 == "status" && pairs[0].1 == "hello")
}

/// `intentic://shell?peek=<web page>`, exactly: a web page the workspace's page could not open in the docked sandbox's
/// browser, to open on the link card instead (shell/docked_browser.rs). The page's address, an http or https one, as one escaped
/// value, and nothing beside it: a shell link that navigates never carries a URL ([`shell_target`]). The app's own pages
/// alone may ask it (`parse_link`): from outside, or from a window on a folder, it would let anything put a page of its
/// choosing over the app. Pure.
fn peek_of(url: &url::Url) -> Option<url::Url> {
    if !bare_shell(url) {
        return None;
    }
    let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    let [(key, value)] = pairs.as_slice() else {
        return None;
    };
    if key != "peek" {
        return None;
    }
    let page = url::Url::parse(value).ok()?;
    matches!(page.scheme(), "http" | "https").then_some(page)
}

/// A shell link can only navigate. Even an external link has no settings, command, URL or message to apply.
fn shell_target(url: &url::Url) -> Option<ShellTarget> {
    let pairs = shell_query(url)?;
    let get = |key| {
        pairs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    };
    // A panel is its four and nothing else: never beside an `open=`, which goes somewhere instead.
    if let Some(word) = get("panel") {
        if pairs.len() != 4 {
            return None;
        }
        return Some(ShellTarget::Panel {
            panel: OsPanel::of(word)?,
            anchor: PanelAnchor {
                x: pixels(get("x")?)?,
                y: pixels(get("y")?)?,
                width: pixels(get("w")?)?,
            },
        });
    }
    match get("open") {
        Some("desktop") if pairs.len() == 1 => Some(ShellTarget::Desktop),
        Some("device") => match (pairs.len(), get("card")) {
            (1, None) => Some(ShellTarget::Device),
            (2, Some(card)) => Some(ShellTarget::Settings {
                section: Some(SettingsSection::of_card(card)?),
            }),
            _ => None,
        },
        Some("settings") => match (pairs.len(), get("at")) {
            (1, None) => Some(ShellTarget::Settings { section: None }),
            (2, Some(at)) => Some(ShellTarget::Settings {
                section: Some(SettingsSection::of(at)?),
            }),
            _ => None,
        },
        Some("sandbox")
            if pairs.iter().all(|(key, _)| {
                matches!(key.as_str(), "open" | "id" | "at" | "app" | "view" | "page")
            }) =>
        {
            let id = get("id").filter(|id| is_sandbox_id(id))?.to_string();
            let at = match (get("at"), get("app"), get("view"), get("page")) {
                (None, None, None, None) => SandboxAt::Home,
                (Some("agents"), None, None, None) => SandboxAt::Agents,
                (None, None, None, Some(page)) if is_page_path(page) => {
                    SandboxAt::Page(page.to_string())
                }
                (None, Some(app), view, None) if is_app_id(app) && view.is_none_or(is_view_key) => {
                    SandboxAt::App {
                        app: app.to_string(),
                        view: view.map(str::to_string),
                    }
                }
                _ => return None,
            };
            Some(ShellTarget::Sandbox { id, at })
        }
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Link {
    Shell(ShellTarget),
    /// `intentic://shell?status=hello`: a page that draws the system bar asking for the system's status now (see
    /// [`is_status_hello`]). From the app's own pages, the workspace's and every local window's: from outside it would
    /// mean nothing.
    ShellStatus,
    /// `intentic://shell?peek=<web page>`: the page the workspace's page could not open in the docked sandbox's browser,
    /// on the link card instead ([`peek_of`]). From the app's own pages only.
    ShellPeek(url::Url),
    AnalyticsConsent(bool),
    /// `stay`: the page that asked keeps the window, and draws the run itself from the reports it hears
    /// (windows/links.rs `hand_over`). Only the app's own window may ask it: a stranger's link that ran
    /// out of sight is exactly what [`Source::External`]'s confirmation is for.
    Setup {
        args: Box<SetupArgs>,
        stay: bool,
    },
    Recreate(RecreateArgs),
    Fix(FixArgs),
    /// `intentic://agent-here[?slug=…]`: an agent on this computer itself, asked to help with a sandbox that cannot
    /// be reached, or with Intentic here (host_agents.rs). `slug` is the sandbox the page was about, when it was about
    /// one. From the app's own windows only: it opens a window on Intentic's own folder of this computer.
    AgentHere {
        slug: Option<String>,
    },
    /// `intentic://device-pair?url=…&pair=…`: this computer connected to a sandbox as a device (device_pair.rs).
    DevicePair(crate::device_pair::DevicePairArgs),
    /// `intentic://browser-pair?code=ixb1_…[&sandbox=<id>]`: a sandbox whose agents would work in Intentic Browser
    /// (browser/sandboxes.rs). Heard from anywhere, as a pairing code pasted into the browser extension is, and worth
    /// nothing until the person says yes in the browser itself.
    BrowserPair(crate::browser::sandboxes::Paired),
    Sync(SyncArgs),
    /// `intentic://signin[?switch=1]` — the SPA's login screen asking to be signed in the way this app can be:
    /// in the user's real browser. `switch` is the one thing it carries, because it is the one thing the page
    /// cannot work out for itself: the press meant "not the account you would pick on your own".
    SignIn {
        switch_account: bool,
    },
    Auth(AuthArgs),
    /* `intentic://update` — the workspace banner's button, and the reason the SPA can offer a swap it has no way to perform. */
    Update,
    /// `intentic://launcher[?to=files|agents[&rail=unrolled|folded]|agent]`: the workspace's way back to this computer's
    /// face, the main local window. Bare, This device (the setup page's way back to the run it handed over); `to=files`,
    /// the folder itself (the rail's "This computer", wearing the workspace's rail when `rail` says it); `to=agents`, its
    /// Agents (Home's first run's "Open This computer"), wearing the rail the same way; `to=agent`, wherever that folder's way to an agent currently stands. The
    /// name is the launcher's, whose place the main window took: a page that predates it still sends it, and an app
    /// that predates `to` reads the bare link.
    Launcher {
        to: LauncherTo,
    },
    /// `intentic://setup-stop?sandbox=<id>`: the workspace's setup page took this sandbox to a machine of ours, whose
    /// address it now is, so the install This device runs for it stops rather than download on to an announce the
    /// platform will refuse (windows.rs); or its reader pressed Cancel beside "Set it up now". App-window only, like
    /// `update`: from anywhere else it could stop an install somebody is watching.
    SetupStop {
        sandbox_id: String,
    },
    /// `intentic://roster?list=<JSON>[&account=<JSON>]`: who is signed in to the workspace and the sandboxes its
    /// switcher lists, sent whenever either changes and emptied by a sign-out, kept so a local window can show them too
    /// (state.rs `remember_roster`). App-window only: a link from anywhere else could fill them with what it chose.
    Roster(Roster),
    /// `intentic://presence?list=<JSON>`: how each of those sandboxes stands (awake, working, asleep, waiting for the
    /// reader), sent whenever that changes, for the local windows' rails (presence.rs). The workspace's own page and no
    /// other: it is the one that reads them.
    Presence(Vec<crate::presence::Presence>),
    /// See [`BadgeArgs`]: what the workspace's tab says, for the app's icon.
    Badge(BadgeArgs),
    /// See [`NoticeVerb`]: the system's notifications, put up for the workspace while the reader is elsewhere.
    Notice(NoticeVerb),
    /// See [`WakeArgs`]: whether the workspace's page is listening for its wake word.
    Wake(WakeArgs),
    /// See [`WindowVerb`]: the workspace SPA's own title bar, which is a link channel rather than IPC for the
    /// same reason everything else here is.
    Window(WindowVerb),
    /// See [`LocalVerb`]; a local window's only other channel.
    Local(LocalVerb),
    /// See [`FirstTaskLink`]: the workspace saying what became of the first task the app handed it.
    FirstTask(FirstTaskLink),
    /// See [`RepairLink`]: Repair opened on this computer.
    Repair(RepairLink),
    /// `intentic://passwords[?entry=NAME][&view=requests]`: the Passwords app on this computer, at one password when
    /// named (the hosted editor's "Manage on this computer"), or on its Requests (the Secrets view's want rows, an
    /// agent's ask waiting there). It opens a view and changes nothing, so it is heard from anywhere; a name out of a
    /// keyring name's shape is dropped and the app opens on its list, and any other view is read as none.
    Passwords {
        entry: Option<String>,
        requests: bool,
    },
    /// `intentic://sandbox-wakes`: the workspace asked the platform to wake its sandbox, which may be asleep on this
    /// computer (sandbox_wakes.rs). App-window only, and it carries nothing: `ic` starts only what the platform says
    /// was asked for.
    SandboxWakes,
    /// `intentic://machine-face`: the hosted page, unable to reach the platform, sending its own window to the app's copy
    /// of the editor on this computer's sandboxes (machine_face.rs), as the offline page's button does: it offers that
    /// only where the app told it `machineFace` (windows/scripts.rs). From the workspace window alone, and carrying
    /// nothing: a floating panel, a local window or a stranger's link has no workspace window to send there.
    MachineFace,
    /// See [`ProcessLink`]: the workspace's own runs, for both faces to draw.
    Process(ProcessLink),
    /// `intentic://process-act?id=<id>&act=<action>[&need=<id>]`: the reader's answer to a run, given on the workspace's
    /// page where it is drawn (processes.rs `act`). From the workspace window alone: it starts, stops and consents.
    ProcessAct {
        id: String,
        act: String,
        need: Option<String>,
    },
}

/// `intentic://process?report=<JSON>|clear=<id>|hello=1`: a run only the workspace's page holds (a machine of ours, a
/// connected machine), told to the app so This computer draws it too; that run gone; and the page starting to listen,
/// which the app answers with the whole list (processes.rs). From the workspace window alone: anything else could fill
/// both faces' rails with what it chose.
#[derive(Debug, Clone, PartialEq)]
pub enum ProcessLink {
    Report(Box<crate::processes::ProcessReport>),
    Clear(String),
    Hello,
}

/// `intentic://first-task?do=sent|failed&id=<id>[&reason=<text>]`: the workspace saying what became of the first task
/// the app handed it (the web's localHost.ts `TASK_QUERY`, first_task.rs). App-window only: a link from anywhere else
/// could mark a task sent that never was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirstTaskLink {
    pub id: String,
    /// None when it was sent; the workspace's own words when it could not be.
    pub failed: Option<String>,
}

/// `intentic://repair[?slug=<slug>&from=<where>&reason=<text>]`: Repair opened on this computer (repair.rs), from the
/// workspace's recovery panel, a page, or the system. It opens a view and starts nothing, so it is heard from the
/// workspace and from outside alike; a local window opens it through its own router instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepairLink {
    /// The sandbox the reader was trying to reach.
    pub slug: Option<String>,
    /// `recovery`, `setup`, `tray`, `link` or `agents` (`LocalRepairContext`).
    pub from: Option<String>,
    /// What the reader saw, as the opener said it: printable, and short.
    pub reason: Option<String>,
}

/// A first task's id as the app mints it: letters, digits and dashes, never a path or a flag.
fn is_task_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

/// Words a link carries for the reader to see: control characters out, and no more than a sentence or two.
fn plain_words(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(300).collect()
}

/// The workspace's own page, and no other: a floating panel is the same page, and holds no run of its own.
fn from_workspace(source: Source) -> bool {
    matches!(
        source,
        Source::App {
            window: crate::windows::WORKSPACE
        }
    )
}

impl ProcessLink {
    /// A clear that names no run's id is no request.
    fn filter_id(self) -> Option<Self> {
        match &self {
            ProcessLink::Clear(id) if !crate::processes::is_id(id) => None,
            _ => Some(self),
        }
    }
}

pub fn parse_link(url: &str, source: Source) -> Option<Link> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "intentic" {
        return None;
    }
    let mut values: Vec<(String, String)> = Vec::new();
    for (key, value) in parsed.query_pairs() {
        let value = value.trim();
        if !value.is_empty() {
            values.push((key.to_string(), value.to_string()));
        }
    }
    let get = |name: &str| {
        values
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    let host = parsed.host_str()?;
    // A local window is heard on its own bar and its own folder, and on nothing else (see [`Source::Files`]), but for
    // the system bar: its hello, which changes nothing, from any of them, and from This computer's own window, which
    // draws that bar on Intentic OS, its presses, which only move the screen (`shell_target`). (2026-12-03: refused
    // there, every press on the bar in This computer did nothing, its sound and network signs and its sandboxes.) And but
    // for what its own agents need: a notification from any of them, and the mark on the taskbar button This computer
    // wears. (2026-12-22: refused there, an agent on this computer waited on an answer nobody was told of.) The browser's
    // strip is the system's bar on that screen too, by the same presses.
    if matches!(source, Source::Files { .. })
        && !matches!(host, "window" | "local" | "notice")
        && !(host == "shell" && is_status_hello(&parsed))
        && !(matches!(host, "shell" | "badge") && source.is_home())
        && !(host == "shell" && source.is_browser())
    {
        return None;
    }
    match host {
        "local" if matches!(source, Source::Files { .. }) => {
            Some(Link::Local(match get("do")?.as_str() {
                "open-folder" => LocalVerb::OpenFolder,
                "open-file" => LocalVerb::OpenFile,
                "reveal" => LocalVerb::Reveal(get("path")),
                "sandbox" => LocalVerb::Sandbox,
                "ask" => LocalVerb::Ask(get("path").filter(|path| is_relative_entry(path))?),
                "changes" => LocalVerb::Changes,
                // No `paths` is everything; a `paths` that is not a list of entries is no request at all.
                "bring-back" => LocalVerb::BringBack(match get("paths") {
                    Some(json) => Some(entries_of(&json)?),
                    None => None,
                }),
                "restore" => LocalVerb::Restore(get("point").filter(|point| is_point_id(point))?),
                "direction" => LocalVerb::Direction(
                    get("value").filter(|value| matches!(value.as_str(), "to-sandbox" | "both"))?,
                ),
                _ => return None,
            }))
        }
        "local" => None,
        "setup" => {
            let from_app = source.is_app();
            let project = get("project")
                .filter(|_| from_app)
                .filter(|name| crate::project::is_project_dir_name(name));
            Some(Link::Setup {
                stay: from_app && get("stay").as_deref() == Some("1"),
                args: Box::new(SetupArgs {
                    code: get("code")?,
                    sandbox_id: get("sandbox"),
                    name: get("name"),
                    cf_token: get("cfToken").filter(|_| from_app),
                    sync_dir: get("syncDir").filter(|_| project.is_none()),
                    platform_url: get("platform").filter(|_| from_app),
                    project,
                    slug: None,
                    minted_at: None,
                    profile: get("profile").filter(|name| PROFILES.contains(&name.as_str())),
                }),
            })
        }
        "shell" if is_status_hello(&parsed) => {
            (!matches!(source, Source::External)).then_some(Link::ShellStatus)
        }
        "shell" => match peek_of(&parsed) {
            // Never from outside, nor from a window on a folder, This computer's own included ([`peek_of`]).
            Some(page) => source.is_app().then_some(Link::ShellPeek(page)),
            None => shell_target(&parsed).map(Link::Shell),
        },
        "signin" => Some(Link::SignIn {
            switch_account: get("switch").is_some(),
        }),
        "analytics" if source.is_app() => match get("choice")?.as_str() {
            "allow" => Some(Link::AnalyticsConsent(true)),
            "deny" => Some(Link::AnalyticsConsent(false)),
            _ => None,
        },
        "update" => source.is_app().then_some(Link::Update),
        "launcher" => source.is_app().then(|| Link::Launcher {
            to: {
                let rail = || match get("rail").as_deref() {
                    Some("unrolled") => Some(Rail::Unrolled),
                    Some("folded") => Some(Rail::Folded),
                    _ => None,
                };
                match get("to").as_deref() {
                    Some("files") => LauncherTo::Files { rail: rail() },
                    Some("agents") => LauncherTo::Agents { rail: rail() },
                    Some("agent") => LauncherTo::Agent,
                    _ => LauncherTo::Device,
                }
            },
        }),
        // App-window only, like `update`. A sandbox id out of shape is no request: there is nothing to stop "for".
        "setup-stop" if source.is_app() => Some(Link::SetupStop {
            sandbox_id: get("sandbox").filter(|id| is_sandbox_id(id))?,
        }),
        "setup-stop" => None,
        "roster" if source.is_app() => roster_of(
            &get("list")?,
            get("account").as_deref(),
            get("docked").as_deref(),
        )
        .map(Link::Roster),
        "roster" => None,
        "presence"
            if matches!(
                source,
                Source::App {
                    window: crate::windows::WORKSPACE
                }
            ) =>
        {
            crate::presence::list_of(&get("list")?).map(Link::Presence)
        }
        "presence" => None,
        "badge" if source.is_app() || source.is_home() => badge_of(get).map(Link::Badge),
        "badge" => None,
        // The workspace's own page and no other: a floating panel is the same page, and has no ears (wake.rs).
        "wake"
            if matches!(
                source,
                Source::App {
                    window: crate::windows::WORKSPACE
                }
            ) =>
        {
            wake_of(&get("state")?, get("word")?, get("until")).map(Link::Wake)
        }
        "wake" => None,
        // A press on a notification is heard from anywhere, by a token only this run issued (see [`NoticeVerb`]);
        // putting one up, withdrawing one and clearing them all only from the app's own windows.
        "notice" => Some(Link::Notice(match get("do")?.as_str() {
            // The system says so, never a page: least of all one drawing documents nobody vouched for.
            "open" if matches!(source, Source::Files { .. }) => return None,
            "open" => NoticeVerb::Open(get("token").filter(|token| is_notice_token(token))?),
            _ if source == Source::External => return None,
            "show" => NoticeVerb::Show(NoticeArgs {
                key: get("key").filter(|key| is_notice_key(key))?,
                kind: match get("kind")?.as_str() {
                    "asks" => NoticeKind::Asks,
                    "finished" => NoticeKind::Finished,
                    _ => return None,
                },
                title: get("title").filter(|title| is_shown_text(title, NOTICE_TITLE_MAX))?,
                // A value out of shape is no notification, rather than one missing the line it was meant to carry.
                body: match get("body") {
                    Some(body) if is_shown_text(&body, NOTICE_BODY_MAX) => Some(body),
                    Some(_) => return None,
                    None => None,
                },
                path: match get("path") {
                    Some(path) if is_page_route(&path) => Some(path),
                    Some(_) => return None,
                    None => None,
                },
                silent: switch(get("silent"))?,
            }),
            "withdraw" => NoticeVerb::Withdraw(get("key").filter(|key| is_notice_key(key))?),
            "clear" => NoticeVerb::Clear,
            "status" => NoticeVerb::Status,
            _ => return None,
        })),
        // App-window only, like `update`, and for a sharper reason: see [`SyncArgs`]. There is nothing to
        // strip and keep — the url and the token ARE the request — so an external copy is refused whole.
        "sync" if source.is_app() => {
            let mirror = get("mirror").is_some();
            // A link that names a project is a project's link or nothing: read without it, it would sync the
            // folder with the sandbox's whole `/work`, the one thing a project's folder must never be. So a name
            // that is not a project folder's is no link, and neither is a project on a ports-only pairing, which
            // has no folder to be one.
            let project = match get("project") {
                Some(name) if crate::project::is_project_dir_name(&name) && !mirror => Some(name),
                Some(_) => return None,
                None => None,
            };
            Some(Link::Sync(SyncArgs {
                url: get("url")?,
                pair: get("pair")?,
                name: get("name"),
                takeover: get("takeover").is_some(),
                mirror,
                // The sandbox id means something only beside the project it is remembered with.
                sandbox_id: get("sandbox")
                    .filter(|id| is_sandbox_id(id))
                    .filter(|_| project.is_some()),
                project,
            }))
        }
        "sync" => None,
        // App-window only, like `sync`: this link runs its script the moment it lands, with nothing left to
        // confirm, and the only page that emits one is the SPA's own Update/Environment card.
        "recreate" if source.is_app() => {
            let rollback = get("rollback").is_some();
            Some(Link::Recreate(RecreateArgs {
                slug: get("slug")?,
                // A rollback names its own destination, so a digest arriving beside it is dropped rather than
                // silently turning the run into a rebuild — the same precedence recreate_script enforces.
                hash: get("hash").filter(|_| !rollback),
                rollback,
            }))
        }
        "recreate" => None,
        // App-window only, like `recreate`: `ic sandbox fix` starts the moment this lands. Both values reach its
        // command line, so each is held to its shape, and a value that is there and malformed drops the link rather
        // than running a fix the page did not ask for (a slug-less `ic sandbox fix` picks the machine's only sandbox).
        "fix" if source.is_app() => {
            let code = match get("code") {
                Some(code) if is_fix_code(&code) => Some(code),
                Some(_) => return None,
                None => None,
            };
            Some(Link::Fix(FixArgs {
                slug: get("slug").filter(|slug| is_slug(slug))?,
                code,
            }))
        }
        "fix" => None,
        // App-window only: it opens a window on Intentic's own folder of this computer. The slug is words for the
        // reader's first message and nothing more, held to a slug's shape all the same; one that is not is left out.
        "agent-here" if source.is_app() => Some(Link::AgentHere {
            slug: get("slug").filter(|slug| is_slug(slug)),
        }),
        "agent-here" => None,
        // App-window only, like `sync`: both values are the sender's, and the run starts the moment it lands.
        "device-pair" if source.is_app() => {
            crate::device_pair::args_of(get("url"), get("pair")).map(Link::DevicePair)
        }
        "device-pair" => None,
        // From any page, since it only ever asks (browser/asking.rs). What the workspace calls the sandbox is taken from
        // the workspace alone: a stranger's word for it would name the page the app opens on it later.
        "browser-pair" => {
            let id = get("sandbox").filter(|id| source.is_app() && is_sandbox_id(id));
            crate::browser::sandboxes::offered(&get("code")?, id).map(Link::BrowserPair)
        }
        "sandbox-wakes" => source.is_app().then_some(Link::SandboxWakes),
        "machine-face"
            if matches!(
                source,
                Source::App {
                    window: crate::windows::WORKSPACE
                }
            ) =>
        {
            Some(Link::MachineFace)
        }
        "machine-face" => None,
        "process" if from_workspace(source) => Some(Link::Process(if get("hello").is_some() {
            ProcessLink::Hello
        } else if let Some(id) = get("clear") {
            ProcessLink::Clear(id).filter_id()?
        } else {
            let raw: serde_json::Value = serde_json::from_str(&get("report")?).ok()?;
            ProcessLink::Report(Box::new(crate::processes::read(&raw)?))
        })),
        "process" => None,
        "process-act" if from_workspace(source) => {
            let id = get("id").filter(|id| crate::processes::is_id(id))?;
            let act = get("act").filter(|act| crate::processes::is_action(act))?;
            let need = match get("need") {
                Some(need) if crate::processes::is_need_id(&need) => Some(need),
                Some(_) => return None,
                None => None,
            };
            Some(Link::ProcessAct { id, act, need })
        }
        "process-act" => None,
        "auth" => Some(Link::Auth(AuthArgs {
            handoff: get("handoff")?,
            state: get("state")?,
            profile: get("profile").filter(|name| PROFILES.contains(&name.as_str())),
        })),
        // The page's own title bar. App-window only, and one verb per press — an unknown verb is a page newer
        // than this app, which is the ordinary skew between the two and is answered by doing nothing.
        "window" if source.window().is_some() => Some(Link::Window(match get("do")?.as_str() {
            "ready" => WindowVerb::Ready {
                screen_follows: get("screen").as_deref() == Some("later"),
            },
            "drawn" => WindowVerb::Drawn,
            "minimize" => WindowVerb::Minimize,
            "maximize" => WindowVerb::Maximize,
            "close" => WindowVerb::Close {
                confirmed: switch(get("confirmed"))?,
            },
            "dirty" => WindowVerb::Dirty(switch(Some(get("value")?))?),
            "drag" => WindowVerb::Drag,
            "raise" => WindowVerb::Raise,
            "fullscreen" => WindowVerb::Fullscreen(switch(Some(get("value")?))?),
            "fit" => WindowVerb::Fit(get("width")?.parse().ok()?),
            "mode" => WindowVerb::Mode(
                crate::state::Mode::parse(&get("mode")?)?,
                get("look").and_then(|look| crate::state::Look::parse(&look)),
            ),
            "shown" => WindowVerb::Shown(get("sandbox").filter(|id| is_sandbox_id(id))?),
            "at" => WindowVerb::At(get("sandbox").filter(|id| is_sandbox_id(id))),
            "prefs" => WindowVerb::Prefs(crate::windows::prefs::values_of(&get("values")?)?),
            "stay" => WindowVerb::Stay,
            _ => return None,
        })),
        "window" => None,
        "first-task" if source.is_app() => {
            let id = get("id").filter(|id| is_task_id(id))?;
            let failed = match get("do")?.as_str() {
                "sent" => None,
                "failed" => Some(plain_words(&get("reason").unwrap_or_default())),
                _ => return None,
            };
            Some(Link::FirstTask(FirstTaskLink { id, failed }))
        }
        "first-task" => None,
        "passwords" => Some(Link::Passwords {
            entry: get("entry").filter(|name| crate::keyring::valid_name(name).is_ok()),
            requests: get("view").as_deref() == Some("requests"),
        }),
        "repair" => Some(Link::Repair(RepairLink {
            slug: get("slug").filter(|slug| is_slug(slug)),
            from: get("from").filter(|from| {
                matches!(
                    from.as_str(),
                    "recovery" | "setup" | "tray" | "link" | "agents"
                )
            }),
            reason: get("reason").map(|reason| plain_words(&reason)),
        })),
        _ => None,
    }
}

/// A yes/no a window link carries: `1` or `0`, absent being no. Any other spelling is not an answer, and the
/// link carrying it is dropped rather than guessed at.
fn switch(value: Option<String>) -> Option<bool> {
    match value.as_deref() {
        None | Some("0") => Some(false),
        Some("1") => Some(true),
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hosted editor's "Manage on this computer": the app on Passwords, at the password named when its name is one.
    #[test]
    fn a_passwords_link_opens_the_app_on_one_password() {
        assert_eq!(
            parse_link("intentic://passwords?entry=GITHUB_COM", Source::External),
            Some(Link::Passwords {
                entry: Some("GITHUB_COM".to_string()),
                requests: false
            })
        );
        assert_eq!(
            parse_link("intentic://passwords", Source::External),
            Some(Link::Passwords {
                entry: None,
                requests: false
            })
        );
        // The Secrets view's want row: an agent's ask, answered under Requests. Any other view opens the list.
        assert_eq!(
            parse_link("intentic://passwords?view=requests", Source::External),
            Some(Link::Passwords {
                entry: None,
                requests: true
            })
        );
        assert_eq!(
            parse_link("intentic://passwords?view=..%2Fdevice", Source::External),
            Some(Link::Passwords {
                entry: None,
                requests: false
            })
        );
        // A name no keyring entry could have is dropped, never carried into the route.
        assert_eq!(
            parse_link(
                "intentic://passwords?entry=..%2Fdevice%3Fx%3D1",
                Source::External
            ),
            Some(Link::Passwords {
                entry: None,
                requests: false
            })
        );
    }

    #[test]
    fn external_shell_links_only_navigate() {
        assert_eq!(
            parse_link("intentic://shell?open=device", Source::External),
            Some(Link::Shell(ShellTarget::Device))
        );
        let settings = |link: &str| match parse_link(link, Source::External) {
            Some(Link::Shell(ShellTarget::Settings { section })) => Some(section),
            _ => None,
        };
        assert_eq!(settings("intentic://shell?open=settings"), Some(None));
        for section in SettingsSection::ALL {
            assert_eq!(
                settings(&format!(
                    "intentic://shell?open=settings&at={}",
                    section.word()
                )),
                Some(Some(section))
            );
        }
        // This device's cards, as a page from before the system settings names them; the dock's way to the section that
        // says which sandbox is in it among them.
        for (card, section) in [
            ("system", SettingsSection::System),
            ("network", SettingsSection::Network),
            ("sound", SettingsSection::Sound),
            ("screen", SettingsSection::Windows),
        ] {
            assert_eq!(
                settings(&format!("intentic://shell?open=device&card={card}")),
                Some(Some(section))
            );
        }
        assert_eq!(
            parse_link(
                "intentic://shell?open=sandbox&id=box_2&at=agents",
                Source::External
            ),
            Some(Link::Shell(ShellTarget::Sandbox {
                id: "box_2".into(),
                at: SandboxAt::Agents
            }))
        );
        let opens = |link: &str| match parse_link(link, Source::External) {
            Some(Link::Shell(target)) => Some(target),
            _ => None,
        };
        let sandbox = |at: SandboxAt| {
            Some(ShellTarget::Sandbox {
                id: "box".into(),
                at,
            })
        };
        let app = |app: &str, view: Option<&str>| SandboxAt::App {
            app: app.into(),
            view: view.map(str::to_string),
        };
        assert_eq!(
            opens("intentic://shell?open=sandbox&id=box"),
            sandbox(SandboxAt::Home)
        );
        assert_eq!(
            opens("intentic://shell?open=sandbox&id=box&app=pipelines"),
            sandbox(app("pipelines", None))
        );
        assert_eq!(
            opens("intentic://shell?open=sandbox&app=x-2&view=runs.v2_all-of-them&id=box"),
            sandbox(app("x-2", Some("runs.v2_all-of-them")))
        );
        assert_eq!(
            opens(&format!(
                "intentic://shell?open=sandbox&id=box&app={}&view={}",
                "a".repeat(64),
                "V".repeat(100)
            )),
            sandbox(app(&"a".repeat(64), Some(&"V".repeat(100))))
        );
        assert_eq!(
            opens("intentic://shell?open=sandbox&id=box&page=board"),
            sandbox(SandboxAt::Page("board".into()))
        );
        assert_eq!(
            opens("intentic://shell?open=sandbox&page=ext/komodo/main&id=box"),
            sandbox(SandboxAt::Page("ext/komodo/main".into()))
        );
        for page in [
            "",
            "../settings",
            "/board",
            "board/",
            "a//b",
            "a/b/c/d/e",
            "board?x=1",
            "board#top",
        ] {
            assert_eq!(
                opens(&format!(
                    "intentic://shell?open=sandbox&id=box&page={}",
                    url::form_urlencoded::byte_serialize(page.as_bytes()).collect::<String>()
                )),
                None,
                "{page}"
            );
        }
        // A page is the whole of where: never beside agents or an app.
        assert_eq!(
            opens("intentic://shell?open=sandbox&id=box&page=board&at=agents"),
            None
        );
        assert_eq!(
            opens("intentic://shell?open=sandbox&id=box&page=board&app=komodo"),
            None
        );
        assert_eq!(
            opens("intentic://shell?open=desktop"),
            Some(ShellTarget::Desktop)
        );
        for link in [
            "intentic://shell?open=reboot",
            // The desktop is the desktop: no card, no sandbox, nothing else to say.
            "intentic://shell?open=desktop&card=sound",
            "intentic://shell?open=desktop&id=box",
            "intentic://shell?open=desktop&open=device",
            "intentic://shell?open=device&command=reboot",
            "intentic://shell?open=device&card=reboot",
            "intentic://shell?open=device&card=sound&card=network",
            // The settings open at a section and change nothing.
            "intentic://shell?open=settings&at=reboot",
            "intentic://shell?open=settings&at=",
            "intentic://shell?open=settings&at=sound&at=network",
            "intentic://shell?open=settings&card=sound",
            "intentic://shell?open=settings&at=sound&id=box",
            "intentic://shell?open=device&card=displays",
            "intentic://shell?open=sandbox&id=box&card=sound",
            "intentic://shell?open=sandbox&id=box&at=terminal",
            "intentic://shell?open=sandbox&id=../box",
            "intentic://shell?open=sandbox&id=box&id=other",
            "intentic://shell?open=device&open=sandbox",
            "intentic://shell/anything?open=device",
            "intentic://shell?open=device#reboot",
            "intentic://shell?open=sandbox&id=box&url=https://elsewhere.test",
            // An app by its id alone, and a view only of an app.
            "intentic://shell?open=sandbox&id=box&app=Pipelines",
            "intentic://shell?open=sandbox&id=box&app=pipe_lines",
            "intentic://shell?open=sandbox&id=box&app=-pipelines",
            "intentic://shell?open=sandbox&id=box&app=..",
            "intentic://shell?open=sandbox&id=box&app=..%2Fsettings",
            "intentic://shell?open=sandbox&id=box&app=pipe%2Flines",
            "intentic://shell?open=sandbox&id=box&app=",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=..",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=.hidden",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=runs%2F..%2F..",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=runs/1",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=runs%3Fx%3D1",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=",
            "intentic://shell?open=sandbox&id=box&view=runs",
            "intentic://shell?open=sandbox&id=box&at=agents&view=runs",
            "intentic://shell?open=sandbox&id=box&app=pipelines&at=agents",
            "intentic://shell?open=sandbox&id=box&at=agents&app=pipelines",
            "intentic://shell?open=sandbox&id=box&app=pipelines&app=terminal",
            "intentic://shell?open=sandbox&id=box&app=pipelines&view=a&view=b",
            "intentic://shell?open=sandbox&app=pipelines",
            "intentic://shell?open=sandbox&id=box&app=pipelines&status=hello",
            // There is no browser's Space any more (Intentic OS's screen has no browser): not a shell link.
            "intentic://shell?open=web",
        ] {
            assert_eq!(parse_link(link, Source::External), None, "{link}");
        }
        assert_eq!(
            opens(&format!(
                "intentic://shell?open=sandbox&id=box&app={}",
                "a".repeat(65)
            )),
            None
        );
        assert_eq!(
            opens(&format!(
                "intentic://shell?open=sandbox&id=box&app=a&view={}",
                "v".repeat(101)
            )),
            None
        );
    }

    /// A sign's panel, under the sign: its word and where it hangs, each once, in pixels on a screen, and nothing else.
    #[test]
    fn a_panel_link_names_its_panel_and_where_it_hangs_and_nothing_else() {
        let panel = |link: &str| match parse_link(link, Source::External) {
            Some(Link::Shell(ShellTarget::Panel { panel, anchor })) => Some((panel, anchor)),
            _ => None,
        };
        assert_eq!(
            panel("intentic://shell?panel=sound&x=1712.5&y=36&w=1920"),
            Some((
                OsPanel::Sound,
                PanelAnchor {
                    x: 1712.5,
                    y: 36.0,
                    width: 1920.0
                }
            ))
        );
        for (word, named) in [
            ("network", OsPanel::Network),
            ("sound", OsPanel::Sound),
            ("power", OsPanel::Power),
            ("update", OsPanel::Update),
        ] {
            let link = format!("intentic://shell?w=1280&y=0&x=0&panel={word}");
            assert_eq!(panel(&link).map(|(panel, _)| panel), Some(named), "{link}");
            assert_eq!(named.word(), word);
        }
        assert_eq!(
            panel("intentic://shell?panel=power&x=20000&y=20000&w=20000").map(|(_, at)| at),
            Some(PanelAnchor {
                x: 20000.0,
                y: 20000.0,
                width: 20000.0
            })
        );
        for link in [
            "intentic://shell?panel=wifi&x=10&y=36&w=1920",
            "intentic://shell?panel=Sound&x=10&y=36&w=1920",
            "intentic://shell?panel=&x=10&y=36&w=1920",
            "intentic://shell?panel=sound&panel=network&x=10&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&x=11&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&y=36&w=1920&w=1280",
            // Where it hangs, all of it.
            "intentic://shell?panel=sound",
            "intentic://shell?panel=sound&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&w=1920",
            "intentic://shell?panel=sound&x=10&y=36",
            // A number of pixels on a screen.
            "intentic://shell?panel=sound&x=-1&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&y=-0.5&w=1920",
            "intentic://shell?panel=sound&x=20000.5&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&y=36&w=1e9",
            "intentic://shell?panel=sound&x=NaN&y=36&w=1920",
            "intentic://shell?panel=sound&x=inf&y=36&w=1920",
            "intentic://shell?panel=sound&x=infinity&y=36&w=1920",
            "intentic://shell?panel=sound&x=ten&y=36&w=1920",
            "intentic://shell?panel=sound&x=&y=36&w=1920",
            "intentic://shell?panel=sound&x=10px&y=36&w=1920",
            // A panel goes nowhere else, and nothing rides on it.
            "intentic://shell?panel=sound&open=device&x=10&y=36&w=1920",
            "intentic://shell?open=device&panel=sound&x=10&y=36&w=1920",
            "intentic://shell?panel=sound&x=10&y=36&w=1920&card=sound",
            "intentic://shell?panel=sound&x=10&y=36&w=1920&status=hello",
            "intentic://shell?panel=sound&x=10&y=36&w=1920&url=https://elsewhere.test",
            "intentic://shell?panel=sound&x=10&y=36&w=1920#x",
            "intentic://shell/panel?panel=sound&x=10&y=36&w=1920",
            // And the coordinates mean nothing without one.
            "intentic://shell?open=device&x=10&y=36&w=1920",
            "intentic://shell?open=device&card=sound&x=10",
            "intentic://shell?open=desktop&x=10",
            "intentic://shell?open=sandbox&id=box&x=10",
            "intentic://shell?open=sandbox&id=box&panel=sound",
            "intentic://shell?x=10&y=36&w=1920",
        ] {
            assert_eq!(parse_link(link, Source::External), None, "{link}");
            assert_eq!(parse_link(link, APP), None, "{link}");
        }
    }

    /// This computer's own window draws the system bar on Intentic OS, so its presses are heard from it: they only move
    /// the screen. A folder's window draws no such bar, and is still heard on nothing but its own bar and folder.
    #[test]
    fn this_computers_window_presses_the_system_bar() {
        let home = Source::Files {
            window: crate::windows::HOME,
        };
        assert_eq!(
            parse_link("intentic://shell?open=settings&at=sound", home),
            Some(Link::Shell(ShellTarget::Settings {
                section: Some(SettingsSection::Sound)
            }))
        );
        assert_eq!(
            parse_link("intentic://shell?open=sandbox&id=box", home),
            Some(Link::Shell(ShellTarget::Sandbox {
                id: "box".into(),
                at: SandboxAt::Home
            }))
        );
        assert_eq!(
            parse_link("intentic://shell?open=desktop", home),
            Some(Link::Shell(ShellTarget::Desktop))
        );
        let sound = Some(Link::Shell(ShellTarget::Panel {
            panel: OsPanel::Sound,
            anchor: PanelAnchor {
                x: 1700.0,
                y: 36.0,
                width: 1920.0,
            },
        }));
        let panel = "intentic://shell?panel=sound&x=1700&y=36&w=1920";
        assert_eq!(parse_link(panel, home), sound);
        // And from the workspace's own page, which draws the same bar.
        assert_eq!(parse_link(panel, APP), sound);
        for link in [
            "intentic://shell?open=desktop",
            "intentic://shell?open=device",
            "intentic://shell?open=device&card=sound",
            "intentic://shell?open=sandbox&id=box",
            panel,
        ] {
            assert_eq!(
                parse_link(link, Source::Files { window: "files-1" }),
                None,
                "{link}"
            );
        }
        // Still nothing but the shell's own: a setup or a sign-in is not heard from it for being This computer.
        assert_eq!(parse_link("intentic://signin", home), None);
    }

    /// The system bar's hello, from the app's own pages: the workspace's and every local window's, which are otherwise
    /// heard on nothing but their own bar and folder. Exactly `status=hello`, and never from outside.
    #[test]
    fn a_page_asks_for_the_system_status_and_nothing_else_rides_on_it() {
        let hello = "intentic://shell?status=hello";
        for source in [
            APP,
            Source::App {
                window: "floating-agents",
            },
            Source::Files {
                window: crate::windows::HOME,
            },
            Source::Files { window: "files-1" },
        ] {
            assert_eq!(parse_link(hello, source), Some(Link::ShellStatus));
        }
        assert_eq!(parse_link(hello, Source::External), None);
        for link in [
            "intentic://shell?status=hello&open=device",
            "intentic://shell?open=device&status=hello",
            "intentic://shell?status=hello&status=hello",
            "intentic://shell?status=bye",
            "intentic://shell?status=",
            "intentic://shell?status=hello#x",
            "intentic://shell/status?status=hello",
            "intentic://shell?status=hello&url=https://elsewhere.test",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
            assert_eq!(
                parse_link(link, Source::Files { window: "files-1" }),
                None,
                "{link}"
            );
        }
        // A local window's other shell links are still not heard.
        assert_eq!(
            parse_link(
                "intentic://shell?open=device",
                Source::Files { window: "files-1" }
            ),
            None
        );
    }

    /// The browser's strip is the system bar where its window is the screen, and nothing else of a local window's is its.
    #[test]
    fn the_browsers_strip_presses_what_the_system_bar_does_and_no_more() {
        let strip = Source::Files {
            window: "browser-4",
        };
        for link in [
            "intentic://shell?panel=sound&x=1712.5&y=36&w=1920",
            "intentic://shell?open=device",
            "intentic://shell?open=settings",
        ] {
            assert!(
                matches!(parse_link(link, strip), Some(Link::Shell(_))),
                "{link}"
            );
        }
        assert_eq!(
            parse_link("intentic://shell?status=hello", strip),
            Some(Link::ShellStatus)
        );
        for link in ["intentic://badge?count=2", "intentic://roster?list=[]"] {
            assert_eq!(parse_link(link, strip), None, "{link}");
        }
    }

    /// A peek at a web page the docked sandbox's browser could not open: from the app's own pages alone, never from
    /// outside nor from a window on a folder (This computer's included, which may press the bar's other shell links),
    /// an http or https address whole, and nothing beside it.
    #[test]
    fn a_peek_is_the_app_pages_own_and_only_at_a_web_page() {
        let page = "https://example.test/a?b=c#top";
        let link = crate::shell::docked_browser::peek_link(&url::Url::parse(page).unwrap());
        for source in [
            APP,
            Source::App {
                window: "floating-agents",
            },
        ] {
            assert_eq!(
                parse_link(&link, source),
                Some(Link::ShellPeek(url::Url::parse(page).unwrap()))
            );
        }
        for source in [
            Source::External,
            Source::Files {
                window: crate::windows::HOME,
            },
            Source::Files { window: "files-1" },
        ] {
            assert_eq!(parse_link(&link, source), None);
        }
        assert_eq!(
            parse_link("intentic://shell?peek=http://localhost:5173/", APP),
            Some(Link::ShellPeek(
                url::Url::parse("http://localhost:5173/").unwrap()
            ))
        );
        for link in [
            "intentic://shell?peek=",
            "intentic://shell?peek=not%20a%20url",
            "intentic://shell?peek=file:///etc/passwd",
            "intentic://shell?peek=javascript:alert(1)",
            "intentic://shell?peek=intentic://shell?open=desktop",
            "intentic://shell?peek=mailto:a@b.test",
            "intentic://shell?peek=data:text/html,hi",
            "intentic://shell?peek=https://a.test/&peek=https://b.test/",
            "intentic://shell?peek=https://a.test/&open=desktop",
            "intentic://shell?open=desktop&peek=https://a.test/",
            "intentic://shell?status=hello&peek=https://a.test/",
            "intentic://shell?url=https://a.test/",
            "intentic://shell/peek?peek=https://a.test/",
            "intentic://shell?peek=https://a.test/#x",
            "intentic://shell:1?peek=https://a.test/",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
        }
    }

    /* The app's own workspace window, which is where every in-app link in these tests comes from. */
    const APP: Source<'static> = Source::App {
        window: crate::windows::WORKSPACE,
    };

    fn setup_of(url: &str) -> Option<SetupArgs> {
        match parse_link(url, APP)? {
            Link::Setup { args, .. } => Some(*args),
            _ => None,
        }
    }

    #[test]
    fn parses_a_full_setup_link() {
        let args = setup_of(
            "intentic://setup?code=abc123&sandbox=sbx_7&name=My%20Sandbox&syncDir=%7E%2Fintentic%2Fwork&platform=https%3A%2F%2Fapi.intentic.dev",
        )
        .unwrap();
        assert_eq!(args.code, "abc123");
        assert_eq!(args.sandbox_id.as_deref(), Some("sbx_7"));
        assert_eq!(args.name.as_deref(), Some("My Sandbox"));
        assert_eq!(args.sync_dir.as_deref(), Some("~/intentic/work"));
        assert_eq!(
            args.platform_url.as_deref(),
            Some("https://api.intentic.dev")
        );
        assert_eq!(args.cf_token, None);
        assert_eq!(args.profile, None, "no profile on the link is none");
    }

    /// The profile the code was minted with rides the link, so a code the app mints later asks for the same one.
    #[test]
    fn a_setup_link_carries_a_known_profile_and_drops_anything_else() {
        let desk = setup_of("intentic://setup?code=abc&sandbox=sbx_7&profile=desk").unwrap();
        assert_eq!(desk.profile.as_deref(), Some("desk"));
        let forged = setup_of("intentic://setup?code=abc&sandbox=sbx_7&profile=..%2Fevil").unwrap();
        assert_eq!(forged.profile, None);
    }

    /// The workspace's Home draws an install it started on its own page, so its link asks the app to stay out of
    /// sight; nothing else may: an outside link always comes forward, to be confirmed.
    #[test]
    fn only_the_apps_own_window_keeps_a_setup_out_of_sight() {
        let stays = |url: &str, source| match parse_link(url, source) {
            Some(Link::Setup { stay, .. }) => stay,
            other => panic!("expected a setup link, got {other:?}"),
        };
        assert!(stays("intentic://setup?code=abc&stay=1", APP));
        assert!(!stays("intentic://setup?code=abc", APP));
        assert!(!stays("intentic://setup?code=abc&stay=yes", APP));
        assert!(!stays("intentic://setup?code=abc&stay=1", Source::External));
    }

    #[test]
    fn parses_a_signin_request() {
        assert_eq!(
            parse_link("intentic://signin", APP),
            Some(Link::SignIn {
                switch_account: false
            })
        );
    }

    /* The press that means "not this account" — dropped here, it becomes a sign-in that repeats itself. */
    #[test]
    fn parses_a_signin_that_asks_for_a_different_account() {
        assert_eq!(
            parse_link("intentic://signin?switch=1", APP),
            Some(Link::SignIn {
                switch_account: true
            })
        );
    }

    #[test]
    fn parses_all_three_recreate_modes() {
        assert_eq!(
            parse_link("intentic://recreate?slug=sandbox-abc", APP),
            Some(Link::Recreate(RecreateArgs {
                slug: "sandbox-abc".into(),
                hash: None,
                rollback: false
            }))
        );
        assert_eq!(
            parse_link("intentic://recreate?slug=sandbox-abc&hash=deadbeef", APP),
            Some(Link::Recreate(RecreateArgs {
                slug: "sandbox-abc".into(),
                hash: Some("deadbeef".into()),
                rollback: false
            }))
        );
        assert_eq!(
            parse_link("intentic://recreate?slug=sandbox-abc&rollback=1", APP),
            Some(Link::Recreate(RecreateArgs {
                slug: "sandbox-abc".into(),
                hash: None,
                rollback: true
            }))
        );
    }

    /// A recreate acts on the container the moment it lands — no requirements pass, no card, nothing to
    /// answer — so an external one would let any page a reader visits restart their sandbox onto a rollback
    /// image or a digest the sender chose. The whole link is refused, as `sync` is.
    #[test]
    fn a_recreate_link_from_outside_the_app_is_refused_entirely() {
        for link in [
            "intentic://recreate?slug=sandbox-abc",
            "intentic://recreate?slug=sandbox-abc&hash=deadbeef",
            "intentic://recreate?slug=sandbox-abc&rollback=1",
        ] {
            assert_eq!(parse_link(link, Source::External), None, "{link}");
        }
    }

    /// Two destinations in one link is a caller's bug; the rollback wins and the digest is dropped, rather than
    /// the run quietly becoming a rebuild of an overlay nobody asked for.
    #[test]
    fn a_rollback_link_drops_any_digest_riding_with_it() {
        assert_eq!(
            parse_link(
                "intentic://recreate?slug=sandbox-abc&hash=deadbeef&rollback=1",
                APP
            ),
            Some(Link::Recreate(RecreateArgs {
                slug: "sandbox-abc".into(),
                hash: None,
                rollback: true
            }))
        );
    }

    /// The recovery panel's button, with the fix code that mirrors the run on that panel and without one; from any of
    /// the app's own windows, as every app link is.
    #[test]
    fn parses_a_fix_link_with_and_without_its_code() {
        assert_eq!(
            parse_link("intentic://fix?slug=sandbox-3f2a9c1d7e4b&code=Xy_9-k2", APP),
            Some(Link::Fix(FixArgs {
                slug: "sandbox-3f2a9c1d7e4b".into(),
                code: Some("Xy_9-k2".into()),
            }))
        );
        assert_eq!(
            parse_link("intentic://fix?slug=work", APP),
            Some(Link::Fix(FixArgs {
                slug: "work".into(),
                code: None,
            }))
        );
        // An empty value is no value, as on every link: a fix the panel does not mirror.
        assert_eq!(
            parse_link("intentic://fix?slug=work&code=", APP),
            Some(Link::Fix(FixArgs {
                slug: "work".into(),
                code: None,
            }))
        );
        assert_eq!(
            parse_link(
                "intentic://fix?slug=work&code=abc",
                Source::App {
                    window: "floating-chat"
                }
            ),
            Some(Link::Fix(FixArgs {
                slug: "work".into(),
                code: Some("abc".into()),
            }))
        );
    }

    /// A fix runs a command the moment it lands, so only the app's own windows may ask for one: not a page in the
    /// user's browser, and not a document in a local window.
    #[test]
    fn a_fix_link_from_outside_the_app_or_a_local_window_is_refused() {
        for link in [
            "intentic://fix?slug=work",
            "intentic://fix?slug=work&code=abc123",
        ] {
            assert_eq!(parse_link(link, Source::External), None, "{link}");
            assert_eq!(parse_link(link, FILES), None, "{link}");
        }
    }

    /// "Ask an agent on this computer", from the offline page or the recovery panel: with the sandbox it was about,
    /// or with none. A slug that is not one is left out rather than put into the reader's first message, and the link
    /// is heard only from the app's own windows.
    #[test]
    fn an_agent_here_link_carries_the_sandbox_it_was_about() {
        assert_eq!(
            parse_link("intentic://agent-here?slug=work", APP),
            Some(Link::AgentHere {
                slug: Some("work".into())
            })
        );
        assert_eq!(
            parse_link("intentic://agent-here", APP),
            Some(Link::AgentHere { slug: None })
        );
        assert_eq!(
            parse_link("intentic://agent-here?slug=--rm", APP),
            Some(Link::AgentHere { slug: None })
        );
        assert_eq!(
            parse_link("intentic://agent-here?slug=work", Source::External),
            None
        );
        assert_eq!(parse_link("intentic://agent-here?slug=work", FILES), None);
    }

    /// A device pairing from a device's card in the app's own window; from outside the app or a local window, nothing.
    #[test]
    fn a_device_pair_link_is_heard_only_from_the_apps_own_windows() {
        let link = "intentic://device-pair?url=https%3A%2F%2Fsandbox-3f2a9c1d7e4b.sbx.intentic.dev&pair=pK3_x9-Qa7Zr2LmN4tYv";
        assert_eq!(
            parse_link(link, APP),
            Some(Link::DevicePair(crate::device_pair::DevicePairArgs {
                url: "https://sandbox-3f2a9c1d7e4b.sbx.intentic.dev".into(),
                pair: "pK3_x9-Qa7Zr2LmN4tYv".into(),
            }))
        );
        assert_eq!(parse_link(link, Source::External), None);
        assert_eq!(parse_link(link, FILES), None);
        assert_eq!(
            parse_link("intentic://device-pair?url=https%3A%2F%2Fx.test", APP),
            None
        );
    }

    /// A sandbox at the browser's door may come from any page, and is only ever asked about; its id is the workspace's to
    /// say, and a code that is not one is no link.
    #[test]
    fn a_browser_pair_link_is_heard_from_anywhere_and_named_by_the_workspace_alone() {
        let link = "intentic://browser-pair?code=ixb1_eyJ1cmwiOiJodHRwczovL3NhbmRib3gtMS5zYnguaW50ZW50aWMuZGV2IiwidG9rZW4iOiJwSzNfeDktUWE3WnIyTG1ONHRZdiIsIm5hbWUiOiJaYcW8w7PFgsSHIn0&sandbox=box_1";
        let id_from = |source| match parse_link(link, source) {
            Some(Link::BrowserPair(offered)) => {
                assert_eq!(offered.url, "https://sandbox-1.sbx.intentic.dev");
                Some(offered.id)
            }
            _ => None,
        };
        assert_eq!(id_from(APP), Some(Some("box_1".into())));
        assert_eq!(id_from(Source::External), Some(None));
        assert_eq!(id_from(FILES), None);
        assert_eq!(
            parse_link("intentic://browser-pair?code=ixb1_e30", APP),
            None
        );
        assert_eq!(parse_link("intentic://browser-pair", APP), None);
    }

    /// A collection of this computer's wake requests runs `ic` the moment it lands, so only the app's own windows may
    /// ask for one; and it names nothing, so whatever rides along is ignored rather than handed on.
    #[test]
    fn a_sandbox_wakes_link_is_heard_only_from_the_apps_own_windows() {
        assert_eq!(
            parse_link("intentic://sandbox-wakes", APP),
            Some(Link::SandboxWakes)
        );
        assert_eq!(
            parse_link("intentic://sandbox-wakes?slug=work", APP),
            Some(Link::SandboxWakes)
        );
        assert_eq!(
            parse_link("intentic://sandbox-wakes", Source::External),
            None
        );
        assert_eq!(parse_link("intentic://sandbox-wakes", FILES), None);
    }

    /// The hosted page's way to this computer's sandboxes moves the workspace window, so only the workspace window may
    /// ask: not a floating panel of the same page, not a local window, not a stranger's link. It names nothing.
    #[test]
    fn a_machine_face_link_is_heard_only_from_the_workspace_window() {
        let workspace = Source::App {
            window: crate::windows::WORKSPACE,
        };
        assert_eq!(
            parse_link("intentic://machine-face", workspace),
            Some(Link::MachineFace)
        );
        assert_eq!(
            parse_link("intentic://machine-face?sandbox=x", workspace),
            Some(Link::MachineFace)
        );
        assert_eq!(
            parse_link(
                "intentic://machine-face",
                Source::App {
                    window: "floating-chat"
                }
            ),
            None
        );
        assert_eq!(
            parse_link("intentic://machine-face", Source::External),
            None
        );
        assert_eq!(parse_link("intentic://machine-face", FILES), None);
    }

    /// Both values reach `ic`'s command line, so a slug or a code that is not a plain token drops the whole link,
    /// and a link with no slug is none: a slug-less `ic sandbox fix` would pick the machine's only sandbox itself.
    #[test]
    fn a_fix_link_carrying_a_value_it_may_not_is_no_link() {
        for link in [
            "intentic://fix",
            "intentic://fix?code=abc",
            "intentic://fix?slug=-rf",
            "intentic://fix?slug=--code",
            "intentic://fix?slug=_work",
            "intentic://fix?slug=a%2Fb",
            "intentic://fix?slug=..",
            "intentic://fix?slug=a.b",
            "intentic://fix?slug=a%20b",
            "intentic://fix?slug=a%3Bb",
            "intentic://fix?slug=a%0Ab",
            "intentic://fix?slug=work&code=--accept",
            "intentic://fix?slug=work&code=-x",
            "intentic://fix?slug=work&code=a%20b",
            "intentic://fix?slug=work&code=a%2Fb",
            "intentic://fix?slug=work&code=a.b",
            "intentic://fix?slug=work&code=a%2Cb",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
        }
        let longest = format!("intentic://fix?slug={}", "a".repeat(63));
        assert!(matches!(parse_link(&longest, APP), Some(Link::Fix(_))));
        let too_long = format!("intentic://fix?slug={}", "a".repeat(64));
        assert_eq!(parse_link(&too_long, APP), None);
        let longest_code = format!("intentic://fix?slug=work&code={}", "c".repeat(64));
        assert!(matches!(parse_link(&longest_code, APP), Some(Link::Fix(_))));
        let too_long_code = format!("intentic://fix?slug=work&code={}", "c".repeat(65));
        assert_eq!(parse_link(&too_long_code, APP), None);
    }

    /* THE ONE LINK THAT ENDS THE PROCESS, so it is the one link only this app's own window may send. */
    #[test]
    fn only_this_apps_own_window_can_ask_it_to_replace_itself() {
        assert_eq!(parse_link("intentic://update", APP), Some(Link::Update));
        assert_eq!(parse_link("intentic://update", Source::External), None);
    }

    /// The way back to this computer's face is the app's own window's to ask for, exactly like the update.
    #[test]
    fn the_launcher_link_is_honoured_from_the_app_and_refused_from_outside() {
        assert_eq!(
            parse_link("intentic://launcher", APP),
            Some(Link::Launcher {
                to: LauncherTo::Device
            })
        );
        assert_eq!(
            parse_link("intentic://launcher?to=files", APP),
            Some(Link::Launcher {
                to: LauncherTo::Files { rail: None }
            })
        );
        // The rail the workspace had at the press rides along, for This computer to come up wearing; any other word
        // is none, and the window keeps the rail it has.
        assert_eq!(
            parse_link("intentic://launcher?to=files&rail=unrolled", APP),
            Some(Link::Launcher {
                to: LauncherTo::Files {
                    rail: Some(Rail::Unrolled)
                }
            })
        );
        assert_eq!(
            parse_link("intentic://launcher?to=files&rail=folded", APP),
            Some(Link::Launcher {
                to: LauncherTo::Files {
                    rail: Some(Rail::Folded)
                }
            })
        );
        assert_eq!(
            parse_link("intentic://launcher?to=files&rail=sideways", APP),
            Some(Link::Launcher {
                to: LauncherTo::Files { rail: None }
            })
        );
        // This computer's Agents, its first screen (Home's first run's "Open This computer"), wearing the rail as Files
        // does; never the sign-in's `agent` below, one letter away.
        assert_eq!(
            parse_link("intentic://launcher?to=agents&rail=unrolled", APP),
            Some(Link::Launcher {
                to: LauncherTo::Agents {
                    rail: Some(Rail::Unrolled)
                }
            })
        );
        assert_eq!(
            parse_link("intentic://launcher?to=agents", APP),
            Some(Link::Launcher {
                to: LauncherTo::Agents { rail: None }
            })
        );
        // The way back from a sign-in that began on a folder: where it lands is worked out at the press (windows.rs).
        assert_eq!(
            parse_link("intentic://launcher?to=agent", APP),
            Some(Link::Launcher {
                to: LauncherTo::Agent
            })
        );
        // Anything else it might say is This device, as a bare link is.
        assert_eq!(
            parse_link("intentic://launcher?to=elsewhere", APP),
            Some(Link::Launcher {
                to: LauncherTo::Device
            })
        );
        assert_eq!(parse_link("intentic://launcher", Source::External), None);
    }

    /// The setup page taking a sandbox to a machine of ours stops the install this app runs for it: asked by the app's
    /// own window only, exactly like the update, and only for a sandbox named the way a row's id is.
    #[test]
    fn a_setup_stop_is_heard_from_the_app_only_and_names_its_sandbox() {
        let link = "intentic://setup-stop?sandbox=cmsandbox0001";
        assert_eq!(
            parse_link(link, APP),
            Some(Link::SetupStop {
                sandbox_id: "cmsandbox0001".into()
            })
        );
        assert_eq!(parse_link(link, Source::External), None);
        assert_eq!(parse_link(link, Source::Files { window: "files-1" }), None);
        for nothing in [
            "intentic://setup-stop",
            "intentic://setup-stop?sandbox=",
            "intentic://setup-stop?sandbox=..%2Fwork",
            "intentic://setup-stop?sandbox=a%20b",
        ] {
            assert_eq!(parse_link(nothing, APP), None, "{nothing}");
        }
        let too_long = format!("intentic://setup-stop?sandbox={}", "a".repeat(65));
        assert_eq!(parse_link(&too_long, APP), None);
    }

    fn roster_link(json: &str) -> String {
        format!(
            "intentic://roster?list={}",
            url::form_urlencoded::byte_serialize(json.as_bytes()).collect::<String>()
        )
    }

    /// The workspace's switcher, as the app keeps it for the local windows' switcher: every row, in its order.
    #[test]
    fn the_workspace_hands_over_its_sandboxes_and_nothing_else_can() {
        let json = r#"[{"id":"cm9x_01","name":"Shop: API","place":"cloud","shared":false},{"id":"b2","name":"Kasia's","place":"shared","shared":true,"image":"data:x"}]"#;
        assert_eq!(
            parse_link(&roster_link(json), APP),
            Some(Link::Roster(Roster {
                account: None,
                sandboxes: vec![
                    RosterEntry {
                        id: "cm9x_01".into(),
                        name: "Shop: API".into(),
                        place: "cloud".into(),
                        shared: false,
                        here: false,
                        image: None,
                    },
                    // A logo that is not an inline image is no logo.
                    RosterEntry {
                        id: "b2".into(),
                        name: "Kasia's".into(),
                        place: "shared".into(),
                        shared: true,
                        here: false,
                        image: None,
                    },
                ],
                docked: None,
            }))
        );
        // A sign-out empties it.
        assert_eq!(
            parse_link(&roster_link("[]"), APP),
            Some(Link::Roster(Roster::default()))
        );
        assert_eq!(parse_link(&roster_link(json), Source::External), None);
        assert_eq!(
            parse_link(&roster_link(json), Source::Files { window: "home" }),
            None
        );
        assert_eq!(parse_link("intentic://roster", APP), None);
    }

    /// Which sandboxes are awake (presence.rs), said by the page that can ask them and by no other: a local window's own
    /// page, or a link pressed in a browser, would otherwise light a dot nobody read.
    #[test]
    fn only_the_workspace_says_how_the_sandboxes_stand() {
        let link = |json: &str| {
            format!(
                "intentic://presence?list={}",
                url::form_urlencoded::byte_serialize(json.as_bytes()).collect::<String>()
            )
        };
        let one = link(r#"[{"id":"cm9x_01","presence":"awake"}]"#);
        assert_eq!(
            parse_link(&one, APP),
            crate::presence::list_of(r#"[{"id":"cm9x_01","presence":"awake"}]"#)
                .map(Link::Presence)
        );
        assert_eq!(parse_link(&link("[]"), APP), Some(Link::Presence(vec![])));
        assert_eq!(parse_link(&one, Source::External), None);
        assert_eq!(parse_link(&one, Source::Files { window: "home" }), None);
        assert_eq!(
            parse_link(
                &one,
                Source::App {
                    window: "someones-popup"
                }
            ),
            None
        );
        assert_eq!(parse_link(&link("not json"), APP), None);
        assert_eq!(parse_link("intentic://presence", APP), None);
    }

    /// Who is signed in rides beside the list: an address, and a name and an `https` avatar when there are any.
    #[test]
    fn the_account_rides_with_the_sandboxes_and_only_in_its_shape() {
        let with = |account: &str| {
            format!(
                "{}&account={}",
                roster_link("[]"),
                url::form_urlencoded::byte_serialize(account.as_bytes()).collect::<String>()
            )
        };
        assert_eq!(
            parse_link(
                &with(
                    r#"{"email":"ada@example.com","name":"Ada L","image":"https://lh3.example.com/a.png"}"#
                ),
                APP
            ),
            Some(Link::Roster(Roster {
                account: Some(RosterAccount {
                    email: "ada@example.com".into(),
                    name: Some("Ada L".into()),
                    image: Some("https://lh3.example.com/a.png".into()),
                }),
                sandboxes: Vec::new(),
                docked: None,
            }))
        );
        assert!(matches!(
            parse_link(&with(r#"{"email":"ada@example.com"}"#), APP),
            Some(Link::Roster(Roster {
                account: Some(RosterAccount {
                    name: None,
                    image: None,
                    ..
                }),
                ..
            }))
        ));
        // Out of shape, and the whole link goes: no address, an address that is not one, a line break in the name,
        // an avatar that is not an https address.
        for account in [
            r#"{"name":"Ada"}"#,
            r#"{"email":"ada example.com"}"#,
            r#"{"email":"ada@example.com","name":"Ada
L"}"#,
            r#"{"email":"ada@example.com","image":"data:image/png;base64,AAAA"}"#,
            r#"{"email":"ada@example.com","image":"http://lh3.example.com/a.png"}"#,
        ] {
            assert_eq!(parse_link(&with(account), APP), None, "{account}");
        }
    }

    /// A row's logo rides as the inline thumbnail the workspace drew, and is kept only as one: anything else, or one
    /// past the bound, goes alone, and the row and the list with it stay.
    #[test]
    fn a_rows_logo_rides_as_an_inline_image_and_goes_alone_when_it_is_not_one() {
        let thumbnail =
            "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
        let row = |image: &str| {
            roster_link(&format!(
                r#"[{{"id":"a","name":"Shop","place":"own","shared":false,"image":{image:?}}},{{"id":"b","name":"Lab","place":"device","shared":false}}]"#
            ))
        };
        let logos = |link: &str| match parse_link(link, APP) {
            Some(Link::Roster(roster)) => Some(
                roster
                    .sandboxes
                    .into_iter()
                    .map(|entry| entry.image)
                    .collect::<Vec<_>>(),
            ),
            _ => None,
        };
        assert_eq!(
            logos(&row(thumbnail)),
            Some(vec![Some(thumbnail.to_string()), None])
        );
        let largest = format!(
            "data:image/png;base64,{}",
            "A".repeat(ROSTER_IMAGE_MAX - 22)
        );
        assert_eq!(largest.len(), ROSTER_IMAGE_MAX);
        assert_eq!(
            logos(&row(&largest)),
            Some(vec![Some(largest.clone()), None])
        );
        for not_kept in [
            format!("{largest}A"),
            "https://cdn.example.com/logo.png".to_string(),
            "data:text/html;base64,PHNjcmlwdD4=".to_string(),
            "".to_string(),
        ] {
            assert_eq!(logos(&row(&not_kept)), Some(vec![None, None]), "{not_kept}");
        }
    }

    /// The sandbox in Intentic OS's dock rides beside the list by its platform id. Absent, nothing is docked: the reader
    /// took it off, and the roster kept replaces the one that named it. An id out of shape goes alone, the list with it
    /// staying, like a row's logo.
    #[test]
    fn the_docked_sandbox_rides_with_the_list_and_goes_alone_when_out_of_shape() {
        let json = r#"[{"id":"cm9x_01","name":"Shop","place":"own","shared":false}]"#;
        let docked = |link: &str| match parse_link(link, APP) {
            Some(Link::Roster(roster)) => Some((roster.sandboxes.len(), roster.docked)),
            _ => None,
        };
        assert_eq!(
            docked(&format!("{}&docked=cm9x_01", roster_link(json))),
            Some((1, Some("cm9x_01".to_string())))
        );
        assert_eq!(docked(&roster_link(json)), Some((1, None)));
        for out_of_shape in ["", "..%2Fbox", "a%20b", "box%3Bexec", &"b".repeat(65)] {
            assert_eq!(
                docked(&format!("{}&docked={out_of_shape}", roster_link(json))),
                Some((1, None)),
                "{out_of_shape}"
            );
        }
        // Kept in `roster.json` with the rest, and left out of it when nothing is docked.
        let Some(Link::Roster(roster)) =
            parse_link(&format!("{}&docked=cm9x_01", roster_link(json)), APP)
        else {
            panic!("a roster");
        };
        let written = serde_json::to_value(&roster).unwrap();
        assert_eq!(written["docked"], "cm9x_01");
        assert_eq!(serde_json::from_value::<Roster>(written).unwrap(), roster);
        let undocked = serde_json::to_value(Roster::default()).unwrap();
        assert!(undocked.get("docked").is_none());
        assert_eq!(
            serde_json::from_value::<Roster>(undocked).unwrap().docked,
            None
        );
    }

    /// One row the switcher could not draw honestly drops the list, rather than listing the rest as all of them.
    #[test]
    fn a_roster_with_one_malformed_row_is_dropped_whole() {
        let row = |id: &str, name: &str, place: &str| {
            roster_link(&format!(
                r#"[{{"id":"ok","name":"Fine","place":"own","shared":false}},{{"id":{id:?},"name":{name:?},"place":{place:?},"shared":false}}]"#
            ))
        };
        assert!(matches!(
            parse_link(&row("b", "Second", "device"), APP),
            Some(Link::Roster(roster)) if roster.sandboxes.len() == 2
        ));
        assert_eq!(parse_link(&row("../b", "Second", "own"), APP), None);
        assert_eq!(
            parse_link(&row(&"b".repeat(65), "Second", "own"), APP),
            None
        );
        assert_eq!(parse_link(&row("b", "", "own"), APP), None);
        assert_eq!(parse_link(&row("b", "line\nbreak", "own"), APP), None);
        assert_eq!(parse_link(&row("b", &"n".repeat(201), "own"), APP), None);
        assert_eq!(parse_link(&row("b", "Second", "Cloud"), APP), None);
        assert_eq!(parse_link(&row("b", "Second", ""), APP), None);
        assert_eq!(parse_link(&roster_link(r#"[{"id":"b"}]"#), APP), None);
        assert_eq!(parse_link(&roster_link("not json"), APP), None);
        let too_many = format!(
            "[{}]",
            vec![r#"{"id":"b","name":"B","place":"own","shared":false}"#; ROSTER_MAX + 1].join(",")
        );
        assert_eq!(parse_link(&roster_link(&too_many), APP), None);
    }

    #[test]
    fn parses_a_sync_enrollment_from_the_apps_own_window() {
        let Some(Link::Sync(args)) = parse_link(
            "intentic://sync?url=https%3A%2F%2Fsandbox-abc.example.dev&pair=tok123&name=My%20Sandbox&takeover=1",
            APP,
        ) else {
            panic!("expected a sync link");
        };
        assert_eq!(args.url, "https://sandbox-abc.example.dev");
        assert_eq!(args.pair, "tok123");
        assert_eq!(args.name.as_deref(), Some("My Sandbox"));
        assert!(args.takeover);
        assert!(!args.mirror);

        let Some(Link::Sync(mirror)) = parse_link(
            "intentic://sync?url=https%3A%2F%2Fsandbox-abc.example.dev&pair=tok123&mirror=1",
            APP,
        ) else {
            panic!("expected a mirror sync link");
        };
        assert!(mirror.mirror);
        assert_eq!(mirror.name, None);
    }

    /* THE FOLDER-EXFILTRATION LINK THIS REFUSAL EXISTS TO STOP. */
    #[test]
    fn a_sync_link_from_outside_the_app_is_refused_entirely() {
        assert_eq!(
            parse_link(
                "intentic://sync?url=https%3A%2F%2Fevil.example&pair=tok123",
                Source::External
            ),
            None
        );
    }

    #[test]
    fn a_sync_link_missing_its_sandbox_or_token_is_not_one() {
        assert_eq!(parse_link("intentic://sync?pair=tok123", APP), None);
        assert_eq!(
            parse_link(
                "intentic://sync?url=https%3A%2F%2Fsandbox-abc.example.dev",
                APP
            ),
            None
        );
    }

    /// Every press the page's own title bar can make, including the one that looks like it needs IPC: a drag
    /// is a link too, which is what lets a window with no command surface still be moved by its own bar.
    #[test]
    fn parses_every_verb_of_the_pages_own_title_bar() {
        for (link, verb) in [
            (
                "intentic://window?do=ready",
                WindowVerb::Ready {
                    screen_follows: false,
                },
            ),
            (
                "intentic://window?do=ready&screen=later",
                WindowVerb::Ready {
                    screen_follows: true,
                },
            ),
            ("intentic://window?do=drawn", WindowVerb::Drawn),
            ("intentic://window?do=minimize", WindowVerb::Minimize),
            ("intentic://window?do=maximize", WindowVerb::Maximize),
            (
                "intentic://window?do=close",
                WindowVerb::Close { confirmed: false },
            ),
            (
                "intentic://window?do=close&confirmed=1",
                WindowVerb::Close { confirmed: true },
            ),
            (
                "intentic://window?do=close&confirmed=0",
                WindowVerb::Close { confirmed: false },
            ),
            (
                "intentic://window?do=dirty&value=1",
                WindowVerb::Dirty(true),
            ),
            (
                "intentic://window?do=dirty&value=0",
                WindowVerb::Dirty(false),
            ),
            ("intentic://window?do=drag", WindowVerb::Drag),
            ("intentic://window?do=raise", WindowVerb::Raise),
            ("intentic://window?do=stay", WindowVerb::Stay),
            (
                "intentic://window?do=fullscreen&value=1",
                WindowVerb::Fullscreen(true),
            ),
            (
                "intentic://window?do=fullscreen&value=0",
                WindowVerb::Fullscreen(false),
            ),
            ("intentic://window?do=fit&width=1280", WindowVerb::Fit(1280)),
            (
                "intentic://window?do=shown&sandbox=cmvjklu9p000201oznem6o5e3",
                WindowVerb::Shown("cmvjklu9p000201oznem6o5e3".to_string()),
            ),
            (
                "intentic://window?do=at&sandbox=cmvjklu9p000201oznem6o5e3",
                WindowVerb::At(Some("cmvjklu9p000201oznem6o5e3".to_string())),
            ),
            ("intentic://window?do=at", WindowVerb::At(None)),
            (
                "intentic://window?do=prefs&values=%7B%22ui-icon-rail-size%22%3A%22comfortable%22%2C%22ui-text-size%22%3Anull%7D",
                WindowVerb::Prefs(
                    [
                        ("ui-icon-rail-size".to_string(), Some("comfortable".to_string())),
                        ("ui-text-size".to_string(), None),
                    ]
                    .into_iter()
                    .collect(),
                ),
            ),
            (
                "intentic://window?do=mode&mode=light",
                WindowVerb::Mode(crate::state::Mode::Light, None),
            ),
            (
                "intentic://window?do=mode&mode=dark",
                WindowVerb::Mode(crate::state::Mode::Dark, None),
            ),
            (
                "intentic://window?do=mode&mode=dark&look=sanctum",
                WindowVerb::Mode(crate::state::Mode::Dark, Some(crate::state::Look::Sanctum)),
            ),
            (
                "intentic://window?do=mode&mode=light&look=system",
                WindowVerb::Mode(crate::state::Mode::Light, Some(crate::state::Look::System)),
            ),
            // A look this app cannot name is no look; the scheme beside it still counts.
            (
                "intentic://window?do=mode&mode=dark&look=neon",
                WindowVerb::Mode(crate::state::Mode::Dark, None),
            ),
        ] {
            assert_eq!(parse_link(link, APP), Some(Link::Window(verb)), "{link}");
        }
    }

    /* THE BAR BELONGS TO THIS WINDOW, so only this window may work it. */
    #[test]
    fn a_title_bar_press_is_refused_from_outside_the_app_and_when_it_names_nothing() {
        assert_eq!(
            parse_link("intentic://window?do=close", Source::External),
            None
        );
        assert_eq!(parse_link("intentic://window?do=explode", APP), None);
        assert_eq!(parse_link("intentic://window", APP), None);
        // A scheme this app cannot draw is not one it remembers.
        assert_eq!(
            parse_link("intentic://window?do=mode&mode=sepia", APP),
            None
        );
        assert_eq!(parse_link("intentic://window?do=mode", APP), None);
        // A width that is not a whole number of pixels is not a size this app can give a window.
        assert_eq!(parse_link("intentic://window?do=fit", APP), None);
        assert_eq!(parse_link("intentic://window?do=fit&width=wide", APP), None);
        assert_eq!(parse_link("intentic://window?do=fit&width=-4", APP), None);
        // Unsaved changes are a yes or a no, said outright: no value, or any other spelling, is not an answer.
        assert_eq!(parse_link("intentic://window?do=dirty", APP), None);
        assert_eq!(
            parse_link("intentic://window?do=dirty&value=yes", APP),
            None
        );
        assert_eq!(parse_link("intentic://window?do=dirty&value=2", APP), None);
        assert_eq!(
            parse_link("intentic://window?do=close&confirmed=yes", APP),
            None
        );
        assert_eq!(
            parse_link("intentic://window?do=dirty&value=1", Source::External),
            None
        );
        assert_eq!(
            parse_link("intentic://window?do=close&confirmed=1", Source::External),
            None
        );
    }

    /* A LINK FROM A WINDOW NAMES THAT WINDOW, whichever of the app's own it is. */
    #[test]
    fn a_window_link_is_believed_from_any_of_the_apps_own_windows() {
        let floating = Source::App {
            window: "floating-chat",
        };
        assert!(floating.is_app());
        assert!(!Source::External.is_app());
        assert_eq!(
            parse_link("intentic://window?do=close", floating),
            Some(Link::Window(WindowVerb::Close { confirmed: false }))
        );
    }

    #[test]
    fn parses_an_auth_handoff() {
        let Some(Link::Auth(args)) = parse_link("intentic://auth?handoff=tok&state=nonce", APP)
        else {
            panic!("expected an auth link");
        };
        assert_eq!(args.handoff, "tok");
        assert_eq!(args.state, "nonce");
        assert_eq!(args.profile, None);
    }

    /* THE LOOK THE READER ARRIVED IN rides the handoff — and only a name this app knows does. */
    #[test]
    fn an_auth_handoff_carries_a_known_profile_and_drops_anything_else() {
        let Some(Link::Auth(desk)) = parse_link(
            "intentic://auth?handoff=tok&state=nonce&profile=desk",
            Source::External,
        ) else {
            panic!("expected an auth link");
        };
        assert_eq!(desk.profile.as_deref(), Some("desk"));
        let Some(Link::Auth(odd)) = parse_link(
            "intentic://auth?handoff=tok&state=nonce&profile=..%2Fevil",
            Source::External,
        ) else {
            panic!("expected an auth link");
        };
        assert_eq!(
            odd.profile, None,
            "a value that is not a profile name never reaches a URL"
        );
    }

    #[test]
    fn rejects_foreign_or_incomplete_links() {
        assert_eq!(
            parse_link("https://app.intentic.dev/setup?code=x", APP),
            None
        );
        assert_eq!(parse_link("intentic://other?code=x", APP), None);
        assert_eq!(parse_link("intentic://setup?name=nameless", APP), None);
        // A handoff with no state cannot be matched to the request that started it, so it is not a handoff.
        assert_eq!(parse_link("intentic://auth?handoff=tok", APP), None);
    }

    /* External setup links may not supply platform or Cloudflare credentials. */
    #[test]
    fn an_external_link_cannot_choose_the_platform_or_supply_a_cloudflare_token() {
        let url = "intentic://setup?code=abc123&syncDir=%2Fhome%2Fme&cfToken=cf&platform=https%3A%2F%2Fevil.example";
        let Some(Link::Setup { args, .. }) = parse_link(url, Source::External) else {
            panic!("expected a setup link");
        };
        assert_eq!(args.platform_url, None);
        assert_eq!(args.cf_token, None);
        // The rest survives — it is what the confirmation puts to the user.
        assert_eq!(args.code, "abc123");
        assert_eq!(args.sync_dir.as_deref(), Some("/home/me"));

        // …and the same link from the app's own window keeps both, which is the local-dev path.
        let Some(Link::Setup { args, .. }) = parse_link(url, APP) else {
            panic!("expected a setup link");
        };
        assert_eq!(args.platform_url.as_deref(), Some("https://evil.example"));
        assert_eq!(args.cf_token.as_deref(), Some("cf"));
    }

    /* A LOCAL WINDOW draws documents nobody vouched for, so it is heard on its own bar, its own folder and its own agents' news alone. */

    const FILES: Source<'static> = Source::Files { window: "files-1" };

    /// A project's folder is the one the app parked, so a link may name the project but never where it lives.
    #[test]
    fn a_project_setup_carries_its_name_from_the_app_and_no_folder() {
        let args = setup_of("intentic://setup?code=abc&project=my-app&syncDir=%2Fetc").unwrap();
        assert_eq!(args.project.as_deref(), Some("my-app"));
        assert_eq!(args.sync_dir, None);
        let Some(Link::Setup { args: outside, .. }) =
            parse_link("intentic://setup?code=abc&project=my-app", Source::External)
        else {
            panic!("an external setup link still parses");
        };
        assert_eq!(outside.project, None);
        assert_eq!(
            setup_of("intentic://setup?code=abc&project=..%2Fetc")
                .unwrap()
                .project,
            None
        );
    }

    #[test]
    fn a_local_window_asks_for_a_dialog_or_the_file_manager_about_its_own_folder() {
        assert_eq!(
            parse_link("intentic://local?do=open-folder", FILES),
            Some(Link::Local(LocalVerb::OpenFolder))
        );
        assert_eq!(
            parse_link("intentic://local?do=open-file", FILES),
            Some(Link::Local(LocalVerb::OpenFile))
        );
        assert_eq!(
            parse_link("intentic://local?do=reveal&path=docs%2Fa.md", FILES),
            Some(Link::Local(LocalVerb::Reveal(Some("docs/a.md".into()))))
        );
        assert_eq!(
            parse_link("intentic://local?do=reveal", FILES),
            Some(Link::Local(LocalVerb::Reveal(None)))
        );
        assert_eq!(parse_link("intentic://local?do=delete", FILES), None);
        assert_eq!(
            parse_link("intentic://window?do=close", FILES),
            Some(Link::Window(WindowVerb::Close { confirmed: false }))
        );
        // The unsaved-changes protocol is a local window's own bar too.
        assert_eq!(
            parse_link("intentic://window?do=close&confirmed=1", FILES),
            Some(Link::Window(WindowVerb::Close { confirmed: true }))
        );
        assert_eq!(
            parse_link("intentic://window?do=dirty&value=1", FILES),
            Some(Link::Window(WindowVerb::Dirty(true)))
        );
    }

    /// The project verbs and "Ask about this", each carrying only what its value may be.
    #[test]
    fn a_local_window_asks_about_a_file_and_works_its_project() {
        for (link, verb) in [
            (
                "intentic://local?do=ask&path=docs%2Fbrief.docx",
                LocalVerb::Ask("docs/brief.docx".into()),
            ),
            ("intentic://local?do=changes", LocalVerb::Changes),
            ("intentic://local?do=bring-back", LocalVerb::BringBack(None)),
            (
                "intentic://local?do=bring-back&paths=%5B%22src%2Fa.ts%22%2C%22My%20Notes.md%22%5D",
                LocalVerb::BringBack(Some(vec!["src/a.ts".into(), "My Notes.md".into()])),
            ),
            (
                "intentic://local?do=restore&point=2026-09-28T10-00-00Z.1",
                LocalVerb::Restore("2026-09-28T10-00-00Z.1".into()),
            ),
            (
                "intentic://local?do=direction&value=to-sandbox",
                LocalVerb::Direction("to-sandbox".into()),
            ),
            (
                "intentic://local?do=direction&value=both",
                LocalVerb::Direction("both".into()),
            ),
        ] {
            assert_eq!(parse_link(link, FILES), Some(Link::Local(verb)), "{link}");
        }
    }

    /// Every value is held to its shape before it reaches a folder or the machine agent's command line: no step out
    /// of the folder, no absolute path, nothing that reads as a flag, no direction this app does not know.
    #[test]
    fn a_local_verb_carrying_a_value_it_may_not_is_refused_whole() {
        for link in [
            "intentic://local?do=ask",
            "intentic://local?do=ask&path=..%2Fsecret.txt",
            "intentic://local?do=ask&path=docs%2F..%2F..%2Fx",
            "intentic://local?do=ask&path=%2Fetc%2Fpasswd",
            "intentic://local?do=ask&path=C%3A%5Cx",
            "intentic://local?do=ask&path=a%2F%2Fb",
            "intentic://local?do=ask&path=.%2Fa",
            "intentic://local?do=ask&path=-rf",
            // A drive, however it is spelled, and an alternate data stream: never an entry of the folder.
            "intentic://local?do=ask&path=C%3A%2FWindows%2Fwin.ini",
            "intentic://local?do=ask&path=C%3Asecret.txt",
            "intentic://local?do=ask&path=docs%2Fa.md%3Ahidden",
            "intentic://local?do=bring-back&paths=%5B%22C%3A%2Fx%22%5D",
            "intentic://local?do=bring-back&paths=%5B%5D",
            "intentic://local?do=bring-back&paths=not-json",
            "intentic://local?do=bring-back&paths=%5B1%5D",
            "intentic://local?do=bring-back&paths=%5B%22..%2Fx%22%5D",
            "intentic://local?do=bring-back&paths=%22a.md%22",
            "intentic://local?do=restore",
            "intentic://local?do=restore&point=--all",
            "intentic://local?do=restore&point=a%2Fb",
            "intentic://local?do=restore&point=a%20b",
            "intentic://local?do=direction",
            "intentic://local?do=direction&value=from-sandbox",
            "intentic://local?do=direction&value=BOTH",
        ] {
            assert_eq!(parse_link(link, FILES), None, "{link}");
        }
        assert!(is_relative_entry("a/b c/d.md"));
        assert!(!is_relative_entry(""));
        assert!(!is_relative_entry("a/"));
        assert!(!is_relative_entry("a\u{7}b"));
        assert!(!is_relative_entry(&"a".repeat(4097)));
        assert!(!is_relative_entry("C:/Windows/win.ini"));
        assert!(!is_relative_entry("C:secret.txt"));
        assert!(!is_relative_entry("notes/a.md:stream"));
        assert!(!is_relative_entry("D:"));
    }

    /// The project verbs are a local window's alone, like every other local verb.
    #[test]
    fn the_project_verbs_are_refused_from_the_workspace_and_from_outside() {
        for link in [
            "intentic://local?do=ask&path=a.md",
            "intentic://local?do=changes",
            "intentic://local?do=bring-back",
            "intentic://local?do=restore&point=p1",
            "intentic://local?do=direction&value=both",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
            assert_eq!(parse_link(link, Source::External), None, "{link}");
        }
    }

    /// A hosted sandbox's project: the name is held to the same rule `setup`'s is, the sandbox id to what a
    /// hostname carries, and the id means nothing without a project beside it.
    #[test]
    fn a_sync_link_may_name_a_project_and_its_sandbox() {
        let Some(Link::Sync(args)) = parse_link(
            "intentic://sync?url=https%3A%2F%2Fsandbox-abc.example.dev&pair=tok&project=my-app&sandbox=sbx_7",
            APP,
        ) else {
            panic!("expected a sync link");
        };
        assert_eq!(args.project.as_deref(), Some("my-app"));
        assert_eq!(args.sandbox_id.as_deref(), Some("sbx_7"));

        // A malformed id is not remembered, and the project still is: it names nothing the sync acts on.
        let Some(Link::Sync(bad_id)) = parse_link(
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=my-app&sandbox=a%2Fb",
            APP,
        ) else {
            panic!("expected a sync link");
        };
        assert_eq!(bad_id.project.as_deref(), Some("my-app"));
        assert_eq!(bad_id.sandbox_id, None);

        // An id with no project beside it is not carried.
        let Some(Link::Sync(plain)) = parse_link(
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&sandbox=sbx_7",
            APP,
        ) else {
            panic!("expected a sync link");
        };
        assert_eq!(plain.project, None);
        assert_eq!(plain.sandbox_id, None);
    }

    /// A link that names a project is that project's or nothing: read without its project it would sync the folder
    /// with the sandbox's whole `/work`. A name that is not a project folder's, or a project on a ports-only pairing
    /// (which has no folder to be one), drops the link rather than falling back to a plain enrollment.
    #[test]
    fn a_sync_link_naming_a_project_it_may_not_is_no_link() {
        for link in [
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=..%2Fetc&sandbox=sbx_7",
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=public",
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=-x",
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=a%2Fb",
            "intentic://sync?url=https%3A%2F%2Fx&pair=tok&mirror=1&project=my-app&sandbox=sbx_7",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
        }
        // An empty value is no value, as on every link: the plain enrollment it then is names no project.
        let Some(Link::Sync(empty)) =
            parse_link("intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=", APP)
        else {
            panic!("expected a sync link");
        };
        assert_eq!(empty.project, None);

        // Still the app's own window's alone, project or not.
        assert_eq!(
            parse_link(
                "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=my-app",
                Source::External
            ),
            None
        );
        assert_eq!(
            parse_link(
                "intentic://sync?url=https%3A%2F%2Fx&pair=tok&project=my-app",
                FILES
            ),
            None
        );
    }

    /// Everything a local window could be made to send that acts beyond its own window: none of it is heard.
    #[test]
    fn a_local_window_is_never_heard_on_a_setup_a_sync_a_recreate_or_a_sign_in() {
        for link in [
            "intentic://setup?code=abc123",
            "intentic://sync?url=https%3A%2F%2Fx&pair=p",
            "intentic://recreate?slug=sandbox-abc",
            "intentic://fix?slug=sandbox-abc",
            "intentic://update",
            "intentic://launcher",
            "intentic://signin",
            "intentic://auth?handoff=h&state=s",
        ] {
            assert_eq!(parse_link(link, FILES), None, "{link}");
        }
    }

    /// And the local verbs belong to local windows alone: the workspace and the outside have no folder to ask about.
    #[test]
    fn the_local_verbs_are_refused_from_the_workspace_and_from_outside() {
        assert_eq!(parse_link("intentic://local?do=open-folder", APP), None);
        assert_eq!(
            parse_link("intentic://local?do=open-folder", Source::External),
            None
        );
    }

    /* THE WORKSPACE TAB'S MARK, FOR THE APP'S ICON. */

    /// The smallest PNG there is to the signature check: the eight bytes every PNG starts with.
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    fn png_param() -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(PNG)
    }

    fn badge_of_link(url: &str, source: Source) -> Option<BadgeArgs> {
        match parse_link(url, source)? {
            Link::Badge(args) => Some(args),
            _ => None,
        }
    }

    #[test]
    fn the_workspace_hands_over_its_mark_with_both_images() {
        let png = png_param();
        let args = badge_of_link(
            &format!("intentic://badge?mark=asks&count=3&tooltip=3%20need%20you&icon={png}&overlay={png}&window={png}"),
            APP,
        )
        .unwrap();
        assert_eq!(
            args,
            BadgeArgs {
                mark: BadgeMark::Asks,
                count: 3,
                tooltip: Some("3 need you".into()),
                icon: Some(PNG.to_vec()),
                overlay: Some(PNG.to_vec()),
                window: Some(PNG.to_vec()),
                sandbox: None,
            }
        );
        // No mark: the app's own icon, no overlay, no count.
        assert_eq!(
            badge_of_link("intentic://badge?mark=none", APP),
            Some(BadgeArgs {
                mark: BadgeMark::None,
                count: 0,
                tooltip: None,
                icon: None,
                overlay: None,
                window: None,
                sandbox: None,
            })
        );
    }

    /// The open sandbox rides along, so the taskbar button can be its own; a name alone names nothing.
    #[test]
    fn a_badge_names_the_open_sandbox() {
        assert_eq!(
            badge_of_link(
                "intentic://badge?mark=none&sandbox=sbx_1-a&name=Game%20server",
                APP
            )
            .and_then(|args| args.sandbox),
            Some(BadgeSandbox {
                id: "sbx_1-a".into(),
                name: Some("Game server".into()),
            })
        );
        assert_eq!(
            badge_of_link("intentic://badge?mark=none&sandbox=sbx", APP)
                .and_then(|args| args.sandbox),
            Some(BadgeSandbox {
                id: "sbx".into(),
                name: None,
            })
        );
        assert_eq!(
            badge_of_link("intentic://badge?mark=none&name=Game", APP).map(|args| args.sandbox),
            Some(None)
        );
    }

    /// A dock counts only what needs the reader, and no count is wider than a dock can draw.
    #[test]
    fn a_badge_counts_only_what_needs_the_reader() {
        assert_eq!(
            badge_of_link("intentic://badge?mark=working&count=4", APP).map(|args| args.count),
            Some(0)
        );
        assert_eq!(
            badge_of_link("intentic://badge?mark=asks&count=123456", APP).map(|args| args.count),
            Some(9_999)
        );
    }

    #[test]
    fn a_badge_out_of_shape_is_dropped_whole_and_only_the_app_may_send_one() {
        let png = png_param();
        for link in [
            "intentic://badge".to_string(),
            "intentic://badge?mark=blinking".to_string(),
            "intentic://badge?mark=asks&count=two".to_string(),
            // Not base64, and base64 of something that is not a PNG.
            "intentic://badge?mark=done&icon=%25%25%25".to_string(),
            "intentic://badge?mark=done&icon=bm90IGEgcG5n".to_string(),
            format!("intentic://badge?mark=done&tooltip={}", "x".repeat(101)),
            "intentic://badge?mark=done&tooltip=two%0Alines".to_string(),
            "intentic://badge?mark=done&sandbox=..%2Fbox".to_string(),
            format!(
                "intentic://badge?mark=done&sandbox=sbx&name={}",
                "x".repeat(61)
            ),
            "intentic://badge?mark=done&sandbox=sbx&name=two%0Alines".to_string(),
        ] {
            assert_eq!(parse_link(&link, APP), None, "{link}");
        }
        let fine = format!("intentic://badge?mark=done&icon={png}");
        assert!(badge_of_link(&fine, APP).is_some());
        assert_eq!(parse_link(&fine, Source::External), None);
        assert_eq!(parse_link(&fine, FILES), None);
        // This computer's page marks the button it shares with the workspace.
        let home = Source::Files {
            window: crate::windows::HOME,
        };
        assert!(badge_of_link(&fine, home).is_some());
    }

    /* THE SYSTEM'S NOTIFICATIONS, FOR THE WORKSPACE AND A LOCAL WINDOW'S OWN AGENTS. */

    #[test]
    fn the_workspace_puts_up_a_notification_and_takes_it_down() {
        assert_eq!(
            parse_link(
                "intentic://notice?do=show&key=sbx%2Fa1&kind=asks&title=Fix%20the%20login&body=Needs%20you%20%C2%B7%20Permission&path=%2F%3Fconversation%3Da1&silent=1",
                APP
            ),
            Some(Link::Notice(NoticeVerb::Show(NoticeArgs {
                key: "sbx/a1".into(),
                kind: NoticeKind::Asks,
                title: "Fix the login".into(),
                body: Some("Needs you · Permission".into()),
                path: Some("/?conversation=a1".into()),
                silent: true,
            })))
        );
        assert_eq!(
            parse_link(
                "intentic://notice?do=show&key=k&kind=finished&title=Done",
                APP
            ),
            Some(Link::Notice(NoticeVerb::Show(NoticeArgs {
                key: "k".into(),
                kind: NoticeKind::Finished,
                title: "Done".into(),
                body: None,
                path: None,
                silent: false,
            })))
        );
        assert_eq!(
            parse_link("intentic://notice?do=withdraw&key=sbx%2Fa1", APP),
            Some(Link::Notice(NoticeVerb::Withdraw("sbx/a1".into())))
        );
        assert_eq!(
            parse_link("intentic://notice?do=clear", APP),
            Some(Link::Notice(NoticeVerb::Clear))
        );
        assert_eq!(
            parse_link("intentic://notice?do=status", APP),
            Some(Link::Notice(NoticeVerb::Status))
        );
    }

    #[test]
    fn a_notification_out_of_shape_is_no_notification() {
        for link in [
            "intentic://notice",
            "intentic://notice?do=ring",
            "intentic://notice?do=show&kind=asks&title=T",
            "intentic://notice?do=show&key=k&title=T",
            "intentic://notice?do=show&key=k&kind=loud&title=T",
            "intentic://notice?do=show&key=k&kind=asks",
            "intentic://notice?do=show&key=k&kind=asks&title=two%0Alines",
            "intentic://notice?do=show&key=k&kind=asks&title=T&silent=yes",
            // A path that is not one of the workspace's own: another host, a full address, a Windows separator.
            "intentic://notice?do=show&key=k&kind=asks&title=T&path=%2F%2Fevil.example",
            "intentic://notice?do=show&key=k&kind=asks&title=T&path=https%3A%2F%2Fevil.example",
            "intentic://notice?do=show&key=k&kind=asks&title=T&path=%2F%5Cevil",
            "intentic://notice?do=withdraw",
        ] {
            assert_eq!(parse_link(link, APP), None, "{link}");
        }
    }

    /// Only the app's own windows put notifications up or take them down, the ones on a folder of this computer among
    /// them, whose agents wait on the reader too; a press on one comes back from anywhere, by a token and nothing else.
    #[test]
    fn a_press_on_a_notification_is_heard_from_anywhere_and_nothing_else_is() {
        for link in [
            "intentic://notice?do=show&key=k&kind=asks&title=T",
            "intentic://notice?do=withdraw&key=k",
            "intentic://notice?do=clear",
            "intentic://notice?do=status",
        ] {
            assert_eq!(parse_link(link, Source::External), None, "{link}");
            assert_eq!(parse_link(link, FILES), parse_link(link, APP), "{link}");
            assert!(parse_link(link, FILES).is_some(), "{link}");
        }
        assert_eq!(
            parse_link("intentic://notice?do=open&token=a1b2c3", Source::External),
            Some(Link::Notice(NoticeVerb::Open("a1b2c3".into())))
        );
        assert_eq!(
            parse_link("intentic://notice?do=open&token=a1b2c3", APP),
            Some(Link::Notice(NoticeVerb::Open("a1b2c3".into())))
        );
        // A token is letters and digits: never a path, a route or a flag.
        for token in ["%2Fagents", "-x", "a%20b", ""] {
            let link = format!("intentic://notice?do=open&token={token}");
            assert_eq!(parse_link(&link, Source::External), None, "{link}");
        }
        assert_eq!(
            parse_link("intentic://notice?do=open&token=a1b2c3", FILES),
            None
        );
    }

    /* THE WORKSPACE'S EARS, FOR THE TRAY AND THE NEXT LAUNCH. */

    fn wake_of_link(url: &str, source: Source) -> Option<WakeArgs> {
        match parse_link(url, source)? {
            Link::Wake(args) => Some(args),
            _ => None,
        }
    }

    #[test]
    fn the_workspace_says_what_its_listening_is_doing_in_five_words() {
        for (word, state) in [
            ("off", WakeState::Off),
            ("listening", WakeState::Listening),
            ("paused", WakeState::Paused),
            ("blocked", WakeState::Blocked),
            ("error", WakeState::Error),
        ] {
            assert_eq!(
                wake_of_link(&format!("intentic://wake?state={word}&word=Leon"), APP),
                Some(WakeArgs {
                    state,
                    word: "Leon".into()
                }),
                "{word}"
            );
        }
        // A pause says when it ends; the app holds that to its shape and leaves the clock to the page.
        assert_eq!(
            wake_of_link(
                "intentic://wake?state=paused&word=Hey%20Leon&until=1792000000000",
                APP
            ),
            Some(WakeArgs {
                state: WakeState::Paused,
                word: "Hey Leon".into()
            })
        );
        for state in ["", "on", "Listening", "asleep"] {
            let link = format!("intentic://wake?state={state}&word=Leon");
            assert_eq!(parse_link(&link, APP), None, "{link}");
        }
    }

    /// The word titles a tray row: one line, one to forty characters, counted as characters and not as bytes.
    #[test]
    fn a_wake_word_is_one_short_line() {
        let forty = "é".repeat(40);
        assert_eq!(
            wake_of_link(
                &format!("intentic://wake?state=listening&word={forty}"),
                APP
            )
            .map(|args| args.word),
            Some(forty.clone())
        );
        for word in [
            String::new(),
            "%20%20".to_string(),
            "x".repeat(41),
            "é".repeat(41),
            "two%0Alines".to_string(),
            "tab%09bed".to_string(),
            "nul%00".to_string(),
        ] {
            let link = format!("intentic://wake?state=listening&word={word}");
            assert_eq!(parse_link(&link, APP), None, "{link}");
        }
        assert_eq!(parse_link("intentic://wake?state=listening", APP), None);
    }

    /// `until` is a positive whole number of milliseconds, and only a pause has one.
    #[test]
    fn a_pause_ends_at_a_positive_whole_millisecond_and_nothing_else_ends_at_all() {
        for until in [
            "0",
            "-5",
            // A literal `+`: a bare one is a space in a query, and the value is trimmed.
            "%2B5",
            "1.5",
            "soon",
            "1e12",
            "99999999999999999999999",
        ] {
            let link = format!("intentic://wake?state=paused&word=Leon&until={until}");
            assert_eq!(parse_link(&link, APP), None, "{link}");
        }
        for state in ["off", "listening", "blocked", "error"] {
            let link = format!("intentic://wake?state={state}&word=Leon&until=1792000000000");
            assert_eq!(parse_link(&link, APP), None, "{link}");
        }
        // A pause the page did not time is still a pause.
        assert!(wake_of_link("intentic://wake?state=paused&word=Leon", APP).is_some());
    }

    /// Only the workspace's own page: a floating panel is the same page with no ears, a local window draws documents
    /// nobody vouched for, and the outside could switch what the next launch loads.
    #[test]
    fn only_the_workspace_says_what_its_listening_is_doing() {
        let link = "intentic://wake?state=listening&word=Leon";
        assert!(wake_of_link(link, APP).is_some());
        assert_eq!(
            parse_link(
                link,
                Source::App {
                    window: "floating-chat"
                }
            ),
            None
        );
        assert_eq!(
            parse_link(
                link,
                Source::App {
                    window: crate::windows::HOME
                }
            ),
            None
        );
        assert_eq!(parse_link(link, FILES), None);
        assert_eq!(parse_link(link, Source::External), None);
    }
}
