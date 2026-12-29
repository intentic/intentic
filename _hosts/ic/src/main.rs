/* PROGRESS NOBODY IS READING ANY MORE MUST NOT STOP A SWAP. std's print macros panic when their stream is gone (a
machine agent restarted mid-update, an SSH session that dropped, a desktop window closed), and a panic between parking
the old container and starting the new one leaves the sandbox down. These shadow them for every module below: the same
bytes, and a closed stream is let go. */
// A `--json` run keeps stdout for its JSON: every human line goes to stderr instead (ui::send_human_to_stderr).
macro_rules! println {
    () => {{
        use std::io::Write as _;
        if crate::ui::human_on_stderr() {
            let _ = writeln!(crate::answer::stderr());
        } else {
            let _ = writeln!(crate::answer::stdout());
        }
    }};
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        if crate::ui::human_on_stderr() {
            let _ = writeln!(crate::answer::stderr(), $($arg)*);
        } else {
            let _ = writeln!(crate::answer::stdout(), $($arg)*);
        }
    }};
}
macro_rules! eprintln {
    () => {{
        use std::io::Write as _;
        let _ = writeln!(crate::answer::stderr());
    }};
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(crate::answer::stderr(), $($arg)*);
    }};
}

mod answer;
mod checks;
mod cloudflare;
mod contract;
mod docker;
mod engine;
mod features;
mod fetch;
mod health;
mod image_cache;
mod logfile;
mod os;
mod platform;
mod prepare;
mod record;
mod runner;
mod sandbox;
mod scrub;
mod serve;
mod shape;
mod tls;
mod tty;
mod ui;
mod uninstall;
mod util;
#[cfg(test)]
mod world;

use clap::{ArgGroup, Parser, Subcommand, ValueEnum};

/* ic — intentic's host-side CLI: the flows that must run on the machine that runs the sandbox. */

/// What this binary reports it is. `IC_VERSION` is set by build-ic.sh at release; without it the crate's own
/// `0.0.0` sentinel stands, which is what an unreleased build should say — `Cargo.toml` is never bumped, so a
/// release that stops passing it says 0.0.0 forever rather than a wrong number.
pub const VERSION: &str = match option_env!("IC_VERSION") {
    Some(stamped) => stamped,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Parser)]
#[command(
    name = "ic",
    version = VERSION,
    about = "intentic on this device",
    disable_help_subcommand = true
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// The sandbox containers on this device
    #[command(subcommand)]
    Sandbox(SandboxCommand),
    /// Runners on this device — execution containers a parent sandbox dispatches turns to
    #[command(subcommand)]
    Runner(RunnerCommand),
    /// Docker on this device — what it needs, and getting it there
    #[command(subcommand)]
    Docker(DockerCommand),
    /// The sandbox image, ahead of Docker
    #[command(subcommand)]
    Image(ImageCommand),
    /// The intentic container engine on Windows (WSL distro + dockerd)
    Engine {
        #[command(subcommand)]
        command: Option<EngineCommand>,
    },
    /// The optional operations this ic implements, in the sandbox contract's words (what the machine agent advertises)
    Features {
        /// One line of JSON, `{"features": [...]}` (the machine agent reads this)
        #[arg(long)]
        json: bool,
    },
    /// Answer the machine agent's periodic reads from one long-lived process instead of one process each: requests
    /// and answers as lines of JSON on stdin and stdout, each answer what the per-call verb prints
    Serve {
        /// Speak over stdin and stdout (the only transport there is)
        #[arg(long)]
        stdio: bool,
    },
    /// Intentic OS, the Linux that boots straight into Intentic: its image, updates, boot health and first-boot
    /// pairing. Exit 3 on any machine that is not Intentic OS
    #[command(subcommand)]
    Os(OsCommand),
    /// Uninstall Intentic from this device: shows what is here, asks what happens to your sandboxes, then removes the
    /// rest (the app, the engine, the agent, folder sync, caches and ic itself)
    Uninstall {
        /// Keep your sandboxes and what keeps them running (the engine, the agent, ic); remove only the app, folder
        /// sync and caches
        #[arg(long, conflicts_with = "delete_data")]
        keep_sandboxes: bool,
        /// Also delete your sandboxes and saved passwords. With sandboxes, --confirm <count> answers it without a
        /// terminal
        #[arg(long)]
        delete_data: bool,
        /// Answer the typed confirmation of --delete-data without a terminal: the number of sandboxes --dry-run lists
        #[arg(long, value_name = "COUNT")]
        confirm: Option<String>,
        /// Go ahead without asking. It keeps your sandboxes and saved passwords unless --delete-data says otherwise
        #[arg(short = 'y', long = "yes")]
        yes: bool,
        /// Show what is here and what each outcome would remove, and change nothing
        #[arg(long)]
        dry_run: bool,
        /// With --dry-run: the inventory as an INI file (what the Windows uninstaller's page reads)
        #[arg(long, requires = "dry_run", hide = true, value_name = "PATH")]
        ini: Option<std::path::PathBuf>,
        /// Run by the desktop app's own uninstaller, which removes the app itself: leave the app alone
        #[arg(long, hide = true)]
        without_app: bool,
        /// Run by an outer `ic uninstall` that has already asked (inside a WSL distro)
        #[arg(long, hide = true)]
        nested: bool,
    },
}

#[derive(Subcommand)]
enum OsCommand {
    /// Let sandboxes show labelled windows on the owner's screen (desktop edition, Linux only)
    #[command(subcommand)]
    Screen(ScreenCommand),
    /// Hand a sandbox this computer's game controllers or its hardware virtualization (Linux only; either edition)
    #[command(subcommand)]
    Devices(DevicesCommand),
    /// The desktop system bar (i3bar JSON stream with click events)
    Bar,
    /// Follow the network, the sound, the battery, a staged update and the screen lock: the whole state as one line, then
    /// a line each time any of it changes, read on the system's own events (no polling). What the desktop's bar draws
    Watch {
        /// One line of JSON per state: {"network","sound","power","updateStaged","lock"}; every human line goes to
        /// stderr
        #[arg(long)]
        json: bool,
    },
    /// The optional screen PIN and automatic screen lock
    #[command(subcommand)]
    Lock(LockCommand),
    /// Let a sandbox run on this machine's own kernel, sharing its graphics card, screen and memory at full speed,
    /// instead of in a virtual machine. It then has no Docker of its own, which would be the whole machine. It is the
    /// owner's to say, at the machine
    Trust {
        /// The sandbox
        slug: String,
        /// Trust it no longer: once it is made again it runs in a virtual machine, with its own Docker if it has one
        #[arg(long)]
        off: bool,
    },
    /// Where this machine stands: edition, version, channel, the booted, staged and rollback images, whether a reboot
    /// is needed, this boot's health verdict and the isolation policy
    Status {
        /// One line of JSON (what the machine agent and the desktop app read); every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Download the newest OS image of this machine's channel and stage it for the next boot; nothing restarts
    Update {
        /// Only ask whether a newer image is out, and download nothing
        #[arg(long, conflicts_with_all = ["apply", "scheduled"])]
        check: bool,
        /// With --check: one line of JSON, {"available","version","digest"}
        #[arg(long, requires = "check")]
        json: bool,
        /// Stage it, then reboot into it the orderly way (each running sandbox asked to resume what the reboot cuts)
        #[arg(long, conflicts_with = "scheduled")]
        apply: bool,
        /// The system's own daily run: stage as without it, but with `updates: off` in the policy say so and check nothing
        #[arg(long)]
        scheduled: bool,
        /// Leave the agents' turns the reboot cuts for you instead of having each sandbox pick them up again once it is
        /// back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume", requires = "apply")]
        no_resume: bool,
    },
    /// Queue the previous system for the next boot
    Rollback {
        /// Reboot into it now, the orderly way
        #[arg(long)]
        apply: bool,
        /// Leave the agents' turns the reboot cuts for you (with --apply)
        #[arg(long = "no-resume", requires = "apply")]
        no_resume: bool,
    },
    /// Follow another channel of the same edition (stable, beta), staged for the next boot
    Channel {
        /// The channel to follow, e.g. stable or beta
        name: String,
    },
    /// Reboot the orderly way: each running sandbox asked to resume what the reboot cuts, which sandboxes run recorded
    /// for the next boot's health check, then the machine told to restart
    Reboot {
        /// Stop at the recovery menu on the way up: the version before, the screen's settings as new, the disk checked. It
        /// needs somebody at the keyboard, and is refused to an agent's command
        #[arg(long)]
        recovery: bool,
        /// Leave the agents' turns the reboot cuts for you instead of having each sandbox pick them up again
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Turn the machine off the same orderly way; only its power button starts it again. Refused to an agent's command
    Shutdown {
        /// Leave the agents' turns the shutdown cuts for you instead of having each sandbox pick them up at the next
        /// start
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Record which sandboxes run now, for the next boot's health check (the system runs this on its way
    /// down)
    Record,
    /// This boot's health verdict: docker answers and every sandbox recorded as running answers again. Exit 0 healthy,
    /// 1 not (a new system's first start is kept or gone back from by it)
    Health {
        /// How long to wait for everything to answer, in seconds
        #[arg(long, value_name = "SECONDS", default_value_t = 600)]
        wait: u64,
    },
    /// Whether a release of the system carries the post-quantum signature of the key in this image. Exit 0 when it does
    /// (the system asks this before it stages one)
    Signed {
        /// The release's release.json
        note: std::path::PathBuf,
        /// Its release.slh.sig
        signature: std::path::PathBuf,
    },
    /// Pair with a setup code on the console, or on the LAN page when pairOnLan is enabled
    Pair {
        /// The port the local page is served on (when 80 cannot be had, 8080 is tried)
        #[arg(long, default_value_t = 80)]
        port: u16,
        /// Serve no page on the local network; take the code on the console only
        #[arg(long = "no-lan")]
        no_lan: bool,
        /// Use only the LAN page (requires pairOnLan)
        #[arg(long = "no-console")]
        no_console: bool,
    },
    /// How this machine is online, and the Wi-Fi it joins
    #[command(subcommand)]
    Network(OsNetworkCommand),
    /// The volume, mute, which speaker or headphones play and which microphone hears
    #[command(subcommand)]
    Sound(OsSoundCommand),
    /// The battery: whether there is one, how full it is, and whether it charges
    #[command(subcommand)]
    Power(OsPowerCommand),
    /// The screens: resolution and size (desktop edition; exit 4 on the server edition)
    #[command(subcommand)]
    Display(OsDisplayCommand),
    /// The keyboard layout (desktop edition; exit 4 on the server edition)
    #[command(subcommand)]
    Keyboard(OsKeyboardCommand),
    /// The touchpad and the mouse: speed, scrolling, tap to click (desktop edition; exit 4 on the server edition)
    #[command(subcommand)]
    Pointer(OsPointerCommand),
    /// Bluetooth: on or off, what is near, and pairing (desktop edition; exit 4 on the server edition)
    Bluetooth {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// The time zone this machine shows its time in
    #[command(subcommand)]
    Clock(OsClockCommand),
    /// USB drives and memory cards: list them, copy one into a sandbox, eject it
    #[command(subcommand)]
    Drives(OsDrivesCommand),
    /// The encrypted disk's recovery key, which opens it without this machine
    #[command(subcommand)]
    Recovery(OsRecoveryCommand),
    /// The sandbox this machine came with, which the first person to sign in at it owns. The desktop app calls these;
    /// to have none, "ownSandbox": false in /etc/intentic/os.json, or on the install stick
    #[command(subcommand)]
    OwnSandbox(OsOwnSandboxCommand),
}

#[derive(Subcommand)]
enum OsOwnSandboxCommand {
    /// Whether one is still to come, and whose it is:
    /// {"wanted","computer":{"request","name"},"of":{"account","sandbox","slug","settled"}}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Give it to this person, before its container is made: its windows act as the owner's own apps and it runs on this
    /// machine's own kernel
    Claim {
        /// The sandbox
        slug: String,
        /// Its id at the platform
        #[arg(long)]
        sandbox: String,
        /// Who signed in, told apart from anybody else
        #[arg(long)]
        account: String,
    },
    /// Say that it was set up or removed: this machine sets up no other
    Settle,
}

#[derive(Subcommand)]
enum OsRecoveryCommand {
    /// Show the disk's recovery key; asked at the machine's own screen
    Show {
        /// One line of JSON: {"recoveryKeys":[{"volume","key"}]}, none when the disk is not encrypted
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum OsNetworkCommand {
    /// Whether this machine is online, and how: {"connected","kind","name","signal"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Wi-Fi: the networks in reach, joining and forgetting one, turning it on and off
    #[command(subcommand)]
    Wifi(OsWifiCommand),
}

#[derive(Subcommand)]
enum OsWifiCommand {
    /// Scan, then list the networks in reach, strongest first
    List {
        /// One line of JSON: {"adapter","enabled","networks":[{"ssid","signal","secured","known","active"}]}
        #[arg(long)]
        json: bool,
    },
    /// Join a network. A known one rejoins with its saved password; a new one that needs a password takes it from stdin
    /// with --password-stdin, or a hidden prompt at a terminal, never from the command line. Exit 5 when it needs a
    /// password it was not given, or refused the one given
    Connect {
        /// The network's name
        ssid: String,
        /// Read the password from stdin (its first line)
        #[arg(long = "password-stdin")]
        password_stdin: bool,
    },
    /// Forget a network, so this machine no longer joins it by itself
    Forget {
        /// The network's name
        ssid: String,
    },
    /// Turn Wi-Fi on
    On,
    /// Turn Wi-Fi off
    Off,
}

#[derive(Subcommand)]
enum OsSoundCommand {
    /// The volume, whether it is muted, and where sound plays: {"volume","muted","output"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Set the volume (0-100), mute or unmute what plays now
    Set {
        /// The volume, 0 to 100
        #[arg(long, value_parser = clap::value_parser!(u8).range(0..=100))]
        volume: Option<u8>,
        #[arg(long, conflicts_with = "unmute")]
        mute: bool,
        #[arg(long)]
        unmute: bool,
        /// Answer with the status after, as one line of JSON
        #[arg(long)]
        json: bool,
    },
    /// Every speaker, headphone and screen that plays sound: {"outputs":[{"id","name","default"}]}
    Outputs {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Play on this output from now on (its id from `ic os sound outputs`)
    Output {
        /// The output's id
        id: u32,
    },
    /// Every microphone, and the level of the one in use: {"volume","muted","inputs":[{"id","name","default"}]}
    Inputs {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Hear through this microphone from now on (its id from `ic os sound inputs`)
    Input {
        /// The microphone's id
        id: u32,
    },
    /// Set the level (0-100) of the microphone in use, mute or unmute it
    SetInput {
        /// The level, 0 to 100
        #[arg(long, value_parser = clap::value_parser!(u8).range(0..=100))]
        volume: Option<u8>,
        #[arg(long, conflicts_with = "unmute")]
        mute: bool,
        #[arg(long)]
        unmute: bool,
        /// Answer with the status after, as one line of JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum OsPowerCommand {
    /// Whether this machine has a battery, how full it is and whether it charges: {"battery","percent","charging"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum OsDisplayCommand {
    /// Every screen: its name, make and model, whether it is on, its mode, the modes it offers, its scale
    List {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Set a screen's mode and/or scale, now and at every start
    Set {
        /// The screen, by its connector name from `ic os display list` (HDMI-A-1, eDP-1)
        output: String,
        /// The mode, as WIDTHxHEIGHT@HZ (1920x1080@60); the rate may be left out for the fastest
        #[arg(long)]
        mode: Option<String>,
        /// How much bigger everything is drawn: 1 is actual size, 2 twice as big (0.5 to 4)
        #[arg(long)]
        scale: Option<f64>,
    },
    /// How bright a laptop's own screen is, and how bright to make it
    Brightness {
        /// 1 to 100, or `up` or `down` a step; left out, it is only said
        level: Option<String>,
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum OsPointerCommand {
    /// The touchpad and the mouse plugged in, and how each moves: {"touchpad":{"tap","naturalScroll","speed"}|null,
    /// "mouse":{"naturalScroll","speed","acceleration"}|null, "highVisibility"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Use the bright Beacon pointer instead of Petal, for all devices
    HighVisibility {
        /// Use Beacon (on) or Petal (off)
        #[arg(value_enum)]
        state: Switch,
        /// Answer with the status after, as one line of JSON
        #[arg(long)]
        json: bool,
    },
    /// Change one of them, now and at every start
    Set {
        /// Which: touchpad or mouse
        #[arg(value_enum)]
        device: PointerDevice,
        /// Whether a tap on the touchpad clicks
        #[arg(long, value_enum)]
        tap: Option<Switch>,
        /// Whether the page follows the fingers instead of the wheel
        #[arg(long = "natural-scroll", value_enum)]
        natural_scroll: Option<Switch>,
        /// How fast the pointer moves, -100 to 100; 0 is the device's own speed
        #[arg(long, allow_hyphen_values = true, value_parser = clap::value_parser!(i8).range(-100..=100))]
        speed: Option<i8>,
        /// Whether a quick move of the mouse carries the pointer further than a slow one
        #[arg(long, value_enum)]
        acceleration: Option<Switch>,
        /// Answer with the status after, as one line of JSON
        #[arg(long)]
        json: bool,
    },
}

/// The pointing devices of `ic os pointer`.
#[derive(Clone, Copy, clap::ValueEnum)]
enum PointerDevice {
    Touchpad,
    Mouse,
}

#[derive(Subcommand)]
enum OsClockCommand {
    /// The time zone, and whether the clock is set from the network: {"timezone","synced"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Every time zone this machine knows
    Zones {
        /// One line of JSON: {"zones":["Africa/Abidjan",…]}
        #[arg(long)]
        json: bool,
    },
    /// Show the time in this zone from now on
    SetTimezone {
        /// The zone, by its tz database name (Europe/Warsaw)
        zone: String,
    },
}

#[derive(Subcommand)]
enum OsKeyboardCommand {
    /// The layout in use: {"layout","variant","name"}
    Status {
        /// One line of JSON; every human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Every layout this machine knows, with its variants
    Layouts {
        /// One line of JSON: {"layouts":[{"layout","name","variants":[{"variant","name"}]}]}
        #[arg(long)]
        json: bool,
    },
    /// Use a layout (and variant), now and at every start
    Set {
        /// The layout, as xkb names it (us, de, fr, pl)
        layout: String,
        /// One of its variants (nodeadkeys, intl, dvorak)
        #[arg(long)]
        variant: Option<String>,
    },
}

#[derive(Subcommand)]
enum OsDrivesCommand {
    /// The USB drives and memory cards plugged in (never the machine's own disks)
    List {
        /// One line of JSON: {"drives":[{"device","label","size","filesystem","mountedAt","readOnly","model","kind"}]}
        #[arg(long)]
        json: bool,
    },
    /// One folder of a drive (its top, or --path), folders first, at most 5,000 entries. Opens the drive read-only when
    /// it is not open and leaves it open; eject closes it
    Files {
        /// The drive, as `ic os drives list` names it (/dev/sdb1)
        device: String,
        /// A folder on the drive, from its top (DCIM/100CANON)
        #[arg(long)]
        path: Option<String>,
        /// One line of JSON: {"device","mountedAt","path","entries":[{"name","kind","size","modified","hidden"}],"truncated"}
        #[arg(long)]
        json: bool,
    },
    /// Copy what is on a drive into a sandbox's /work/Imports/<label>-<date>/ (or --path), opening it read-only first.
    /// Exit 6, with nothing copied, when it would not fit
    Import {
        /// The drive, as `ic os drives list` names it (/dev/sdb1)
        device: String,
        /// The sandbox to copy into, by its slug or its name
        #[arg(long)]
        to: String,
        /// A folder inside the sandbox's /work to copy into instead (Photos/2026)
        #[arg(long)]
        path: Option<String>,
        /// Copy only this folder or file on the drive, from its top (DCIM/100CANON), into the folder under its own name
        /// (or <name>-2 when that is taken there)
        #[arg(long)]
        from: Option<String>,
        /// Progress as {"progress":{"bytes","total"}} lines, then the result as the last line of JSON
        #[arg(long)]
        json: bool,
    },
    /// Close a drive and power it off, so it can be pulled out
    Eject {
        /// The drive, as `ic os drives list` names it (/dev/sdb1)
        device: String,
    },
}

#[derive(Subcommand)]
enum ScreenCommand {
    /// Serve restricted Wayland sockets for running sandboxes; started inside the sway session
    Serve,
    /// Whether the screen service is available, and for every sandbox whether it may draw and has a socket
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Let a sandbox show windows on this computer's screen again, each in an amber frame (every one may unless denied)
    Allow {
        /// The sandbox, by its slug
        slug: String,
        /// Its windows act as your own apps: they open focused, may go fullscreen and have no amber frame. Only the
        /// owner grants this; a command an agent started is refused. Without it, a trusted sandbox goes back to the frame
        #[arg(long)]
        trusted: bool,
    },
    /// Stop a sandbox showing windows here; any it has open are closed
    Deny {
        /// The sandbox, by its slug
        slug: String,
    },
}

#[derive(Subcommand)]
enum DevicesCommand {
    /// Keep every sandbox granted game controllers supplied with the ones plugged in; root, run by the system
    Serve,
    /// Whether this computer can give each device now, and for every sandbox which it is granted
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Grant a sandbox a device, from its next recreate on. Only the owner grants these; a command an agent started is
    /// refused
    #[command(group(clap::ArgGroup::new("power").required(true).multiple(true).args(["controllers", "kvm"])))]
    Allow {
        /// The sandbox, by its slug
        slug: String,
        /// The gamepads and joysticks plugged in, never a keyboard or mouse
        #[arg(long)]
        controllers: bool,
        /// The processor's hardware virtualization (/dev/kvm), for virtual machines at full speed
        #[arg(long)]
        kvm: bool,
    },
    /// Take a device grant away (both without a flag): controllers at once, virtualization at the next recreate
    Deny {
        /// The sandbox, by its slug
        slug: String,
        #[arg(long)]
        controllers: bool,
        #[arg(long)]
        kvm: bool,
    },
}

#[derive(Subcommand)]
enum LockCommand {
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Read a new PIN (4 to 12 digits) from standard input
    SetPin,
    /// Turn the screen lock off and forget the PIN
    Off,
    /// Read a PIN from standard input and exit 0 when it is the screen PIN: what the lock screen's PAM asks
    Check,
    /// Go without a PIN, and be asked for one no more
    Skip,
}

#[derive(Subcommand)]
enum EngineCommand {
    /// Download the engine payload into `%USERPROFILE%\.intentic\engine-cache\` ahead of setup
    Fetch,
    /// Whether the engine is installed and running (`--json` for the desktop app)
    Status {
        #[arg(long)]
        json: bool,
    },
    /// How full the engine's disk is, its level (ok, low, critical, full) and what takes the space, each named by
    /// whose it is; `--relieve` clears the build cache and dangling images, and at full the ballast. Never a volume.
    /// `--trim` then hands the freed blocks back to the drive
    Disk {
        /// One line of JSON (the machine agent reads this)
        #[arg(long)]
        json: bool,
        /// Also name what takes the space (slow: Docker sizes every volume, so a measurement is kept and reused)
        #[arg(long)]
        consumers: bool,
        /// With --consumers: how old a kept measurement may be before it is made again, in minutes
        #[arg(long = "max-age", default_value_t = 60)]
        max_age: u64,
        /// With --consumers: answer from the kept measurement however old, and never measure now
        #[arg(long)]
        kept: bool,
        /// Clear what is nobody's data, more at each level: dangling build cache and images when low, all unused build
        /// cache when critical, and the ballast the engine holds back when full
        #[arg(long)]
        relieve: bool,
        /// With --relieve: clear at least what this level clears, even where the disk is not that short (the machine
        /// agent's when the drive is under the host's reserve)
        #[arg(long = "relieve-level", value_enum, requires = "relieve")]
        relieve_level: Option<ReliefLevel>,
        /// After any relief, trim the engine's disk (fstrim) so a sparse virtual disk hands its freed blocks back to
        /// the drive, then read it again
        #[arg(long)]
        trim: bool,
    },
    /// Return free space from the engine's Windows VHDX (Windows only)
    Compact {
        /// Skip the small-reclaim threshold and compact anyway
        #[arg(long)]
        force: bool,
        /// Confirm stopping the engine and all workloads on it
        #[arg(short = 'y', long = "yes")]
        yes: bool,
        /// Consent to `wsl --shutdown` if WSL still holds the VHDX (stops every distro and Docker Desktop)
        #[arg(long)]
        wsl: bool,
        /// One JSON document for the machine agent
        #[arg(long)]
        json: bool,
    },
    /// Import the WSL distro, generate TLS, and start the engine
    Install,
    /// Start the engine and wait until it answers
    Start {
        /// A background start (sign-in, the app): follows `ic engine mode` and leaves a held engine alone
        #[arg(long)]
        quiet: bool,
        /// With --quiet: the desktop app asks, open on this PC (starts it in when-open mode, lifts its own quit's hold)
        #[arg(long, requires = "quiet", hide = true)]
        app: bool,
    },
    /// Stop the engine and keep it stopped until `ic engine start` (nothing restarts it by itself meanwhile)
    Stop {
        /// Down until the desktop app's next start (what the app does as it quits): not for people to run
        #[arg(long = "until-app-opens", hide = true)]
        until_app_opens: bool,
    },
    /// When the engine runs: `always` (from sign-in), `when-open` (while the Intentic app is open) or `off`.
    /// Without a mode, says which one it is
    Mode {
        /// always, when-open or off
        mode: Option<String>,
        /// One line of JSON (the desktop app reads this)
        #[arg(long)]
        json: bool,
    },
    /// Which daemon the engine runs: `dockerd`, or `engined`, a fork of Kiri that starts containers faster and keeps
    /// them running when it crashes. This device's sandboxes are carried over to it. Without one, says which it is
    Daemon {
        /// dockerd or engined
        daemon: Option<String>,
        /// The build of engined to run (what engine/daemon/build.sh makes), put into the engine first
        #[arg(long, requires = "daemon")]
        from: Option<std::path::PathBuf>,
        /// Carry nothing over: the sandboxes stay with the daemon they are on, and the other comes up with what it has
        #[arg(long, requires = "daemon")]
        leave: bool,
        /// Skip the confirmation: changing it stops everything on the engine
        #[arg(short = 'y', long = "yes")]
        yes: bool,
        /// One line of JSON, when only asking which it is
        #[arg(long, conflicts_with = "daemon")]
        json: bool,
    },
    /// Stop the engine without removing it (same as stop today)
    Hold,
    /// Stop the engine and start it again: for one that is up and does not answer
    Restart {
        /// When WSL reports that the engine VHDX has a broken attachment, consent to `wsl --shutdown` before retrying.
        /// This restarts every WSL distro on the device, including Docker Desktop.
        #[arg(long)]
        wsl: bool,
    },
    /// Move every sandbox this side of the device keeps to another engine, and switch the device onto it. The engine left
    /// keeps its copies, stopped, for 7 days; moving back is a move the other way
    Move {
        /// The engine to move onto: `intentic` (the intentic engine) or `docker-desktop`
        #[arg(long, required_unless_present = "abort")]
        to: Option<String>,
        /// Skip the confirmation (the desktop app asks it on its own card)
        #[arg(short = 'y', long = "yes")]
        yes: bool,
        /// Undo a move whose ic was killed part-way (its process gone, or silent for 10 minutes): the source's
        /// sandboxes get their names back and run again, and what it made on the other engine is removed. Refused while
        /// a move runs; every `ic engine move` and `ic docker prepare` does this first by itself
        #[arg(long, conflicts_with_all = ["to", "yes"])]
        abort: bool,
    },
    /// Remove the copies a move left on the other engine once their days are up (`--now`: all of them)
    Cleanup {
        #[arg(long)]
        now: bool,
    },
    /// Say whether the move to the intentic engine is offered: `docker-desktop` stops offering it, `intentic` offers it again (moves nothing)
    Prefer { engine: String },
    /// Fetch newer docker binaries into the running distro and restart
    Update,
    /// Unregister the WSL distro and remove the engine record
    Remove {
        #[arg(short = 'y', long = "yes")]
        yes: bool,
    },
    /// Copy named volumes and images to the other engine (each checked after), for what `move` leaves alone: the
    /// containers a WSL distro keeps itself, such as a dev sandbox and its compose database. Stops, switches and
    /// removes nothing; whoever made the containers makes them again on the other engine
    Copy {
        /// The engine to copy onto: `intentic` or `docker-desktop`
        #[arg(long, default_value = "intentic")]
        to: String,
        /// A named volume to copy (as often as needed); nothing may be running on it
        #[arg(long = "volume")]
        volumes: Vec<String>,
        /// An image to copy (as often as needed)
        #[arg(long = "image")]
        images: Vec<String>,
        /// The image whose GNU tar and find copy and check the volumes (default: the first --image)
        #[arg(long)]
        helper: Option<String>,
        /// A stopped container to carry as a placeholder, with its image and named volumes (as often as needed)
        #[arg(long = "container")]
        containers: Vec<String>,
        /// The engine to copy from, by its socket (with --to-host): run inside WSL, where both sockets are
        #[arg(long = "from-host")]
        from_host: Option<String>,
        /// The engine to copy onto, by its socket (with --from-host)
        #[arg(long = "to-host")]
        to_host: Option<String>,
    },
    /// Serve the engine on its named pipe (started by `ic engine start`, from a copy of ic; not for people to run)
    #[command(hide = true)]
    Relay,
    /// This engine as a WSL distro's Docker, as Docker Desktop's WSL integration gives it: `enable <distro>` (its
    /// /run/docker.sock, its /home paths for bind mounts, and the docker CLI with compose and buildx), `disable <distro>`,
    /// or with nothing after it the distros it serves
    Wsl {
        /// `enable` or `disable`
        action: Option<String>,
        /// The WSL distro, as `wsl -l` names it
        distro: Option<String>,
    },
}

#[derive(Subcommand)]
enum ImageCommand {
    /// Download the sandbox image's layers into a cache before Docker is installed or running, resuming whatever an
    /// earlier run left; `ic sandbox connect` loads that cache instead of pulling
    Prefetch {
        /// The image to fetch (default: SANDBOX_IMAGE, else ghcr.io/intentic/sandbox:stable)
        #[arg(long)]
        image: Option<String>,
    },
    /// Load what `prefetch` fetched into Docker now, finishing it first (`ic sandbox connect` does this itself at its pull)
    Load {
        /// The image to load (default: SANDBOX_IMAGE, else ghcr.io/intentic/sandbox:stable)
        #[arg(long)]
        image: Option<String>,
    },
}

/// The image an `ic image` command means: the one named, else SANDBOX_IMAGE, else the published default.
fn image_or_default(image: Option<String>) -> String {
    image
        .or_else(|| std::env::var("SANDBOX_IMAGE").ok())
        .filter(|image| !image.is_empty())
        .unwrap_or_else(|| image_cache::DEFAULT_IMAGE.to_string())
}

#[derive(Subcommand)]
enum DockerCommand {
    /// Check every prerequisite for running a sandbox on this device and, with consent, put them right
    Prepare {
        /// Go ahead without asking (the shims and the desktop app pass this; INSTALL_DOCKER=1 also works)
        #[arg(short = 'y', long = "yes", alias = "force")]
        yes: bool,
        /// Report what is wrong and change nothing
        #[arg(long = "dry-run")]
        dry_run: bool,
    },
}

#[derive(Subcommand)]
enum SandboxCommand {
    /// Run a sandbox on this device and expose it to your browser (the setup one-liner's flow)
    Connect {
        /// The short-lived code from the setup command (or SETUP_CODE / CONNECT_TOKEN env)
        #[arg(env = "SETUP_CODE", hide_env_values = true)]
        setup_code: Option<String>,
        /// Start without prompting even if other sandboxes are already running
        #[arg(short = 'y', long = "yes", alias = "force")]
        yes: bool,
        /// Reinstall a sandbox this device already has. Without it, connect refuses one that exists (-y included); with
        /// it, the sandbox keeps its files, history, logins volume, image, settings and device, and is put back as it was
        /// if the reinstalled one does not come up
        #[arg(long)]
        replace: bool,
    },
    /// Update onto the newest image of this sandbox's release channel, re-applying the approved overlay; a release
    /// that changes only Intentic's own code goes into the running container
    Update {
        /// The sandbox to update (omit when this device runs exactly one)
        slug: Option<String>,
        /// Move onto a release channel and stay there (e.g. stable)
        #[arg(long)]
        channel: Option<String>,
        /// Update a sandbox built from a checkout anyway, leaving its locally-built image behind — the
        /// published image replaces it, and only a rebuild from that checkout brings it back
        #[arg(long)]
        force: bool,
        /// Swap without first running the target image's state conversions against read-only mounts of
        /// /work and /history — the pre-flight that refuses a swap whose conversions would fail
        #[arg(long = "skip-preflight")]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
        /// Recreate the container even when the release could go into the running sandbox. Without it, a release
        /// that changes only the image's per-commit stage is put into the running container and only its daemon is
        /// restarted, the container and what runs outside the daemon's own processes staying up; anything else
        /// recreates it, with the reason said
        #[arg(long)]
        recreate: bool,
    },
    /// Download and build the next update WITHOUT applying it, so the update itself is a short restart
    Prepare {
        /// The sandbox to prepare an update for (omit when this device runs exactly one)
        slug: Option<String>,
        /// Prepare a release channel other than the one this sandbox follows — preparing does NOT move it
        #[arg(long)]
        channel: Option<String>,
        /// Unattended mode (the machine agent's background tick): skip sandboxes a background download
        /// must not track (pinned or locally-built images), treat low disk as "not now" rather than
        /// proceeding, and never un-park a half-finished recreate
        #[arg(long)]
        auto: bool,
    },
    /// Rebuild the owner-approved environment overlay (the Environment card's flow)
    Rebuild {
        /// The sandbox whose overlay was approved
        slug: String,
        /// sha256 of the approved overlay — the trust anchor: only content that still hashes to what the
        /// owner reviewed is ever built
        hash: String,
        /// Swap without first running the target image's state conversions against read-only mounts of
        /// /work and /history — the pre-flight that refuses a swap whose conversions would fail
        #[arg(long = "skip-preflight")]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Put the owner-approved environment overlay into the RUNNING sandbox without restarting it, when its new steps
    /// only add to the build it runs; anything else is refused with the reason, and `rebuild` stays the way
    Apply {
        /// The sandbox whose overlay was approved
        slug: String,
        /// sha256 of the approved overlay, the same trust anchor `rebuild` takes
        hash: String,
    },
    /// Back to the image this sandbox ran before its last update (or, with --to, an older one kept here)
    Rollback {
        /// The sandbox to roll back (omit when this device runs exactly one)
        slug: Option<String>,
        /// Go back to this version (or kept image) instead of the previous one: see `ic sandbox versions`. A release
        /// version nothing kept here is downloaded by its tag
        #[arg(long)]
        to: Option<String>,
        /// Swap without first running the target image's state conversions against read-only mounts of
        /// /work and /history — the pre-flight that refuses a swap whose conversions would fail
        #[arg(long = "skip-preflight")]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Finish or undo a swap that was interrupted, and judge the probation after an update: go back to the parked
    /// previous version by itself if the new one keeps crashing, never becomes ready, or loses its tunnel
    Watch {
        /// The sandbox to look at (omit for every sandbox on this device)
        slug: Option<String>,
        /// One line of JSON per sandbox: what was done (the machine agent reads this)
        #[arg(long)]
        json: bool,
    },
    /// Every swap in flight or on probation on this device, and whether each cutover is being done right now (read-only;
    /// answers without Docker, which is what the machine agent needs while deferring its own restarts)
    Swaps {
        /// One line of JSON, an array with a row per swap (the machine agent reads this)
        #[arg(long)]
        json: bool,
    },
    /// What this sandbox runs and every version it can go back to without a download (read-only)
    Versions {
        /// The sandbox (omit when this device runs exactly one)
        slug: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Write a sandbox as a Docker Compose folder (compose.yaml, its .env and a copy of its at-rest key), rendered by
    /// its own image's run contract, so Compose or a Komodo stack can run it with nothing written by hand
    Compose {
        /// The sandbox to write
        slug: String,
        /// The folder to write into (default ~/.intentic/compose/<slug>/); one holding another sandbox's file is refused
        #[arg(long)]
        out: Option<std::path::PathBuf>,
    },
    /// Move a sandbox to another of the owner's computers, sending half: `--plan-only` says what would move and how
    /// big; with --peer it stops the sandbox, sends it over one encrypted stream and parks its copy as `.moved`. Run by
    /// the machine agent for `sandboxes move`; the target runs `ic sandbox move-in`
    MoveOut {
        /// The sandbox to move
        slug: String,
        /// The move's id, the same on both computers
        #[arg(long = "move")]
        move_id: String,
        /// Only print the plan (`intentic-move: {"step":"plan",…}`); nothing is stopped or sent
        #[arg(long)]
        plan_only: bool,
        /// The target's public key for this move, as its `ready` line printed it
        #[arg(long)]
        peer: Option<String>,
        /// An address the target listens on (repeatable); tried first, directly
        #[arg(long)]
        connect: Vec<String>,
        /// When no address answers, listen on loopback for the calling sandbox's relay
        #[arg(long)]
        listen: bool,
        /// On a warm move (both computers' ic copy while the sandbox runs), stop it only once its heartbeat says no
        /// turn is running, waiting at most 6 hours; a cold move stops it at once
        #[arg(long)]
        when_idle: bool,
    },
    /// The stopped copies this computer keeps of sandboxes that moved to another of the owner's computers, for 7 days
    /// after each move: which, where to, until when, and how big. What makes moving one back fast
    Moved {
        /// One line of JSON: {"movedAway":[{"slug","name","to","movedAt","keepUntil","diskBytes"}]}
        #[arg(long)]
        json: bool,
    },
    /// Move a sandbox to another of the owner's computers, receiving half: with --plan it prepares while the source
    /// still runs, listens, receives and starts the sandbox as this machine's own; with --peer it hands the waiting run
    /// the source's key
    MoveIn {
        /// The sandbox arriving
        slug: String,
        /// The move's id, the same on both computers
        #[arg(long = "move")]
        move_id: String,
        /// The source's plan as JSON, or `-` to read it from stdin
        #[arg(long)]
        plan: Option<String>,
        /// The source's public key for this move, for the run already waiting
        #[arg(long)]
        peer: Option<String>,
        /// Who runs it here: `ic` (the run contract) or `compose` (a Compose folder under ~/.intentic/compose/<slug>)
        #[arg(long, default_value = "ic")]
        manager: String,
    },
    /// Back up the sandbox's /work and /history, encrypted and with its at-rest key sealed inside, to this device's own
    /// disk outside Docker, or to the repository `--repo` keeps for it
    #[command(group = ArgGroup::new("which").args(["slug", "all"]))]
    Backup {
        /// The sandbox to back up (omit when this device runs exactly one)
        slug: Option<String>,
        /// Where this sandbox's backups go from now on, this run and every later one: an absolute folder (a NAS share,
        /// another disk) or a restic URL (sftp:, s3:, rest:, b2:, azure:, gs:, swift:); `default` goes back to this
        /// device's disk. Credentials come from the environment (RESTIC_*, AWS_*, B2_*, AZURE_*), never from ic
        #[arg(long, conflicts_with = "to")]
        repo: Option<String>,
        /// A one-off backup onto a drive: into <folder>/intentic-backups/<slug>, which must exist, leaving where the
        /// daily backups go as it is
        #[arg(long, conflicts_with = "auto")]
        to: Option<std::path::PathBuf>,
        /// With --to: every sandbox this side keeps, running or stopped, one after another
        #[arg(long, requires = "to")]
        all: bool,
        /// Unattended mode (the machine agent's daily tick): skip when a backup ran within a day, the disk is
        /// short, or a swap is in flight
        #[arg(long)]
        auto: bool,
        #[arg(long)]
        json: bool,
    },
    /// The drive backups a folder holds (`backup --to`), and whether this device holds the key of each (read-only)
    #[command(name = "backups-in")]
    BackupsIn {
        /// The folder the drive backups were made into
        folder: std::path::PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// The recovery kit: every backup and at-rest key on this device, sealed under a passphrase read from stdin
    #[command(name = "backup-kit")]
    BackupKit {
        /// Where to write the kit; `-` prints it as one line
        #[arg(long)]
        out: String,
        /// Read the passphrase (at least 12 characters) from stdin's first line; the only way it is given
        #[arg(long = "passphrase-stdin", required = true)]
        passphrase_stdin: bool,
        #[arg(long)]
        json: bool,
    },
    /// Open a recovery kit: its keys written into this device's keys folder, never over a different key
    #[command(name = "backup-kit-open")]
    BackupKitOpen {
        /// The kit file, or `-` for stdin (then the passphrase is stdin's first line and the kit the rest)
        kit: String,
        /// Read the passphrase from stdin's first line; the only way it is given
        #[arg(long = "passphrase-stdin", required = true)]
        passphrase_stdin: bool,
        #[arg(long)]
        json: bool,
    },
    /// Delete the backup this device keeps of a sandbox on its own disk; its key stays, for any backup of it on a drive
    #[command(name = "backup-delete")]
    BackupDelete {
        /// The sandbox whose backup to delete, as named in `ic sandbox list` (it may be gone from this device)
        slug: String,
        #[arg(long)]
        json: bool,
    },
    /// The backups kept for a sandbox on this device (read-only)
    Backups {
        /// The sandbox (omit when this device runs exactly one)
        slug: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Restore a backup: into a folder to look through, or into a sandbox's own volumes
    #[command(name = "backup-restore", group = ArgGroup::new("where").required(true).args(["to", "into", "create"]))]
    BackupRestore {
        /// The sandbox whose backups to restore from
        slug: String,
        /// Which backup (an id from `ic sandbox backups`, or `latest`)
        #[arg(long)]
        snapshot: String,
        /// A folder on this device to restore the files into
        #[arg(long)]
        to: Option<std::path::PathBuf>,
        /// A sandbox whose volumes the backup is written back into (it is stopped for it and started again)
        #[arg(long)]
        into: Option<String>,
        /// The repository to restore from, when it is not the one this device keeps for the sandbox: an absolute
        /// folder or a restic URL
        #[arg(long)]
        repo: Option<String>,
        /// The backup key (restic password file) that opens it, when this device holds none for the sandbox
        #[arg(long = "key-file")]
        key_file: Option<std::path::PathBuf>,
        /// Make the sandbox here from the definition its backup carries, as itself (its identity, connections and
        /// keys), where it does not exist: for a fresh computer, nothing set up first
        #[arg(long)]
        create: bool,
        #[arg(long)]
        json: bool,
        /// Skip the confirmation (scripts)
        #[arg(short = 'y', long = "yes")]
        yes: bool,
    },
    /// Remove what updates left behind: images and records of sandboxes that are gone, superseded and dangling
    /// builds, build cache no build has used in a week or past 40 GB, stale backups, and the trash past its window. The only
    /// volumes it deletes are those of sandboxes removed longer ago than their recovery window
    Tidy {
        /// Say what would be removed and remove nothing
        #[arg(long = "dry-run")]
        dry_run: bool,
        #[arg(long)]
        json: bool,
        /// Unattended (the machine agent's daily round; also assumed with no terminal): volumes nothing claims are
        /// moved into the trash, which deletes them after its recovery window, instead of only being named
        #[arg(long)]
        auto: bool,
    },
    /// The way back in when the sandbox's owner file cannot be read: move it aside so the owner's next sign-in binds
    /// the sandbox again
    #[command(name = "reset-owner")]
    ResetOwner {
        /// The sandbox (always named: this changes who can sign in)
        slug: String,
        /// Skip the confirmation (scripts)
        #[arg(short = 'y', long = "yes")]
        yes: bool,
    },
    /// A session for the sandbox's owner, minted by this machine through `docker exec`: how the desktop app opens a
    /// sandbox here with no network. Refused for a sandbox nobody has signed in to yet
    Session {
        /// The sandbox (always named: the answer is its owner's credential)
        slug: String,
        /// One line of JSON: slug, sandboxId, platformId, localPort, email, token, expiresAt
        #[arg(long, required = true)]
        json: bool,
    },
    /// Open the sandbox's own editor on this computer's browser, signed in as its owner
    Open {
        /// The sandbox to open (omit when this device runs exactly one)
        slug: Option<String>,
        /// Print the handoff URL only, without opening a browser
        #[arg(long)]
        print: bool,
    },
    /// A one-time sign-in code for the sandbox's own editor page, made by this machine: how its owner signs in from
    /// another device while the platform is down. With --lan this machine also opens a temporary door on its network
    Code {
        /// The sandbox (omit when this device runs exactly one)
        slug: Option<String>,
        /// Open a door on this network, and keep it open until Ctrl+C or --for minutes pass
        #[arg(long)]
        lan: bool,
        /// How long the door stays open
        #[arg(
            long = "for",
            value_name = "MINUTES",
            default_value_t = 60,
            value_parser = clap::value_parser!(u64).range(1..=1440),
            requires = "lan"
        )]
        minutes: u64,
        /// One line of JSON: code, expiresAt, email, publicUrl and lan when there are any
        #[arg(long)]
        json: bool,
    },
    /// How many conversations need you and how many are working, on every sandbox on this device, asked over each
    /// one's loopback port (no network)
    Attention {
        /// One line of JSON: totals, and one row per sandbox with `reachable`
        #[arg(long, required = true)]
        json: bool,
    },
    /// Measure what each sandbox's volumes hold, for `ic sandbox list --json` (started by the listing in the background
    /// when its last measurement is old; not for people to run)
    #[command(hide = true)]
    MeasureUsage,
    /// Swap onto the locally-built intentic-sandbox:dev image (the dogfood loop); a build that changes only Intentic's own
    /// code goes into the running container
    Dev {
        /// The sandbox to swap (omit when this device runs exactly one)
        slug: Option<String>,
        /// Swap without first running the target image's state conversions against read-only mounts of
        /// /work and /history — the pre-flight that refuses a swap whose conversions would fail
        #[arg(long = "skip-preflight")]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
        /// Recreate the container even when the build could go into the running sandbox, as `ic sandbox update --recreate`
        /// does
        #[arg(long)]
        recreate: bool,
    },
    /// Change a sandbox's share of this device, or its privileges. Memory, CPUs and swap are changed in the
    /// running sandbox at once, with no restart (a memory cap below what it uses now restarts it instead, saying
    /// so); privileged and GPUs need a restart of about a minute onto the same image, and so does the whole ask
    /// that moves either. The values survive every later restart, update, rollback and rebuild. With no ask at
    /// all, the shape saved for the next restart is applied now (a restart). `--later` and `--forget` are the
    /// older spellings of `ic sandbox shape … --when next-restart` and `ic sandbox shape --forget`.
    #[command(group = ArgGroup::new("ask").multiple(true))]
    Reshape {
        /// The sandbox to reshape (always named: this changes a container's privileges)
        slug: String,
        /// Memory cap in whole GiB, e.g. 12g — or `default` for the share derived from this device
        #[arg(long, group = "ask")]
        memory: Option<String>,
        /// CPU cap in whole cores, e.g. 4 — or `default` for every core the engine has
        #[arg(long, group = "ask")]
        cpus: Option<String>,
        /// Run the container privileged (on/off). Withdraws only the owner's own ask: a privilege the
        /// approved environment demands (the Docker capability's) stays in force
        #[arg(long, value_enum, group = "ask")]
        privileged: Option<Switch>,
        /// Pass this device's NVIDIA GPUs through (on/off); dropped, with a note, on a host without the runtime
        #[arg(long, value_enum, group = "ask")]
        gpus: Option<Switch>,
        /// Swap the sandbox's work may page into, whole GiB of swap alone, e.g. 4g — or `default` for a quarter of
        /// its memory cap, 1 to 4 GiB
        #[arg(long, group = "ask")]
        swap: Option<String>,
        /// Save the ask, laid over what runs, for the sandbox's next restart through ic instead of restarting it
        /// now (the older spelling of `shape --when next-restart`, kept for machine agents that send it)
        #[arg(long, requires = "ask", conflicts_with = "forget")]
        later: bool,
        /// Drop the shape saved for the next restart, leaving the sandbox as it runs (`shape --forget`)
        #[arg(long, conflicts_with = "ask")]
        forget: bool,
        /// Swap without first running the target image's state conversions against read-only mounts of
        /// /work and /history — the pre-flight that refuses a swap whose conversions would fail. Only for a
        /// restart: --later and --forget restart nothing
        #[arg(long = "skip-preflight", conflicts_with_all = ["later", "forget"])]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume", conflicts_with_all = ["later", "forget"])]
        no_resume: bool,
    },
    /// Set a sandbox's shape — its share of this device and its privileges — now, or for its next restart.
    /// Fields left out keep what is saved for the next restart, else what runs. A shape saved for later is
    /// checked against the image's run contract first, and applied by the next restart through ic: `start`,
    /// `restart`, an update, a rollback or a rebuild (not by Docker restarting the container by itself).
    #[command(group = ArgGroup::new("fields").multiple(true))]
    #[command(group = ArgGroup::new("timing").required(true).args(["when", "forget"]))]
    Shape {
        /// The sandbox to shape (always named: this changes a container's privileges)
        slug: String,
        /// One field of the shape in the sandbox contract's own spelling, FIELD=JSON: memoryGib=12,
        /// memoryGib=null (the share derived from this device), cpus=4, cpus=null (every core),
        /// privileged=true, gpu=false, swapGib=4, swapGib=null (a quarter of the memory cap, 1 to 4 GiB). Repeat it per field; a field ic does not know is refused. What every
        /// program calling ic sends (the contract's `icShapeArgs`, the desktop app)
        #[arg(long = "set", value_name = "FIELD=JSON", group = "fields", conflicts_with_all = ["memory", "cpus", "privileged", "gpus", "swap"])]
        set: Vec<String>,
        /// Memory cap in whole GiB, e.g. 12g — or `default` for the share derived from this device. The
        /// older spelling of `--set memoryGib=…`, kept for machine agents older than `--set`
        #[arg(long, group = "fields")]
        memory: Option<String>,
        /// CPU cap in whole cores, e.g. 4 — or `default` for every core the engine has (`--set cpus=…`)
        #[arg(long, group = "fields")]
        cpus: Option<String>,
        /// Run the container privileged (on/off); a privilege the approved environment demands stays in force
        /// (`--set privileged=…`)
        #[arg(long, value_enum, group = "fields")]
        privileged: Option<Switch>,
        /// Pass this device's NVIDIA GPUs through (on/off); dropped, with a note, on a host without the runtime
        /// (`--set gpu=…`)
        #[arg(long, value_enum, group = "fields")]
        gpus: Option<Switch>,
        /// Swap the sandbox's work may page into, whole GiB of swap alone, e.g. 4g — or `default` (`--set swapGib=…`)
        #[arg(long, group = "fields")]
        swap: Option<String>,
        /// `now` puts the shape in force at once: memory, CPUs and swap in the running sandbox with no restart
        /// (`docker update`; a memory cap below what it uses now restarts it instead, saying so), privileged or GPUs
        /// by restarting it onto the shape, about a minute. `next-restart` saves it and restarts nothing
        #[arg(long, value_enum, requires = "fields")]
        when: Option<When>,
        /// Drop the shape saved for the next restart
        #[arg(long, conflicts_with = "fields")]
        forget: bool,
        /// Restart without the state-conversion pre-flight. Only with `--when now`
        #[arg(long = "skip-preflight", conflicts_with = "forget")]
        skip_preflight: bool,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume", conflicts_with = "forget")]
        no_resume: bool,
    },
    /// What a sandbox may reach on the networks around this device: its egress policy (`open`, or `internet-only` with
    /// exceptions), enforced by nftables rules ic keeps on the engine's host. With --policy it sets the whole policy,
    /// applied at once when the sandbox runs and refused, unsaved, when its rules cannot be put in; without it, it shows
    /// the policy and what is enforced. --follow fences every sandbox start ic did not perform (Compose's `up`)
    #[command(group = ArgGroup::new("egress_action").args(["policy", "follow"]))]
    Egress {
        /// The sandbox (always named, except with --follow)
        #[arg(required_unless_present = "follow")]
        slug: Option<String>,
        /// The whole policy as the sandbox contract's JSON, e.g. {"profile":"internet-only","allow":[{"to":"host","ports":[11434]}]}.
        /// A field ic does not know is refused
        #[arg(long, value_name = "JSON")]
        policy: Option<String>,
        /// Follow docker's events and fence every sandbox start as it happens; runs until stopped
        #[arg(long, conflicts_with_all = ["slug", "json"])]
        follow: bool,
        /// One line of JSON: the sandbox's EgressStatus (the machine agent reads this)
        #[arg(long)]
        json: bool,
    },
    /// Start a stopped sandbox and its tunnel, applying the shape saved for its next restart if there is one
    Start {
        /// The sandbox to start (omit when this device runs exactly one)
        slug: Option<String>,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Stop a sandbox and its tunnel; its data and anything saved for its next restart are kept
    Stop {
        /// The sandbox to stop (omit when this device runs exactly one)
        slug: Option<String>,
        /// A pause: the agents' turns this cuts go on when the sandbox next starts, within two hours
        #[arg(long)]
        resume: bool,
    },
    /// Make this machine the one that runs a sandbox ("run it here"): marks the takeover in its history and starts
    /// it, or restarts it if it runs; any other copy of it elsewhere goes on standby at its next check-in
    Claim {
        /// The sandbox to run here (omit when this device runs exactly one)
        slug: Option<String>,
    },
    /// Restart a sandbox and its tunnel, applying the shape saved for its next restart if there is one
    Restart {
        /// The sandbox to restart (omit when this device runs exactly one)
        slug: Option<String>,
        /// Leave the agents' turns this restart cuts for you instead of having the sandbox pick them up again once
        /// it is back (and withdraw an earlier restart's ask that is still standing)
        #[arg(long = "no-resume")]
        no_resume: bool,
    },
    /// Put a sandbox to sleep: stopped like `stop`, but started again as soon as somebody opens it (`ic sandbox
    /// wakes`). With `--idle`, only sandboxes whose daemon says nobody has needed them for that long
    Sleep {
        /// The sandbox to put to sleep (omit when this device runs exactly one; with `--idle`, omit for every
        /// sandbox this side of the computer keeps)
        slug: Option<String>,
        /// Sleep only what has been quiet at least this many minutes, with no wake promised sooner (the machine
        /// agent's keeper); a sandbox that stays awake is said, not an error
        #[arg(long, value_name = "MINUTES", value_parser = clap::value_parser!(u64).range(1..))]
        idle: Option<u64>,
        /// One line of JSON per sandbox considered on stdout, `{"slug":…,"slept":…,"why":…}`; every human line goes
        /// to stderr
        #[arg(long)]
        json: bool,
        /// Who runs this, for the report the sandbox's page reads: the machine agent, a command (the default), or the
        /// desktop app
        #[arg(long, value_enum, default_value_t = FixSource::Command)]
        source: FixSource,
        /// Why, in a few words, for the sandbox's own record of the stop (restart-intent.json, which it reads at its next
        /// boot): the machine agent's keeper names the computer's memory when it sleeps a sandbox to give memory back
        #[arg(long, value_name = "TEXT")]
        reason: Option<String>,
        /// With `--idle`: count an editor nobody has been at for half an hour as nobody, by the daemon's own word (the
        /// machine agent's keeper, sleeping a sandbox to give memory back); work, a person at an editor, an app in use
        /// and a wake due still keep it awake
        #[arg(long, requires = "idle")]
        unattended: bool,
    },
    /// Start every sandbox asleep on this side that somebody has opened since (asks the platform; polled by the
    /// machine agent while anything sleeps)
    Wakes {
        /// One line of JSON per sandbox woken on stdout, `{"slug":…,"woke":…}`, then `{"asleep":<how many still
        /// sleep>}`, with `"held":true` when a platform held its ask; every human line goes to stderr
        #[arg(long)]
        json: bool,
        /// Who runs this, for the reports the woken sandboxes' pages read
        #[arg(long, value_enum, default_value_t = FixSource::Command)]
        source: FixSource,
        /// Let each platform hold its ask open up to this many seconds while nobody has asked for a wake yet, and
        /// answer the moment somebody does (cut short by an alarm due sooner); 0 asks and answers at once
        #[arg(long, value_name = "SECONDS", default_value_t = 0, value_parser = clap::value_parser!(u64).range(0..=25))]
        wait: u64,
    },
    /// Print the tail of a sandbox's own log, both streams (read-only)
    Logs {
        /// The sandbox whose log to read (omit when this device runs exactly one)
        slug: Option<String>,
        /// How many of the last lines to print
        #[arg(long, default_value_t = 200)]
        tail: u32,
    },
    /// Read a sandbox's conversations, transcripts and diagnostics through its own `agents` and `diagnostics`
    /// commands, read-only: agents ls, show, find or bundle; diagnostics errors, slow, turns, resources, restarts,
    /// timeline or failures. Anything that writes or reads another sandbox (--on, --out, every other verb) is refused. Runs as a
    /// caller with no conversation, which the sandbox answers only about conversations that are nobody's home and not
    /// private. Its output and exit code are the command's
    Inspect {
        /// The sandbox to read (always named)
        slug: String,
        /// `agents` or `diagnostics`
        command: String,
        /// What to ask it, as you would type it in the sandbox, e.g. `show glad-falcon-puep --transcript --last 40`
        /// or `timeline glad-falcon-puep`. Put `--` before them when the first is a flag (`-- --help`), or ic reads it
        #[arg(
            trailing_var_arg = true,
            allow_hyphen_values = true,
            value_name = "ARGS"
        )]
        args: Vec<String>,
    },
    /// Check every layer between this device and a sandbox and name what is broken, with its fix (read-only:
    /// `ic sandbox fix` without the fixing)
    Doctor {
        /// The sandbox to diagnose (omit for every sandbox on this device)
        slug: Option<String>,
        /// One line of JSON per sandbox on stdout, `{"slug":…,"report":…}` (the platform's HostReportInput); every
        /// human line goes to stderr
        #[arg(long)]
        json: bool,
    },
    /// Check every layer between this device and a sandbox, fix what is safe to fix, ask before anything
    /// disruptive, and say what is left for you. Exit 0 healthy or fixed, 1 something is left, 3 a fix needs a yes
    /// and nobody could be asked, 4 Windows has to restart or sign you out first
    Fix {
        /// The sandbox to fix (omit for every sandbox on this device)
        slug: Option<String>,
        /// The code your browser's recovery panel put in the command, so this run reports back to that page (or
        /// FIX_CODE env); it names the sandbox, too
        #[arg(
            long,
            env = "FIX_CODE",
            hide_env_values = true,
            allow_hyphen_values = true
        )]
        code: Option<String>,
        /// Unattended (the machine agent): apply only the fixes that are safe unasked, ask nothing, and report the
        /// rest
        #[arg(long, conflicts_with_all = ["yes", "accept"])]
        auto: bool,
        /// Go ahead with every fix that needs a yes, without asking
        #[arg(short = 'y', long = "yes")]
        yes: bool,
        /// Go ahead, without asking, with the fixes for these checks only (comma-separated check ids, e.g.
        /// docker,container)
        #[arg(long, value_delimiter = ',', value_name = "CHECK,...")]
        accept: Vec<String>,
        /// Progress as `intentic-fix: {json}` lines, then one line of JSON per sandbox, `{"slug":…,"report":…}`, on
        /// stdout; every human line goes to stderr
        #[arg(long)]
        json: bool,
        /// Who runs this, for the report: the machine agent, a pasted command (the default), or the desktop app
        #[arg(long, value_enum, default_value_t = FixSource::Command)]
        source: FixSource,
    },
    /// List the sandboxes on this device
    List {
        /// One line of JSON: each sandbox's state, its share as docker enforces it, the shape it runs with, the
        /// shape saved for its next restart and the update staged for it (what the desktop app and the machine
        /// agent read)
        #[arg(long)]
        json: bool,
    },
    /// Remove sandboxes: asks which, then confirms. Their data stays recoverable for 7 days
    Remove {
        /// Which sandboxes to remove; none = pick interactively
        slugs: Vec<String>,
        /// Remove every sandbox on this device, the volumes no sandbox uses, and this device's machine agent connection
        #[arg(short = 'a', long)]
        all: bool,
        /// Answer yes to the confirmation (scripts). It does not answer the typed confirmation of --now
        #[arg(short = 'y', long = "yes", alias = "force")]
        yes: bool,
        /// Also remove the shared dev agent-auth volume (AI logins for ALL dev sandboxes)
        #[arg(long = "agent-auth")]
        agent_auth: bool,
        /// Delete the data now instead of keeping it recoverable for 7 days
        #[arg(long)]
        now: bool,
        /// Answer the typed confirmation of --now without a terminal: the sandbox's name, or the number of sandboxes
        #[arg(long, value_name = "NAME")]
        confirm: Option<String>,
    },
    /// Bring a removed sandbox back, with its /work and /history as they were
    Restore {
        /// The sandbox to bring back (omit to pick from what is recoverable)
        slug: Option<String>,
        /// Answer yes to the confirmation (scripts)
        #[arg(short = 'y', long = "yes")]
        yes: bool,
    },
    /// Delete a removed sandbox's data now, before its recovery window runs out
    Purge {
        /// Which removed sandboxes to delete
        slugs: Vec<String>,
        /// Delete every removed sandbox
        #[arg(short = 'a', long)]
        all: bool,
        /// Accepted for older scripts. It answers nothing: a delete is confirmed by typing, or by --confirm
        #[arg(short = 'y', long = "yes", hide = true)]
        yes: bool,
        /// Answer the typed confirmation without a terminal: the sandbox's name, or the number of sandboxes
        #[arg(long, value_name = "NAME")]
        confirm: Option<String>,
    },
}

/// The least `ic engine disk --relieve` clears at (disk.rs `relief_level`).
#[derive(Clone, Copy, PartialEq, Debug, ValueEnum)]
enum ReliefLevel {
    Low,
    Critical,
    Full,
}

impl ReliefLevel {
    fn level(self) -> engine::DiskLevel {
        match self {
            ReliefLevel::Low => engine::DiskLevel::Low,
            ReliefLevel::Critical => engine::DiskLevel::Critical,
            ReliefLevel::Full => engine::DiskLevel::Full,
        }
    }
}

/// Who runs `ic sandbox fix`: the report's `source`.
#[derive(Clone, Copy, PartialEq, Debug, ValueEnum)]
enum FixSource {
    Agent,
    Command,
    App,
}

impl FixSource {
    fn source(self) -> sandbox::fix::model::Source {
        match self {
            FixSource::Agent => sandbox::fix::model::Source::Agent,
            FixSource::Command => sandbox::fix::model::Source::Command,
            FixSource::App => sandbox::fix::model::Source::App,
        }
    }
}

/// Run `go` as the machine agent's unattended round when `keeper` says it is one: every restart intent it leaves on a
/// sandbox then names the keeper rather than a person's ic (intent.rs).
fn keeper_if<T>(keeper: bool, go: impl FnOnce() -> T) -> T {
    if keeper {
        sandbox::intent::by_keeper();
    }
    go()
}

/// A two-state flag spelled out (`--privileged on`), because a bare `--privileged` could only ever ADD: the
/// same verb has to be able to withdraw the ask, and `--no-privileged` is a spelling nobody guesses.
#[derive(Clone, Copy, PartialEq, Debug, ValueEnum)]
enum Switch {
    On,
    Off,
}

/// When `ic sandbox shape` takes effect. `nextRestart` is the sandbox contract's own word for the second, so a
/// program passes the contract's value as it is.
#[derive(Clone, Copy, PartialEq, Debug, ValueEnum)]
enum When {
    Now,
    #[value(alias = "nextRestart")]
    NextRestart,
}

/// The verb's `default` is a person's word for the contract's empty value ("clear this, back to what you
/// derive"); every other spelling is forwarded as typed, because what a valid cap is belongs to the contract.
fn seed_value(given: Option<String>) -> Option<String> {
    given.map(|value| {
        if value.trim() == "default" {
            String::new()
        } else {
            value
        }
    })
}

/// The five optional fields as the ask both shape verbs take.
fn ask_of(
    memory: Option<String>,
    cpus: Option<String>,
    privileged: Option<Switch>,
    gpus: Option<Switch>,
    swap: Option<String>,
) -> shape::Ask {
    shape::Ask {
        memory: seed_value(memory),
        cpus: seed_value(cpus),
        privileged: privileged.map(|switch| switch == Switch::On),
        gpus: gpus.map(|switch| switch == Switch::On),
        swap: seed_value(swap),
    }
}

/// `--skip-preflight` as the swap flow reads it.
fn preflight(skip: bool) -> sandbox::recreate::Preflight {
    if skip {
        sandbox::recreate::Preflight::Skip
    } else {
        sandbox::recreate::Preflight::Run
    }
}

// The runner verb surface (runner.rs says what each will do; all refuse until Phase 1 lands). Spellings are
// final: the host agent and the platform's cards will build command lines against them, so they are guarded
// by the same surface test as every other verb from the first commit.
#[derive(Subcommand)]
enum RunnerCommand {
    /// Create a runner here and point it at its parent sandbox (same run contract as `sandbox connect`,
    /// runner env instead of a setup code, no tunnel container)
    Up {
        /// The parent sandbox's public URL — where the runner dials in
        parent_url: String,
        /// The single-use pairing the parent minted (or RUNNER_PAIR_TOKEN env)
        #[arg(long = "pair", env = "RUNNER_PAIR_TOKEN", hide_env_values = true)]
        pair_token: String,
        /// A name for the runner (defaults to a generated one)
        #[arg(long)]
        name: Option<String>,
        /// A settings-only sandbox definition (sandbox.toml) the runner's daemon seeds itself from on first
        /// boot — how the parent's agent settings arrive without an owner in the loop
        #[arg(long = "definition-file")]
        definition_file: Option<String>,
        /// The parent's approved environment overlay (a Dockerfile), built here before boot so the runner
        /// starts as the parent's twin; requires --environment-hash
        #[arg(long = "overlay-file")]
        overlay_file: Option<String>,
        /// The sha256 pinning the overlay to the bytes the parent's owner approved — only content that still
        /// hashes to it is ever built (the `ic sandbox rebuild` rule)
        #[arg(long = "environment-hash")]
        environment_hash: Option<String>,
    },
    /// List the runners on this device
    List,
    /// Remove a runner: container and volumes — its work lives in the parent's git, so nothing user-owned dies
    Remove {
        /// The runner to remove
        name: String,
        /// Skip the confirmation (headless runs)
        #[arg(short = 'y', long = "yes")]
        yes: bool,
    },
}

fn main() {
    ui::take_events_ask();
    // Before anything can make a request: ureq's HTTPS takes the process's provider (tls.rs).
    tls::install_provider();
    let cli = Cli::parse();
    if let Command::Serve { stdio } = cli.command {
        engine::adopt();
        #[cfg(windows)]
        docker::adopt_program_folder();
        std::process::exit(serve::run(stdio));
    }
    let code = execute(cli);
    if code != 0 {
        std::process::exit(code);
    }
}

/// One command, start to finish, answered with its exit code: what `ic <args>` does, and what `ic serve` runs for
/// each request it answers (serve.rs), so the two cannot drift.
fn execute(mut cli: Cli) -> i32 {
    engine::adopt();
    #[cfg(windows)]
    docker::adopt_program_folder();
    // A move between engines stops sandboxes and copies their volumes: nothing else may change them meanwhile, and a
    // background round (the machine agent's watch, keeper, tidy) is told so rather than restarting one mid-copy.
    match engine::moves::state() {
        Some(engine::moves::MoveState::Running) if !allowed_during_a_move(&cli.command) => {
            ui::error(&ui::explain(
                "Nothing was changed: sandboxes are being moved between engines on this device.",
                None,
                Some("wait for the move to finish, then run the same command again."),
            ));
            return 3;
        }
        // A move whose ic is gone left sandboxes renamed aside. The verbs a person presses roll it back first: the
        // sandbox verbs here, before they act on a sandbox that may not be there by its name, refused if that does not
        // work; the move and the PC's setup in their own flow. Background rounds wait for one of those. (2026-11-20: a
        // killed move's dead pid blocked every verb with "wait for the move to finish", which could never come, and
        // the desktop app's buttons said the same.)
        Some(engine::moves::MoveState::Interrupted(_)) if !allowed_during_a_move(&cli.command) => {
            let refused = if !recovers_an_interrupted_move(&cli.command) {
                Some(None)
            } else if matches!(cli.command, Command::Sandbox(_)) {
                engine::moves::recover(false)
                    .err()
                    .map(|util::Fail(reason)| Some(reason))
            } else {
                None
            };
            if let Some(reason) = refused {
                ui::error(&ui::explain(
                    "Nothing was changed: a move between engines on this device was interrupted part-way, and is not undone yet.",
                    reason.as_deref(),
                    Some("run `ic engine move --abort` (or the desktop app's Prepare this PC) to put every sandbox back, then run the same command again."),
                ));
                return 3;
            }
        }
        _ => {}
    }
    // A sandbox may be named by the owner's name for it as `ic sandbox list` shows it, as well as by its slug.
    if let Err(util::Fail(message)) = by_slug(&mut cli.command) {
        ui::error(&message);
        return 1;
    }
    let result = match cli.command {
        Command::Sandbox(command) => match command {
            SandboxCommand::Connect {
                setup_code,
                yes,
                replace,
            } => sandbox::connect::run(sandbox::connect::Args {
                setup_code,
                yes,
                replace,
            }),
            SandboxCommand::Update {
                slug,
                channel,
                force,
                skip_preflight,
                no_resume,
                recreate,
            } => resumed(no_resume, || {
                sandbox::recreate::run(
                    sandbox::recreate::Mode::Update {
                        channel,
                        force,
                        recreate,
                    },
                    slug,
                    preflight(skip_preflight),
                )
            }),
            SandboxCommand::Prepare {
                slug,
                channel,
                auto,
            } => sandbox::recreate::prepare(slug, channel, auto),
            SandboxCommand::Rebuild {
                slug,
                hash,
                skip_preflight,
                no_resume,
            } => resumed(no_resume, || {
                sandbox::recreate::run(
                    sandbox::recreate::Mode::Rebuild { hash },
                    Some(slug),
                    preflight(skip_preflight),
                )
            }),
            SandboxCommand::Apply { slug, hash } => sandbox::live_apply::run(slug, hash),
            SandboxCommand::Rollback {
                slug,
                to,
                skip_preflight,
                no_resume,
            } => resumed(no_resume, || {
                sandbox::recreate::run(
                    sandbox::recreate::Mode::Rollback { to },
                    slug,
                    preflight(skip_preflight),
                )
            }),
            SandboxCommand::Watch { slug, json } => {
                // The machine agent's watch sweep asks for JSON with no terminal (intent.rs names who went back).
                if json && !tty::have_tty() {
                    sandbox::intent::by_keeper();
                }
                sandbox::probation::run(slug, json)
            }
            SandboxCommand::Swaps { json } => sandbox::swaps::run(json),
            SandboxCommand::Versions { slug, json } => sandbox::versions::run(slug, json),
            SandboxCommand::Compose { slug, out } => sandbox::compose_out::run(slug, out),
            SandboxCommand::MoveOut {
                slug,
                move_id,
                plan_only,
                peer,
                connect,
                listen,
                when_idle,
            } => sandbox::device_move::move_out(sandbox::device_move::OutArgs {
                slug,
                move_id,
                plan_only,
                peer,
                connect,
                listen,
                when_idle,
            }),
            SandboxCommand::Moved { json } => sandbox::device_move::list_moved_away(json),
            SandboxCommand::MoveIn {
                slug,
                move_id,
                plan,
                peer,
                manager,
            } => sandbox::device_move::move_in(sandbox::device_move::InArgs {
                slug,
                move_id,
                plan,
                peer,
                manager,
            }),
            SandboxCommand::Backup {
                slug,
                to: Some(folder),
                all,
                json,
                ..
            } => sandbox::backup_drive::run_to(slug, all, folder, json),
            SandboxCommand::Backup {
                slug,
                repo,
                auto,
                json,
                ..
            } => sandbox::backup::run(slug, repo, auto, json),
            SandboxCommand::BackupsIn { folder, json } => {
                sandbox::backup_drive::list_in(folder, json)
            }
            SandboxCommand::BackupKit { out, json, .. } => sandbox::backup_kit::make(out, json),
            SandboxCommand::BackupKitOpen { kit, json, .. } => {
                sandbox::backup_kit::open_into_keys(kit, json)
            }
            SandboxCommand::BackupDelete { slug, json } => sandbox::backup::delete_here(slug, json),
            SandboxCommand::Backups { slug, json } => sandbox::backup::list(slug, json),
            SandboxCommand::BackupRestore {
                slug,
                snapshot,
                to,
                into,
                yes,
                repo,
                key_file,
                create,
                json,
            } => sandbox::backup::restore(
                slug, snapshot, to, into, yes, repo, key_file, create, json,
            ),
            SandboxCommand::Tidy {
                dry_run,
                json,
                auto,
            } => sandbox::tidy::run(dry_run, json, auto),
            SandboxCommand::ResetOwner { slug, yes } => sandbox::owner::run(slug, yes),
            SandboxCommand::Session { slug, .. } => sandbox::session::run_json(&slug),
            SandboxCommand::Open { slug, print } => sandbox::open::run(slug, print),
            SandboxCommand::Code {
                slug,
                lan,
                minutes,
                json,
            } => sandbox::code::run(slug, lan, minutes, json),
            SandboxCommand::Attention { .. } => sandbox::attention::run_json(),
            SandboxCommand::MeasureUsage => sandbox::usage::measure(),
            SandboxCommand::Dev {
                slug,
                skip_preflight,
                no_resume,
                recreate,
            } => resumed(no_resume, || {
                sandbox::recreate::run(
                    sandbox::recreate::Mode::Dev { recreate },
                    slug,
                    preflight(skip_preflight),
                )
            }),
            SandboxCommand::Reshape {
                slug,
                memory,
                cpus,
                privileged,
                gpus,
                swap,
                later,
                forget,
                skip_preflight,
                no_resume,
            } => {
                if no_resume {
                    sandbox::resume::decline();
                }
                let ask = ask_of(memory, cpus, privileged, gpus, swap);
                if forget {
                    sandbox::desired::forget(slug)
                } else if later {
                    sandbox::desired::save_later(slug, ask)
                } else {
                    sandbox::recreate::reshape(slug, ask, preflight(skip_preflight))
                }
            }
            SandboxCommand::Shape {
                slug,
                set,
                memory,
                cpus,
                privileged,
                gpus,
                swap,
                when,
                forget,
                skip_preflight,
                no_resume,
            } => match (forget, when) {
                (true, _) | (false, None) => sandbox::desired::forget(slug),
                (false, Some(when)) => {
                    if no_resume {
                        sandbox::resume::decline();
                    }
                    let ask = if set.is_empty() {
                        Ok(ask_of(memory, cpus, privileged, gpus, swap))
                    } else {
                        shape::Ask::from_fields(&set)
                    };
                    ask.and_then(|ask| {
                        sandbox::desired::set(
                            slug,
                            ask,
                            match when {
                                When::Now => sandbox::desired::When::Now,
                                When::NextRestart => sandbox::desired::When::NextRestart,
                            },
                            preflight(skip_preflight),
                        )
                    })
                }
            },
            SandboxCommand::Egress {
                slug,
                policy,
                follow,
                json,
            } => {
                if json {
                    ui::send_human_to_stderr();
                }
                match (follow, slug, policy) {
                    (true, _, _) => sandbox::egress::follow(),
                    (false, Some(slug), Some(policy)) => sandbox::egress::set(&slug, &policy, json),
                    (false, Some(slug), None) => sandbox::egress::show(&slug, json),
                    (false, None, _) => Err(util::Fail(
                        "name the sandbox: ic sandbox egress <slug>".to_string(),
                    )),
                }
            }
            SandboxCommand::Start { slug, no_resume } => resumed(no_resume, || {
                sandbox::power::run(sandbox::power::Power::Start, slug)
            }),
            SandboxCommand::Stop { slug, resume } => {
                if resume {
                    sandbox::resume::pause();
                }
                sandbox::power::run(sandbox::power::Power::Stop, slug)
            }
            SandboxCommand::Claim { slug } => sandbox::takeover::claim(slug),
            SandboxCommand::Restart { slug, no_resume } => resumed(no_resume, || {
                sandbox::power::run(sandbox::power::Power::Restart, slug)
            }),
            SandboxCommand::Sleep {
                slug,
                idle,
                json,
                source,
                reason,
                unattended,
            } => keeper_if(source == FixSource::Agent, || {
                sandbox::sleep::run(sandbox::sleep::Args {
                    slug,
                    idle,
                    json,
                    source: source.source(),
                    reason,
                    unattended,
                })
            }),
            SandboxCommand::Wakes { json, source, wait } => {
                sandbox::sleep::wakes(sandbox::sleep::WakesArgs {
                    json,
                    source: source.source(),
                    wait_ms: wait * 1_000,
                })
            }
            SandboxCommand::Logs { slug, tail } => sandbox::logs::run(slug, tail),
            SandboxCommand::Inspect {
                slug,
                command,
                args,
            } => sandbox::inspect::run(slug, command, args),
            SandboxCommand::Doctor { slug, json } => sandbox::fix::run(sandbox::fix::Args {
                slug,
                code: None,
                mode: sandbox::fix::Mode::Doctor,
                json,
                source: sandbox::fix::model::Source::Command,
            }),
            SandboxCommand::Fix {
                slug,
                code,
                auto,
                yes,
                accept,
                json,
                source,
            } => keeper_if(auto || source == FixSource::Agent, || {
                sandbox::fix::run(sandbox::fix::Args {
                    slug,
                    code,
                    mode: sandbox::fix::Mode::Fix { auto, yes, accept },
                    json,
                    source: source.source(),
                })
            }),
            SandboxCommand::List { json: false } => sandbox::list(),
            SandboxCommand::List { json: true } => sandbox::listing::list_json(),
            SandboxCommand::Remove {
                slugs,
                all,
                yes,
                agent_auth,
                now,
                confirm,
            } => sandbox::remove::run_typed(
                sandbox::remove::Args {
                    slugs,
                    all,
                    yes,
                    agent_auth,
                    now,
                },
                confirm,
            ),
            SandboxCommand::Restore { slug, yes } => {
                sandbox::restore::run(sandbox::restore::Args { slug, yes })
            }
            // --yes still parses for the scripts that pass it, and answers nothing: a purge is typed or --confirm.
            SandboxCommand::Purge {
                slugs,
                all,
                yes: _,
                confirm,
            } => sandbox::restore::purge(sandbox::restore::PurgeArgs {
                slugs,
                all,
                confirm,
            }),
        },
        Command::Runner(command) => match command {
            RunnerCommand::Up {
                parent_url,
                pair_token,
                name,
                definition_file,
                overlay_file,
                environment_hash,
            } => runner::up(runner::Up {
                parent_url,
                pair_token,
                name,
                definition_file,
                overlay_file,
                environment_hash,
            }),
            RunnerCommand::List => runner::list(),
            RunnerCommand::Remove { name, yes } => runner::remove(name, yes),
        },
        Command::Image(ImageCommand::Prefetch { image }) => {
            image_cache::prefetch(&image_or_default(image))
        }
        Command::Image(ImageCommand::Load { image }) => {
            image_cache::load_now(&image_or_default(image))
        }
        Command::Docker(DockerCommand::Prepare { yes, dry_run }) => {
            // A move between engines cut off part-way is rolled back before the setup runs, so Prepare this PC heals
            // it. Not getting there yet (an engine that does not answer) is said and left for the move step, which
            // tries again once the setup has the engines up and refuses to move until it has.
            if !dry_run {
                if let Err(util::Fail(reason)) = engine::moves::recover(false) {
                    ui::warn(&format!(
                        "an interrupted move between engines is not undone yet: {reason}"
                    ));
                }
            }
            prepare::run(prepare::Args {
                // The desktop app has no terminal to answer a question on, so its consent arrives as the same
                // environment variable connect.sh has always used for a headless install.
                yes: yes || std::env::var("INSTALL_DOCKER").as_deref() == Ok("1"),
                dry_run,
            })
        }
        Command::Engine { command } => match command {
            None => engine::default_action(),
            Some(EngineCommand::Fetch) => engine::run_fetch(),
            Some(EngineCommand::Status { json }) => engine::run_status(json),
            Some(EngineCommand::Disk {
                json,
                consumers,
                max_age,
                kept,
                relieve,
                relieve_level,
                trim,
            }) => engine::run_disk(engine::DiskArgs {
                json,
                consumers,
                max_age_minutes: max_age,
                kept,
                relieve,
                relieve_level: relieve_level.map(ReliefLevel::level),
                trim,
            }),
            Some(EngineCommand::Compact {
                force,
                yes,
                wsl,
                json,
            }) => engine::run_compact(engine::CompactArgs {
                force,
                yes,
                wsl,
                json,
            }),
            Some(EngineCommand::Install) => engine::run_install(),
            Some(EngineCommand::Start { quiet, app }) => engine::run_start(quiet, app),
            Some(EngineCommand::Stop {
                until_app_opens: true,
            }) => engine::run_stop_until_app_opens(),
            Some(EngineCommand::Stop { .. }) => engine::run_stop(),
            Some(EngineCommand::Mode { mode, json }) => engine::run_mode(mode.as_deref(), json),
            Some(EngineCommand::Daemon {
                daemon,
                from,
                leave,
                yes,
                json,
            }) => engine::run_daemon(daemon.as_deref(), from.as_deref(), leave, yes, json),
            Some(EngineCommand::Hold) => engine::run_hold(),
            Some(EngineCommand::Restart { wsl }) => engine::run_restart(wsl),
            Some(EngineCommand::Move { abort: true, .. }) => engine::moves::abort(),
            Some(EngineCommand::Move { to, yes, .. }) => engine::moves::run(engine::moves::Args {
                to: to.unwrap_or_default(),
                yes,
            }),
            Some(EngineCommand::Cleanup { now }) => engine::moves::cleanup(now),
            Some(EngineCommand::Prefer { engine }) => engine::run_prefer(&engine),
            Some(EngineCommand::Update) => engine::run_update(),
            Some(EngineCommand::Remove { yes }) => engine::run_remove(yes),
            Some(EngineCommand::Relay) => engine::run_relay(),
            Some(EngineCommand::Copy {
                to,
                volumes,
                images,
                helper,
                containers,
                from_host,
                to_host,
            }) => engine::run_copy(engine::CopyArgs {
                to,
                volumes,
                images,
                helper,
                containers,
                from_host,
                to_host,
            }),
            Some(EngineCommand::Wsl { action, distro }) => engine::run_wsl(action, distro),
        },
        Command::Os(command) => run_os(command),
        Command::Features { json } => features::run(json),
        // main answers `serve` before it gets here; a request asking for one is refused by serve.rs's own list.
        Command::Serve { .. } => Err(util::Fail(
            "ic serve is not a command ic serve answers.".into(),
        )),
        Command::Uninstall {
            keep_sandboxes,
            delete_data,
            confirm,
            yes,
            dry_run,
            ini,
            without_app,
            nested,
        } => uninstall::run(uninstall::Args {
            keep_sandboxes,
            delete_data,
            confirm,
            yes,
            dry_run,
            ini,
            without_app,
            nested,
        }),
    };
    if let Err(util::Fail(message)) = result {
        ui::error(&message);
        return 1;
    }
    0
}

/// Every name a command gives for a sandbox already on this device turned into its slug (sandbox::slug_for), before
/// anything runs, and only here: each lookup of a name that is not a slug asks docker about every sandbox, so the verbs
/// take the slug as given (sandbox::resolve_slug resolves nothing). Not the names of sandboxes that are not live here:
/// one to restore or purge from the trash, one arriving in a move, and the backup a `backup-restore` reads from, which
/// names a backup, possibly another machine's, and must never be swapped for a local sandbox that shares its name.
fn by_slug(command: &mut Command) -> util::Result<()> {
    for given in named_sandboxes(command) {
        *given = sandbox::slug_for(std::mem::take(given))?;
    }
    Ok(())
}

/// The sandbox names a command carries that stand for a sandbox on this device.
fn named_sandboxes(command: &mut Command) -> Vec<&mut String> {
    match command {
        Command::Sandbox(command) => match command {
            SandboxCommand::Update { slug, .. }
            | SandboxCommand::Prepare { slug, .. }
            | SandboxCommand::Open { slug, .. }
            | SandboxCommand::Code { slug, .. }
            | SandboxCommand::Rollback { slug, .. }
            | SandboxCommand::Watch { slug, .. }
            | SandboxCommand::Versions { slug, .. }
            | SandboxCommand::Backup { slug, .. }
            | SandboxCommand::Backups { slug, .. }
            | SandboxCommand::Dev { slug, .. }
            | SandboxCommand::Egress { slug, .. }
            | SandboxCommand::Start { slug, .. }
            | SandboxCommand::Stop { slug, .. }
            | SandboxCommand::Claim { slug }
            | SandboxCommand::Restart { slug, .. }
            | SandboxCommand::Sleep { slug, .. }
            | SandboxCommand::Logs { slug, .. }
            | SandboxCommand::Doctor { slug, .. }
            | SandboxCommand::Fix { slug, .. } => slug.iter_mut().collect(),
            SandboxCommand::Rebuild { slug, .. }
            | SandboxCommand::Apply { slug, .. }
            | SandboxCommand::Compose { slug, .. }
            | SandboxCommand::MoveOut { slug, .. }
            | SandboxCommand::ResetOwner { slug, .. }
            | SandboxCommand::Session { slug, .. }
            | SandboxCommand::Reshape { slug, .. }
            | SandboxCommand::Shape { slug, .. }
            | SandboxCommand::Inspect { slug, .. } => vec![slug],
            SandboxCommand::Remove { slugs, .. } => slugs.iter_mut().collect(),
            // The sandbox written over is one on this device; the backup's own slug is matched exactly (backup.rs).
            SandboxCommand::BackupRestore { into, .. } => into.iter_mut().collect(),
            _ => Vec::new(),
        },
        Command::Os(OsCommand::Drives(OsDrivesCommand::Import { to, .. })) => vec![to],
        Command::Os(OsCommand::Screen(
            ScreenCommand::Allow { slug, .. } | ScreenCommand::Deny { slug },
        )) => {
            vec![slug]
        }
        Command::Os(OsCommand::Devices(
            DevicesCommand::Allow { slug, .. } | DevicesCommand::Deny { slug, .. },
        )) => vec![slug],
        _ => Vec::new(),
    }
}

/// The verbs that roll an interrupted move back before anything else (engine/moves.rs `recover`): the move itself, its
/// `--abort`, the PC's setup (the desktop app's Prepare this PC), and the sandbox verbs a person presses, which the
/// desktop app's buttons run through recreate.ps1 and the machine agent's tools run when asked. The machine agent's
/// own rounds never do (`fix --auto`, `prepare --auto`, `backup`, `tidy`, `watch`, `sleep`, `wakes`), nor reads:
/// undoing a move starts engines and containers.
fn recovers_an_interrupted_move(command: &Command) -> bool {
    match command {
        Command::Engine {
            command:
                Some(
                    EngineCommand::Move { .. }
                    | EngineCommand::Daemon {
                        daemon: Some(_), ..
                    },
                ),
        } => true,
        Command::Docker(DockerCommand::Prepare { dry_run, .. }) => !*dry_run,
        Command::Sandbox(command) => match command {
            SandboxCommand::Prepare { auto, .. } | SandboxCommand::Fix { auto, .. } => !*auto,
            SandboxCommand::Connect { .. }
            | SandboxCommand::Update { .. }
            | SandboxCommand::Rebuild { .. }
            | SandboxCommand::Rollback { .. }
            | SandboxCommand::Reshape { .. }
            | SandboxCommand::Shape { .. }
            | SandboxCommand::Start { .. }
            | SandboxCommand::Stop { .. }
            | SandboxCommand::Restart { .. }
            | SandboxCommand::Remove { .. }
            | SandboxCommand::Restore { .. } => true,
            _ => false,
        },
        _ => false,
    }
}

/// What may run while a move between engines is in progress: reading, never changing a sandbox or an engine.
fn allowed_during_a_move(command: &Command) -> bool {
    match command {
        Command::Sandbox(command) => matches!(
            command,
            SandboxCommand::Versions { .. }
                | SandboxCommand::Backups { .. }
                | SandboxCommand::BackupsIn { .. }
                | SandboxCommand::Logs { .. }
                | SandboxCommand::Inspect { .. }
                | SandboxCommand::Doctor { .. }
                | SandboxCommand::List { .. }
                | SandboxCommand::Moved { .. }
                | SandboxCommand::Attention { .. }
                | SandboxCommand::MeasureUsage
        ),
        Command::Engine { command } => matches!(
            command,
            None | Some(EngineCommand::Status { .. })
                | Some(EngineCommand::Mode { mode: None, .. })
                | Some(EngineCommand::Daemon { daemon: None, .. })
                | Some(EngineCommand::Fetch)
                | Some(EngineCommand::Disk {
                    relieve: false,
                    trim: false,
                    ..
                })
        ),
        Command::Image(_) | Command::Features { .. } => true,
        // Reading what is here changes nothing; an uninstall waits for the move like every other change.
        Command::Uninstall { dry_run, .. } => *dry_run,
        Command::Docker(DockerCommand::Prepare { dry_run, .. }) => *dry_run,
        // The lock screen's check reads nothing of an engine, and refusing it would keep the owner out of their screen.
        Command::Os(OsCommand::Lock(LockCommand::Check | LockCommand::Status { .. })) => true,
        Command::Os(OsCommand::Recovery(_)) => true,
        _ => false,
    }
}

/// Run a verb that restarts or recreates a sandbox, with `--no-resume` declining the daemon's resume ask first
/// (sandbox/resume.rs).
fn resumed(no_resume: bool, verb: impl FnOnce() -> util::Result<()>) -> util::Result<()> {
    if no_resume {
        sandbox::resume::decline();
    }
    verb()
}

/// `ic os devices`: the powers a flag names, both for a `deny` that names none (os/devices.rs).
#[cfg(target_os = "linux")]
fn run_os_devices(command: DevicesCommand) -> util::Result<()> {
    use os::devices::Power;
    let powers = |controllers: bool, kvm: bool| -> Vec<Power> {
        let named: Vec<Power> = [(controllers, Power::Controllers), (kvm, Power::Kvm)]
            .into_iter()
            .filter_map(|(on, power)| on.then_some(power))
            .collect();
        if named.is_empty() {
            vec![Power::Controllers, Power::Kvm]
        } else {
            named
        }
    };
    match command {
        DevicesCommand::Serve => os::devices::serve(),
        DevicesCommand::Status { json } => os::devices::status(json),
        DevicesCommand::Allow {
            slug,
            controllers,
            kvm,
        } => os::devices::set(&slug, &powers(controllers, kvm), true),
        DevicesCommand::Deny {
            slug,
            controllers,
            kvm,
        } => os::devices::set(&slug, &powers(controllers, kvm), false),
    }
}

/// `ic os`: refused with exit 3 off Intentic OS, before anything else (os/mod.rs).
#[cfg(unix)]
fn run_os(command: OsCommand) -> util::Result<()> {
    os::gate();
    match command {
        #[cfg(target_os = "linux")]
        OsCommand::Screen(ScreenCommand::Serve) => os::screen::serve(),
        #[cfg(target_os = "linux")]
        OsCommand::Screen(ScreenCommand::Status { json }) => os::screen::status(json),
        #[cfg(target_os = "linux")]
        OsCommand::Screen(ScreenCommand::Allow { slug, trusted }) => os::screen::set_allowed(
            &slug,
            if trusted {
                os::screen::Leave::Trusted
            } else {
                os::screen::Leave::Ordinary
            },
        ),
        #[cfg(target_os = "linux")]
        OsCommand::Screen(ScreenCommand::Deny { slug }) => {
            os::screen::set_allowed(&slug, os::screen::Leave::None)
        }
        #[cfg(not(target_os = "linux"))]
        OsCommand::Screen(_) => Err(util::Fail(
            "Screen sharing requires Intentic OS on Linux.".to_string(),
        )),
        #[cfg(target_os = "linux")]
        OsCommand::Devices(command) => run_os_devices(command),
        #[cfg(not(target_os = "linux"))]
        OsCommand::Devices(_) => Err(util::Fail(
            "Device grants require Intentic OS on Linux.".to_string(),
        )),
        #[cfg(target_os = "linux")]
        OsCommand::Bar => os::bar::run(),
        #[cfg(not(target_os = "linux"))]
        OsCommand::Bar => Err(util::Fail(
            "The desktop system bar requires Intentic OS on Linux.".to_string(),
        )),
        OsCommand::Watch { json } => os::watch::run(json),
        OsCommand::Lock(command) => match command {
            LockCommand::Status { json } => os::lock::status(json),
            LockCommand::SetPin => os::lock::set_pin(),
            LockCommand::Off => os::lock::off(),
            LockCommand::Check => os::lock::check(),
            LockCommand::Skip => os::lock::skip(),
        },
        OsCommand::Status { json } => os::status::run(json),
        OsCommand::Update {
            check,
            json,
            apply,
            scheduled,
            no_resume,
        } => resumed(no_resume, || {
            os::update::run(os::update::Args {
                check,
                json,
                apply,
                scheduled,
            })
        }),
        OsCommand::Rollback { apply, no_resume } => {
            resumed(no_resume, || os::update::rollback(apply))
        }
        OsCommand::Channel { name } => os::update::channel(&name),
        OsCommand::Reboot {
            recovery,
            no_resume,
        } => resumed(
            no_resume,
            if recovery {
                os::reboot::to_recovery
            } else {
                os::reboot::orderly
            },
        ),
        OsCommand::Shutdown { no_resume } => resumed(no_resume, os::reboot::shutdown),
        OsCommand::Record => os::reboot::record(),
        OsCommand::Health { wait } => os::health::run(wait),
        OsCommand::Signed { note, signature } => os::base::signed(&note, &signature),
        OsCommand::Pair {
            port,
            no_lan,
            no_console,
        } => os::pair::run(os::pair::Args {
            port,
            no_lan,
            no_console,
        }),
        OsCommand::Network(command) => run_os_network(command),
        OsCommand::Sound(command) => run_os_sound(command),
        OsCommand::Power(OsPowerCommand::Status { json }) => os::power::status(json),
        OsCommand::Display(command) => match command {
            OsDisplayCommand::List { json } => os::display::list(json),
            OsDisplayCommand::Set {
                output,
                mode,
                scale,
            } => os::display::set(&output, mode.as_deref(), scale),
            OsDisplayCommand::Brightness { level: _, json: _ } => Err(util::Fail(
                "The brightness of a screen requires Intentic OS's own ic.".to_string(),
            )),
        },
        OsCommand::Keyboard(command) => match command {
            OsKeyboardCommand::Status { json } => os::keyboard::status(json),
            OsKeyboardCommand::Layouts { json } => os::keyboard::list(json),
            OsKeyboardCommand::Set { layout, variant } => {
                os::keyboard::set(&layout, variant.as_deref())
            }
        },
        OsCommand::Bluetooth { args: _ } => Err(util::Fail(
            "Bluetooth requires Intentic OS's own ic.".to_string(),
        )),
        OsCommand::Pointer(command) => match command {
            OsPointerCommand::Status { json } => os::pointer::status(json),
            OsPointerCommand::HighVisibility { state, json } => {
                os::pointer::high_visibility(state == Switch::On, json)
            }
            OsPointerCommand::Set {
                device,
                tap,
                natural_scroll,
                speed,
                acceleration,
                json,
            } => os::pointer::set(
                match device {
                    PointerDevice::Touchpad => os::pointer::Device::Touchpad,
                    PointerDevice::Mouse => os::pointer::Device::Mouse,
                },
                os::pointer::Choice {
                    tap: tap.map(|switch| switch == Switch::On),
                    natural_scroll: natural_scroll.map(|switch| switch == Switch::On),
                    speed,
                    acceleration: acceleration.map(|switch| switch == Switch::On),
                },
                json,
            ),
        },
        OsCommand::Clock(command) => match command {
            OsClockCommand::Status { json } => os::clock::status(json),
            OsClockCommand::Zones { json } => os::clock::list(json),
            OsClockCommand::SetTimezone { zone } => os::clock::set_timezone(&zone),
        },
        OsCommand::Drives(command) => match command {
            OsDrivesCommand::List { json } => os::drives::list(json),
            OsDrivesCommand::Files { device, path, json } => {
                os::drives::files(&device, path.as_deref(), json)
            }
            OsDrivesCommand::Import {
                device,
                to,
                path,
                from,
                json,
            } => os::drives::import(os::drives::Import {
                device,
                to,
                path,
                from,
                json,
            }),
            OsDrivesCommand::Eject { device } => os::drives::eject(&device),
        },
        OsCommand::Recovery(OsRecoveryCommand::Show { json }) => os::recovery::show(json),
        OsCommand::Trust { slug, off } => os::policy::trust(&slug, !off),
        #[cfg(target_os = "linux")]
        OsCommand::OwnSandbox(command) => match command {
            OsOwnSandboxCommand::Status { json } => os::own_sandbox::status(json),
            OsOwnSandboxCommand::Claim {
                slug,
                sandbox,
                account,
            } => os::own_sandbox::claim(&slug, &sandbox, &account),
            OsOwnSandboxCommand::Settle => os::own_sandbox::settle(),
        },
        #[cfg(not(target_os = "linux"))]
        OsCommand::OwnSandbox(_) => Err(util::Fail(
            "A machine's own sandbox requires Intentic OS on Linux.".to_string(),
        )),
    }
}

/// `ic os network …` (os/network.rs).
#[cfg(unix)]
fn run_os_network(command: OsNetworkCommand) -> util::Result<()> {
    match command {
        OsNetworkCommand::Status { json } => os::network::status(json),
        OsNetworkCommand::Wifi(OsWifiCommand::List { json }) => os::network::wifi_list(json),
        OsNetworkCommand::Wifi(OsWifiCommand::Connect {
            ssid,
            password_stdin,
        }) => os::network::wifi_connect(&ssid, password_stdin),
        OsNetworkCommand::Wifi(OsWifiCommand::Forget { ssid }) => os::network::wifi_forget(&ssid),
        OsNetworkCommand::Wifi(OsWifiCommand::On) => os::network::wifi_radio(true),
        OsNetworkCommand::Wifi(OsWifiCommand::Off) => os::network::wifi_radio(false),
    }
}

/// `ic os sound …` (os/sound.rs).
#[cfg(unix)]
fn run_os_sound(command: OsSoundCommand) -> util::Result<()> {
    let change = |volume, mute, unmute, json| os::sound::Change {
        volume,
        muted: if mute {
            Some(true)
        } else if unmute {
            Some(false)
        } else {
            None
        },
        json,
    };
    match command {
        OsSoundCommand::Status { json } => os::sound::status(json),
        OsSoundCommand::Set {
            volume,
            mute,
            unmute,
            json,
        } => os::sound::set(change(volume, mute, unmute, json)),
        OsSoundCommand::Outputs { json } => os::sound::outputs(json),
        OsSoundCommand::Output { id } => os::sound::output(id),
        OsSoundCommand::Inputs { json } => os::sound::inputs(json),
        OsSoundCommand::Input { id } => os::sound::input(id),
        OsSoundCommand::SetInput {
            volume,
            mute,
            unmute,
            json,
        } => os::sound::set_input(change(volume, mute, unmute, json)),
    }
}

/// Intentic OS is a Linux: on Windows the group has nothing to manage, and says so with the same exit code.
#[cfg(windows)]
fn run_os(_command: OsCommand) -> util::Result<()> {
    ui::error("ic os manages Intentic OS, which is a Linux; there is nothing for it to manage on Windows.");
    std::process::exit(os::NOT_INTENTIC_OS);
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    /* THE ARGUMENT SURFACE, asserted — the shims and the platform's cards build command lines against it. */

    #[test]
    fn the_command_tree_is_internally_consistent() {
        // clap's own audit: duplicate flags, conflicting shorts, bad arg definitions. It panics on a defect
        // that would otherwise only appear when a user typed the offending combination.
        Cli::command().debug_assert();
    }

    #[test]
    fn screen_commands_parse_serve_and_json_status() {
        assert!(matches!(
            parse(&["os", "screen", "serve"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Screen(ScreenCommand::Serve)),
                ..
            })
        ));
        assert!(matches!(
            parse(&["os", "screen", "status", "--json"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Screen(ScreenCommand::Status { json: true })),
                ..
            })
        ));
        assert!(matches!(
            parse(&["os", "screen", "allow", "work"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Screen(ScreenCommand::Allow { slug, trusted: false })),
                ..
            }) if slug == "work"
        ));
        assert!(matches!(
            parse(&["os", "screen", "allow", "home", "--trusted"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Screen(ScreenCommand::Allow { slug, trusted: true })),
                ..
            }) if slug == "home"
        ));
        assert!(parse(&["os", "screen", "deny", "home", "--trusted"]).is_err());
        assert!(matches!(
            parse(&["os", "screen", "deny", "work"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Screen(ScreenCommand::Deny { slug })),
                ..
            }) if slug == "work"
        ));
        assert!(parse(&["os", "screen", "allow"]).is_err());
    }

    #[test]
    fn device_commands_parse_and_allow_names_at_least_one_device() {
        assert!(matches!(
            parse(&["os", "devices", "serve"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Serve)),
                ..
            })
        ));
        assert!(matches!(
            parse(&["os", "devices", "status", "--json"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Status { json: true })),
                ..
            })
        ));
        assert!(matches!(
            parse(&["os", "devices", "allow", "games", "--controllers"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Allow { slug, controllers: true, kvm: false })),
                ..
            }) if slug == "games"
        ));
        assert!(matches!(
            parse(&["os", "devices", "allow", "winvm", "--kvm", "--controllers"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Allow {
                    controllers: true,
                    kvm: true,
                    ..
                })),
                ..
            })
        ));
        assert!(parse(&["os", "devices", "allow", "games"]).is_err());
        assert!(parse(&["os", "devices", "allow", "--kvm"]).is_err());
        assert!(matches!(
            parse(&["os", "devices", "deny", "games"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Deny {
                    controllers: false,
                    kvm: false,
                    ..
                })),
                ..
            })
        ));
        assert!(matches!(
            parse(&["os", "devices", "deny", "games", "--kvm"]),
            Ok(Cli {
                command: Command::Os(OsCommand::Devices(DevicesCommand::Deny {
                    controllers: false,
                    kvm: true,
                    ..
                })),
                ..
            })
        ));
    }

    fn parse(args: &[&str]) -> Result<Cli, clap::Error> {
        Cli::try_parse_from(std::iter::once("ic").chain(args.iter().copied()))
    }

    #[test]
    fn rebuild_requires_both_the_slug_and_the_hash() {
        // The hash is the TRUST ANCHOR: the overlay lives on a volume the agent can write, so only content
        // that still hashes to what the owner reviewed may be built. Optional would defeat the whole check.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Rebuild {
                    slug,
                    hash,
                    skip_preflight: false,
                    no_resume: false,
                }),
        }) = parse(&["sandbox", "rebuild", "abc123", "deadbeef"])
        else {
            panic!("rebuild did not parse")
        };
        assert_eq!((slug.as_str(), hash.as_str()), ("abc123", "deadbeef"));
        assert!(
            parse(&["sandbox", "rebuild", "abc123"]).is_err(),
            "a hashless rebuild must be refused"
        );
        assert!(parse(&["sandbox", "rebuild"]).is_err());
    }

    #[test]
    fn apply_takes_the_slug_and_the_hash_as_rebuild_does() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Apply { slug, hash }),
        }) = parse(&["sandbox", "apply", "abc123", "deadbeef"])
        else {
            panic!("apply did not parse")
        };
        assert_eq!((slug.as_str(), hash.as_str()), ("abc123", "deadbeef"));
        assert!(
            parse(&["sandbox", "apply", "abc123"]).is_err(),
            "a hashless apply must be refused"
        );
    }

    #[test]
    fn preparing_takes_the_same_shape_as_updating_because_it_is_the_same_flow_stopped_early() {
        // The card and the connected-device agent build `prepare` and `update` command lines from one
        // place; an argument that binds differently between them would download for one channel and swap
        // onto another.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Prepare {
                    slug,
                    channel,
                    auto,
                }),
        }) = parse(&["sandbox", "prepare", "abc123", "--channel", "beta"])
        else {
            panic!("prepare did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc123"));
        assert_eq!(channel.as_deref(), Some("beta"));
        assert!(!auto, "a hand-typed prepare must not be unattended");
        assert!(parse(&["sandbox", "prepare", "abc123", "--channel"]).is_err());
        assert!(parse(&["sandbox", "prepare", "extra", "extra2"]).is_err());
    }

    #[test]
    fn auto_is_a_bare_flag_on_prepare_and_nowhere_else() {
        // The machine agent's background tick builds this exact command line (@intentic/machine's
        // auto-prepare). `--auto` softens refusals into skips, so a verb that ACCEPTED it while ignoring it
        // would run unattended with the attended flow's behaviour — worse than a parse error.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Prepare { slug, auto, .. }),
        }) = parse(&["sandbox", "prepare", "abc123", "--auto"])
        else {
            panic!("prepare --auto did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc123"));
        assert!(auto);
        assert!(parse(&["sandbox", "update", "abc123", "--auto"]).is_err());
        // A bare flag must not swallow the slug beside it: flag-first is how a generated argv often lands.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Prepare { slug, auto, .. }),
        }) = parse(&["sandbox", "prepare", "--auto", "abc123"])
        else {
            panic!("prepare --auto <slug> did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc123"));
        assert!(auto);
    }

    #[test]
    fn the_slug_is_optional_exactly_where_one_sandbox_can_be_inferred() {
        // update/rollback/dev/prepare fall back to detecting the single sandbox; rebuild never does (it is
        // always handed a specific slug by the Environment card).
        for verb in ["update", "rollback", "dev", "prepare"] {
            assert!(
                parse(&["sandbox", verb]).is_ok(),
                "{verb} must accept a bare invocation"
            );
            assert!(
                parse(&["sandbox", verb, "abc123"]).is_ok(),
                "{verb} must accept a slug"
            );
        }
    }

    #[test]
    fn update_takes_a_channel_by_name_and_refuses_a_bare_one() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Update {
                    slug,
                    channel,
                    force,
                    skip_preflight,
                    ..
                }),
        }) = parse(&["sandbox", "update", "abc123", "--channel", "core-stable"])
        else {
            panic!("update --channel did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc123"));
        assert_eq!(channel.as_deref(), Some("core-stable"));
        // The guard that refuses to update a checkout-built sandbox is only lifted by asking for it.
        assert!(!force);
        // So is the pre-flight's refusal.
        assert!(!skip_preflight);
        // A valueless --channel must not swallow the next thing or default to something.
        assert!(parse(&["sandbox", "update", "abc123", "--channel"]).is_err());
    }

    #[test]
    fn update_force_is_a_flag_that_takes_no_value() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Update { force: true, .. }),
        }) = parse(&["sandbox", "update", "abc123", "--force"])
        else {
            panic!("update --force did not parse")
        };
        assert!(parse(&["sandbox", "update", "abc123", "--force", "yes"]).is_err());
    }

    /* `--skip-preflight` lifts a refusal that protects the owner's data, so it binds on every verb that swaps and on nothing that does not. */
    #[test]
    fn skip_preflight_is_a_bare_flag_on_every_swap_and_never_implied() {
        let skips = |args: &[&str]| -> Option<bool> {
            match parse(args).ok()?.command {
                Command::Sandbox(SandboxCommand::Update { skip_preflight, .. })
                | Command::Sandbox(SandboxCommand::Rebuild { skip_preflight, .. })
                | Command::Sandbox(SandboxCommand::Rollback { skip_preflight, .. })
                | Command::Sandbox(SandboxCommand::Dev { skip_preflight, .. })
                | Command::Sandbox(SandboxCommand::Reshape { skip_preflight, .. }) => {
                    Some(skip_preflight)
                }
                _ => None,
            }
        };
        for verb in [
            &["sandbox", "update", "abc123"][..],
            &["sandbox", "rollback", "abc123"],
            &["sandbox", "dev", "abc123"],
            &["sandbox", "rebuild", "abc123", "deadbeef"],
            &["sandbox", "reshape", "abc123", "--memory", "12g"],
        ] {
            assert_eq!(
                skips(verb),
                Some(false),
                "{verb:?} must pre-flight unless asked not to"
            );
            let skipped: Vec<&str> = verb.iter().copied().chain(["--skip-preflight"]).collect();
            assert_eq!(skips(&skipped), Some(true), "{skipped:?}");
            // A bare flag: it must not swallow a value, nor the slug beside it when it comes first.
            let valued: Vec<&str> = skipped.iter().copied().chain(["yes"]).collect();
            assert!(parse(&valued).is_err(), "{valued:?}");
        }
        assert_eq!(
            skips(&["sandbox", "update", "--skip-preflight", "abc123"]),
            Some(true)
        );
        // A prepare never swaps, so there is nothing to skip; accepting the flag would be a promise it ignores.
        assert!(parse(&["sandbox", "prepare", "abc123", "--skip-preflight"]).is_err());
        // Neither does a reshape that only saves or forgets an ask.
        assert!(parse(&[
            "sandbox",
            "reshape",
            "abc123",
            "--memory",
            "12g",
            "--later",
            "--skip-preflight"
        ])
        .is_err());
        assert!(parse(&[
            "sandbox",
            "reshape",
            "abc123",
            "--forget",
            "--skip-preflight"
        ])
        .is_err());
        // A bare reshape applies what is saved, which is a restart, so it takes the flag.
        assert_eq!(
            skips(&["sandbox", "reshape", "abc123", "--skip-preflight"]),
            Some(true)
        );
    }

    #[test]
    fn connect_binds_the_setup_code_positionally_and_yes_is_a_flag() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Connect {
                    setup_code,
                    yes,
                    replace,
                }),
        }) = parse(&["sandbox", "connect", "abc123", "-y"])
        else {
            panic!("connect did not parse")
        };
        assert_eq!(setup_code.as_deref(), Some("abc123"));
        assert!(yes);
        // -y answers the other-sandboxes question only; reinstalling one that exists takes its own flag.
        assert!(!replace);
        // The desktop app and the shims both pass -y; --force is the historical alias the scripts accepted.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Connect { yes, .. }),
        }) = parse(&["sandbox", "connect", "abc", "--force"])
        else {
            panic!("--force alias did not parse")
        };
        assert!(yes);
        // A codeless connect is legal: the headless path carries CONNECT_TOKEN in the env instead.
        assert!(parse(&["sandbox", "connect"]).is_ok());
    }

    /* A SETUP CODE IS A VALUE, WHATEVER IT STARTS WITH — the shims pass it behind `--` so it stays one. */
    #[test]
    fn connect_takes_a_hyphen_leading_code_after_the_end_of_flags_marker() {
        // Bare, a code like this is argv this parser is right to refuse: it cannot tell it from a flag.
        assert!(parse(&["sandbox", "connect", "-Tq9xk", "-y"]).is_err());
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Connect {
                    setup_code, yes, ..
                }),
        }) = parse(&["sandbox", "connect", "-y", "--", "-Tq9xk"])
        else {
            panic!("connect did not take a hyphen-leading code behind --")
        };
        assert_eq!(setup_code.as_deref(), Some("-Tq9xk"));
        assert!(yes);
    }

    /* THE MACHINE AGENT'S RECONNECT: the argv @intentic/machine builds (icConnectArgs) parses to a replace of that code. */
    #[test]
    fn connect_replace_is_its_own_flag_beside_yes_ahead_of_the_code() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Connect {
                    setup_code,
                    yes,
                    replace,
                }),
        }) = parse(&["sandbox", "connect", "-y", "--replace", "--", "-Tq9xk"])
        else {
            panic!("connect --replace did not parse")
        };
        assert_eq!(setup_code.as_deref(), Some("-Tq9xk"));
        assert!(yes && replace);
        // Behind `--` it is the code, not the flag.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Connect {
                    setup_code,
                    replace,
                    ..
                }),
        }) = parse(&["sandbox", "connect", "--", "--replace"])
        else {
            panic!("a code spelled like the flag did not parse")
        };
        assert_eq!(setup_code.as_deref(), Some("--replace"));
        assert!(!replace);
    }

    #[test]
    fn engine_disk_reads_only_by_default_and_relieves_only_when_asked() {
        let Ok(Cli {
            command:
                Command::Engine {
                    command:
                        Some(EngineCommand::Disk {
                            json,
                            consumers,
                            max_age,
                            kept,
                            relieve,
                            relieve_level,
                            trim,
                        }),
                },
        }) = parse(&["engine", "disk", "--json", "--consumers", "--kept"])
        else {
            panic!("engine disk did not parse")
        };
        assert!(json && consumers && kept);
        assert_eq!(max_age, 60);
        // Clearing is never implied: a read is what runs during a move between engines.
        assert!(!relieve && !trim);
        assert_eq!(relieve_level, None);
        let Ok(cli) = parse(&["engine", "disk", "--json", "--relieve", "--max-age", "360"]) else {
            panic!("engine disk --relieve did not parse")
        };
        assert!(matches!(
            cli.command,
            Command::Engine {
                command: Some(EngineCommand::Disk {
                    relieve: true,
                    max_age: 360,
                    ..
                })
            }
        ));
        assert!(!allowed_during_a_move(&cli.command));
        let Ok(read) = parse(&["engine", "disk"]) else {
            panic!("engine disk did not parse")
        };
        assert!(allowed_during_a_move(&read.command));
    }

    #[test]
    fn engine_disk_relieves_at_a_level_only_with_relieve_and_trims_only_when_asked() {
        // What the machine agent runs when the drive is under the host's reserve.
        let Ok(cli) = parse(&[
            "engine",
            "disk",
            "--json",
            "--relieve",
            "--relieve-level",
            "critical",
            "--trim",
        ]) else {
            panic!("engine disk --relieve-level did not parse")
        };
        assert!(matches!(
            cli.command,
            Command::Engine {
                command: Some(EngineCommand::Disk {
                    relieve: true,
                    relieve_level: Some(ReliefLevel::Critical),
                    trim: true,
                    ..
                })
            }
        ));
        assert_eq!(ReliefLevel::Full.level(), engine::DiskLevel::Full);
        // A level without relief would read as clearing nothing; refused, so the mistake is seen.
        assert!(parse(&["engine", "disk", "--relieve-level", "critical"]).is_err());
        assert!(parse(&["engine", "disk", "--relieve", "--relieve-level", "ok"]).is_err());
        // A trim is the disk's, not a read: not while a move between engines is under way.
        let Ok(trim) = parse(&["engine", "disk", "--trim"]) else {
            panic!("engine disk --trim did not parse")
        };
        assert!(!allowed_during_a_move(&trim.command));
    }

    #[test]
    fn a_move_is_aborted_without_naming_an_engine_and_the_setup_verbs_recover_first() {
        let Ok(abort) = parse(&["engine", "move", "--abort"]) else {
            panic!("engine move --abort did not parse")
        };
        assert!(matches!(
            abort.command,
            Command::Engine {
                command: Some(EngineCommand::Move {
                    abort: true,
                    to: None,
                    ..
                })
            }
        ));
        assert!(recovers_an_interrupted_move(&abort.command));
        assert!(parse(&["engine", "move", "--abort", "--to", "intentic"]).is_err());
        assert!(parse(&["engine", "move"]).is_err());
        let Ok(to) = parse(&["engine", "move", "--to", "intentic", "--yes"]) else {
            panic!("engine move --to did not parse")
        };
        assert!(recovers_an_interrupted_move(&to.command));
        let Ok(prepare) = parse(&["docker", "prepare", "--yes"]) else {
            panic!("docker prepare did not parse")
        };
        assert!(recovers_an_interrupted_move(&prepare.command));
        let Ok(dry) = parse(&["docker", "prepare", "--dry-run"]) else {
            panic!("docker prepare --dry-run did not parse")
        };
        assert!(!recovers_an_interrupted_move(&dry.command));
        let Ok(status) = parse(&["engine", "status"]) else {
            panic!("engine status did not parse")
        };
        assert!(!recovers_an_interrupted_move(&status.command));
        // What the desktop app's buttons run (recreate.ps1) and the machine agent's tools run when a person asks.
        for pressed in [
            &["sandbox", "update", "a"][..],
            &["sandbox", "rebuild", "a", "abc"],
            &["sandbox", "rollback", "a"],
            &["sandbox", "rollback", "a", "--to", "1.2.3"],
            &["sandbox", "reshape", "a", "--memory", "8g"],
            &["sandbox", "shape", "a", "--cpus", "4", "--when", "now"],
            &["sandbox", "start", "a"],
            &["sandbox", "stop", "a"],
            &["sandbox", "restart", "a"],
            &["sandbox", "remove", "a", "-y"],
            &["sandbox", "prepare", "a"],
            &["sandbox", "fix", "a"],
            &["sandbox", "connect", "-y", "--", "CODE"],
        ] {
            let Ok(cli) = parse(pressed) else {
                panic!("{pressed:?} did not parse")
            };
            assert!(recovers_an_interrupted_move(&cli.command), "{pressed:?}");
        }
        // The machine agent's own rounds (keeper, auto-backup, tidy, probation watch, sleep), never.
        for round in [
            &["sandbox", "fix", "--auto", "--json", "--source", "agent"][..],
            &["sandbox", "prepare", "a", "--auto"],
            &["sandbox", "backup", "a", "--auto", "--json"],
            &["sandbox", "tidy", "--json"],
            &["sandbox", "watch", "--json"],
            &[
                "sandbox", "sleep", "--idle", "30", "--json", "--source", "agent",
            ],
            &["sandbox", "wakes", "--json", "--source", "agent"],
        ] {
            let Ok(cli) = parse(round) else {
                panic!("{round:?} did not parse")
            };
            assert!(!recovers_an_interrupted_move(&cli.command), "{round:?}");
        }
    }

    #[test]
    fn remove_takes_many_slugs_and_its_destructive_flags_are_explicit() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Remove {
                    slugs,
                    all,
                    yes,
                    agent_auth,
                    now,
                    confirm,
                }),
        }) = parse(&["sandbox", "remove", "a", "b", "--agent-auth", "-y"])
        else {
            panic!("remove did not parse")
        };
        assert_eq!(slugs, vec!["a", "b"]);
        assert!(yes && agent_auth);
        // The week of recovery is what a removal gives by default; only --now takes it away.
        assert!(!now, "--now must never be implied");
        // --confirm is only for --now, and never implied.
        assert!(confirm.is_none(), "--confirm must never be implied");
        // Naming slugs must never widen into --all: that is the difference between removing two sandboxes
        // and removing every sandbox on the machine.
        assert!(!all);
        // -a is --all, and neither is implied by anything: every one of these deletes data.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Remove {
                    all,
                    agent_auth,
                    yes,
                    ..
                }),
        }) = parse(&["sandbox", "remove", "-a"])
        else {
            panic!("remove -a did not parse")
        };
        assert!(all);
        assert!(!agent_auth, "--agent-auth must never be implied by --all");
        assert!(!yes, "-y must never be implied");
        // A bare `remove` is the interactive picker, not an error.
        assert!(parse(&["sandbox", "remove"]).is_ok());
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Remove { now, .. }),
        }) = parse(&["sandbox", "remove", "a", "--now"])
        else {
            panic!("remove --now did not parse")
        };
        assert!(now);
        // --confirm answers the typed confirmation for --now non-interactively.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Remove { now, confirm, .. }),
        }) = parse(&["sandbox", "remove", "a", "--now", "--confirm", "a"])
        else {
            panic!("remove --now --confirm did not parse")
        };
        assert!(now);
        assert_eq!(confirm.as_deref(), Some("a"));
    }

    #[test]
    fn restore_and_purge_are_separate_verbs() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Restore { slug, yes }),
        }) = parse(&["sandbox", "restore", "abc", "-y"])
        else {
            panic!("restore did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc"));
        assert!(yes);
        // A bare `restore` is the picker over what is still recoverable.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Restore { slug, yes }),
        }) = parse(&["sandbox", "restore"])
        else {
            panic!("bare restore did not parse")
        };
        assert!(slug.is_none() && !yes);
        // Purge ends the window early, and like every other data deletion it is never implied.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Purge {
                    slugs,
                    all,
                    yes,
                    confirm,
                }),
        }) = parse(&["sandbox", "purge", "abc"])
        else {
            panic!("purge did not parse")
        };
        assert_eq!(slugs, vec!["abc"]);
        assert!(!all && !yes);
        assert!(confirm.is_none(), "--confirm must never be implied");
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Purge { all, .. }),
        }) = parse(&["sandbox", "purge", "-a"])
        else {
            panic!("purge -a did not parse")
        };
        assert!(all);
        // --confirm answers the typed confirmation non-interactively.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Purge { confirm, .. }),
        }) = parse(&["sandbox", "purge", "abc", "--confirm", "abc"])
        else {
            panic!("purge --confirm did not parse")
        };
        assert_eq!(confirm.as_deref(), Some("abc"));
    }

    /* `ic os` is spelled by the contract's argv builders (_shared/sandbox-contract/src/schemas/intentic-os.ts), the
    desktop app (src-tauri/src/os.rs) and the base; each spelling they use parses, and nothing that would reboot a machine
    is implied by a flag that only reads. */
    #[test]
    fn os_verbs_parse_as_their_callers_spell_them() {
        let os = |args: &[&str]| -> OsCommand {
            let mut full = vec!["os"];
            full.extend_from_slice(args);
            match parse(&full) {
                Ok(Cli {
                    command: Command::Os(command),
                }) => command,
                Ok(_) => panic!("{args:?} parsed as another group"),
                Err(err) => panic!("{args:?} did not parse: {err}"),
            }
        };
        assert!(matches!(
            os(&["status", "--json"]),
            OsCommand::Status { json: true }
        ));
        assert!(matches!(os(&["status"]), OsCommand::Status { json: false }));
        assert!(matches!(os(&["bar"]), OsCommand::Bar));
        assert!(matches!(
            os(&["lock", "status", "--json"]),
            OsCommand::Lock(LockCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["lock", "set-pin"]),
            OsCommand::Lock(LockCommand::SetPin)
        ));
        assert!(matches!(
            os(&["lock", "off"]),
            OsCommand::Lock(LockCommand::Off)
        ));
        assert!(matches!(
            os(&["lock", "skip"]),
            OsCommand::Lock(LockCommand::Skip)
        ));
        assert!(matches!(
            os(&["lock", "check"]),
            OsCommand::Lock(LockCommand::Check)
        ));
        // A PIN never rides on the command line, where `ps` shows it to everyone on the machine.
        assert!(parse(&["os", "lock", "set-pin", "1234"]).is_err());
        assert!(parse(&["os", "lock", "check", "1234"]).is_err());
        assert!(matches!(
            os(&["update", "--check", "--json"]),
            OsCommand::Update {
                check: true,
                json: true,
                apply: false,
                scheduled: false,
                no_resume: false
            }
        ));
        assert!(matches!(
            os(&["update"]),
            OsCommand::Update {
                check: false,
                apply: false,
                scheduled: false,
                ..
            }
        ));
        assert!(matches!(
            os(&["update", "--apply", "--no-resume"]),
            OsCommand::Update {
                apply: true,
                no_resume: true,
                ..
            }
        ));
        assert!(matches!(
            os(&["update", "--scheduled"]),
            OsCommand::Update {
                scheduled: true,
                apply: false,
                ..
            }
        ));
        assert!(matches!(
            os(&["rollback"]),
            OsCommand::Rollback { apply: false, .. }
        ));
        assert!(matches!(
            os(&["rollback", "--apply"]),
            OsCommand::Rollback { apply: true, .. }
        ));
        assert!(matches!(os(&["channel", "beta"]), OsCommand::Channel { name } if name == "beta"));
        assert!(matches!(
            os(&["reboot"]),
            OsCommand::Reboot {
                recovery: false,
                no_resume: false
            }
        ));
        assert!(matches!(
            os(&["shutdown"]),
            OsCommand::Shutdown { no_resume: false }
        ));
        assert!(matches!(
            os(&["shutdown", "--no-resume"]),
            OsCommand::Shutdown { no_resume: true }
        ));
        assert!(matches!(os(&["record"]), OsCommand::Record));
        assert!(matches!(os(&["health"]), OsCommand::Health { wait: 600 }));
        assert!(matches!(
            os(&["health", "--wait", "30"]),
            OsCommand::Health { wait: 30 }
        ));
        assert!(matches!(
            os(&["signed", "release.json", "release.slh.sig"]),
            OsCommand::Signed { .. }
        ));
        assert!(matches!(
            os(&["pair"]),
            OsCommand::Pair {
                port: 80,
                no_lan: false,
                no_console: false
            }
        ));
        assert!(matches!(
            os(&["pair", "--port", "8080", "--no-lan", "--no-console"]),
            OsCommand::Pair {
                port: 8080,
                no_lan: true,
                no_console: true
            }
        ));
        for refused in [
            &["os", "update", "--json"][..],
            &["os", "update", "--check", "--apply"],
            &["os", "update", "--check", "--scheduled"],
            &["os", "update", "--apply", "--scheduled"],
            &["os", "update", "--no-resume"],
            &["os", "rollback", "--no-resume"],
            &["os", "channel"],
            &["os", "health", "--wait", "soon"],
            &["os", "upgrade"],
        ] {
            assert!(parse(refused).is_err(), "{refused:?} must be refused");
        }
    }

    /* The settings verbs, as the desktop app's cards and the machine agent's tools spell them (the contract's
    icOs*Args in _shared/sandbox-contract/src/schemas/intentic-os.ts): a network name after `--` (it may begin with a
    hyphen), a password never on the command line, and nothing that changes without saying what. */
    #[test]
    fn os_settings_verbs_parse_as_their_callers_spell_them() {
        let os = |args: &[&str]| -> OsCommand {
            let mut full = vec!["os"];
            full.extend_from_slice(args);
            match parse(&full) {
                Ok(Cli {
                    command: Command::Os(command),
                }) => command,
                Ok(_) => panic!("{args:?} parsed as another group"),
                Err(err) => panic!("{args:?} did not parse: {err}"),
            }
        };
        assert!(matches!(
            os(&["network", "status", "--json"]),
            OsCommand::Network(OsNetworkCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["network", "wifi", "list", "--json"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::List { json: true }))
        ));
        assert!(matches!(
            os(&["network", "wifi", "connect", "--", "Home Fiber"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::Connect { ssid, password_stdin: false })) if ssid == "Home Fiber"
        ));
        assert!(matches!(
            os(&["network", "wifi", "connect", "--password-stdin", "--", "-guest"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::Connect { ssid, password_stdin: true })) if ssid == "-guest"
        ));
        assert!(matches!(
            os(&["network", "wifi", "forget", "--", "Office"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::Forget { ssid })) if ssid == "Office"
        ));
        assert!(matches!(
            os(&["network", "wifi", "off"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::Off))
        ));
        assert!(matches!(
            os(&["network", "wifi", "on"]),
            OsCommand::Network(OsNetworkCommand::Wifi(OsWifiCommand::On))
        ));
        assert!(matches!(
            os(&["sound", "status", "--json"]),
            OsCommand::Sound(OsSoundCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["sound", "set", "--volume", "40", "--unmute", "--json"]),
            OsCommand::Sound(OsSoundCommand::Set {
                volume: Some(40),
                mute: false,
                unmute: true,
                json: true
            })
        ));
        assert!(matches!(
            os(&["sound", "set", "--mute"]),
            OsCommand::Sound(OsSoundCommand::Set {
                volume: None,
                mute: true,
                ..
            })
        ));
        assert!(matches!(
            os(&["sound", "outputs", "--json"]),
            OsCommand::Sound(OsSoundCommand::Outputs { json: true })
        ));
        assert!(matches!(
            os(&["sound", "output", "58"]),
            OsCommand::Sound(OsSoundCommand::Output { id: 58 })
        ));
        assert!(matches!(
            os(&["power", "status", "--json"]),
            OsCommand::Power(OsPowerCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["display", "list", "--json"]),
            OsCommand::Display(OsDisplayCommand::List { json: true })
        ));
        assert!(matches!(
            os(&["display", "set", "DP-2", "--mode", "1920x1080@59.94", "--scale", "1.5"]),
            OsCommand::Display(OsDisplayCommand::Set { output, mode: Some(mode), scale: Some(scale) })
                if output == "DP-2" && mode == "1920x1080@59.94" && scale == 1.5
        ));
        assert!(matches!(
            os(&["keyboard", "status", "--json"]),
            OsCommand::Keyboard(OsKeyboardCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["keyboard", "layouts", "--json"]),
            OsCommand::Keyboard(OsKeyboardCommand::Layouts { json: true })
        ));
        assert!(matches!(
            os(&["keyboard", "set", "de", "--variant", "nodeadkeys"]),
            OsCommand::Keyboard(OsKeyboardCommand::Set { layout, variant: Some(variant) })
                if layout == "de" && variant == "nodeadkeys"
        ));
        assert!(matches!(
            os(&["sound", "inputs", "--json"]),
            OsCommand::Sound(OsSoundCommand::Inputs { json: true })
        ));
        assert!(matches!(
            os(&["sound", "input", "50"]),
            OsCommand::Sound(OsSoundCommand::Input { id: 50 })
        ));
        assert!(matches!(
            os(&["sound", "set-input", "--volume", "70", "--mute", "--json"]),
            OsCommand::Sound(OsSoundCommand::SetInput {
                volume: Some(70),
                mute: true,
                unmute: false,
                json: true
            })
        ));
        assert!(matches!(
            os(&["pointer", "status", "--json"]),
            OsCommand::Pointer(OsPointerCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["pointer", "high-visibility", "on", "--json"]),
            OsCommand::Pointer(OsPointerCommand::HighVisibility {
                state: Switch::On,
                json: true
            })
        ));
        assert!(matches!(
            os(&[
                "pointer",
                "set",
                "touchpad",
                "--tap",
                "on",
                "--natural-scroll",
                "off",
                "--speed=-35",
                "--json"
            ]),
            OsCommand::Pointer(OsPointerCommand::Set {
                device: PointerDevice::Touchpad,
                tap: Some(Switch::On),
                natural_scroll: Some(Switch::Off),
                speed: Some(-35),
                acceleration: None,
                json: true
            })
        ));
        assert!(matches!(
            os(&[
                "pointer",
                "set",
                "mouse",
                "--speed",
                "-35",
                "--acceleration",
                "off"
            ]),
            OsCommand::Pointer(OsPointerCommand::Set {
                device: PointerDevice::Mouse,
                tap: None,
                natural_scroll: None,
                speed: Some(-35),
                acceleration: Some(Switch::Off),
                json: false
            })
        ));
        assert!(matches!(
            os(&["clock", "status", "--json"]),
            OsCommand::Clock(OsClockCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["clock", "zones", "--json"]),
            OsCommand::Clock(OsClockCommand::Zones { json: true })
        ));
        assert!(matches!(
            os(&["clock", "set-timezone", "Europe/Warsaw"]),
            OsCommand::Clock(OsClockCommand::SetTimezone { zone }) if zone == "Europe/Warsaw"
        ));
        assert!(matches!(
            os(&["drives", "list", "--json"]),
            OsCommand::Drives(OsDrivesCommand::List { json: true })
        ));
        assert!(matches!(
            os(&["drives", "files", "/dev/sda1", "--json"]),
            OsCommand::Drives(OsDrivesCommand::Files { device, path: None, json: true }) if device == "/dev/sda1"
        ));
        assert!(matches!(
            os(&["drives", "files", "/dev/mmcblk0p1", "--path", "DCIM/100CANON"]),
            OsCommand::Drives(OsDrivesCommand::Files { device, path: Some(path), json: false })
                if device == "/dev/mmcblk0p1" && path == "DCIM/100CANON"
        ));
        assert!(matches!(
            os(&["drives", "import", "/dev/sda1", "--to", "work", "--path", "Photos/2026", "--json"]),
            OsCommand::Drives(OsDrivesCommand::Import { device, to, path: Some(path), from: None, json: true })
                if device == "/dev/sda1" && to == "work" && path == "Photos/2026"
        ));
        assert!(matches!(
            os(&["drives", "import", "/dev/mmcblk0p1", "--to", "work", "--from", "DCIM/100CANON", "--json"]),
            OsCommand::Drives(OsDrivesCommand::Import { device, to, path: None, from: Some(from), json: true })
                if device == "/dev/mmcblk0p1" && to == "work" && from == "DCIM/100CANON"
        ));
        assert!(matches!(
            os(&["drives", "eject", "/dev/sdb1"]),
            OsCommand::Drives(OsDrivesCommand::Eject { device }) if device == "/dev/sdb1"
        ));
        assert!(matches!(
            os(&["recovery", "show", "--json"]),
            OsCommand::Recovery(OsRecoveryCommand::Show { json: true })
        ));
        assert!(matches!(
            os(&["own-sandbox", "status", "--json"]),
            OsCommand::OwnSandbox(OsOwnSandboxCommand::Status { json: true })
        ));
        assert!(matches!(
            os(&["own-sandbox", "claim", "box", "--sandbox", "s1", "--account", "ann"]),
            OsCommand::OwnSandbox(OsOwnSandboxCommand::Claim { slug, sandbox, account })
                if slug == "box" && sandbox == "s1" && account == "ann"
        ));
        assert!(matches!(
            os(&["own-sandbox", "settle"]),
            OsCommand::OwnSandbox(OsOwnSandboxCommand::Settle)
        ));
        for refused in [
            // A password on the command line is not a flag ic has.
            &[
                "os",
                "network",
                "wifi",
                "connect",
                "Home",
                "--password",
                "hunter2",
            ][..],
            &["os", "own-sandbox", "claim", "box"],
            &["os", "network", "wifi", "connect"],
            &["os", "network", "wifi"],
            &["os", "sound", "set", "--volume", "101"],
            &["os", "sound", "set", "--mute", "--unmute"],
            &["os", "sound", "output"],
            &["os", "sound", "input"],
            &["os", "sound", "set-input", "--volume", "101"],
            &["os", "sound", "set-input", "--mute", "--unmute"],
            &["os", "pointer", "set"],
            &["os", "pointer", "set", "trackball"],
            &["os", "pointer", "set", "mouse", "--speed", "101"],
            &["os", "pointer", "set", "touchpad", "--tap", "yes"],
            &["os", "pointer", "high-visibility", "maybe"],
            &["os", "clock", "set-timezone"],
            &["os", "display", "set"],
            &["os", "keyboard", "set"],
            &["os", "drives", "import", "/dev/sda1"],
            &[
                "os",
                "drives",
                "import",
                "/dev/sda1",
                "--to",
                "work",
                "--from",
            ],
            &["os", "drives", "files"],
            &["os", "drives", "files", "/dev/sda1", "--path"],
            &["os", "drives", "eject"],
        ] {
            assert!(parse(refused).is_err(), "{refused:?} must be refused");
        }
    }

    /* `docker prepare` is on the shims' critical path — connect.ps1 stops dead if it will not parse. */
    #[test]
    fn docker_prepare_defaults_to_asking_and_to_acting() {
        let Ok(Cli {
            command: Command::Docker(DockerCommand::Prepare { yes, dry_run }),
        }) = parse(&["docker", "prepare"])
        else {
            panic!("the shims' own invocation did not parse")
        };
        assert!(!yes, "consent is never a default: this installs software");
        assert!(!dry_run, "a bare prepare is the one that fixes things");

        let Ok(Cli {
            command: Command::Docker(DockerCommand::Prepare { yes, dry_run }),
        }) = parse(&["docker", "prepare", "-y", "--dry-run"])
        else {
            panic!("flags did not parse")
        };
        assert!(yes && dry_run);
        // No positionals: a stray argument must be refused rather than silently ignored.
        assert!(parse(&["docker", "prepare", "extra"]).is_err());
    }

    /* `reshape` changes a container's PRIVILEGES, so its surface is held tighter than the swaps': the slug is never inferred. */
    #[test]
    fn reshape_names_its_sandbox_and_parses_each_ask() {
        assert!(parse(&["sandbox", "reshape"]).is_err());
        // A bare reshape PARSES: it applies the share saved for the next restart, and `recreate::reshape`
        // refuses it at run time when nothing is saved (that check needs the host, not the argv).
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Reshape {
                    memory: None,
                    cpus: None,
                    privileged: None,
                    gpus: None,
                    swap: None,
                    later: false,
                    forget: false,
                    ..
                }),
        }) = parse(&["sandbox", "reshape", "abc123"])
        else {
            panic!("a bare reshape did not parse as an empty ask")
        };
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Reshape {
                    slug,
                    memory,
                    cpus,
                    privileged,
                    gpus,
                    swap,
                    later: false,
                    forget: false,
                    skip_preflight: false,
                    no_resume: false,
                }),
        }) = parse(&[
            "sandbox",
            "reshape",
            "abc123",
            "--memory",
            "12g",
            "--cpus",
            "4",
            "--privileged",
            "on",
            "--gpus",
            "off",
            "--swap",
            "default",
        ])
        else {
            panic!("reshape did not parse")
        };
        assert_eq!(slug, "abc123");
        assert_eq!(swap.as_deref(), Some("default"));
        assert_eq!(memory.as_deref(), Some("12g"));
        assert_eq!(cpus.as_deref(), Some("4"));
        assert_eq!(privileged, Some(Switch::On));
        assert_eq!(gpus, Some(Switch::Off));
        // One ask is enough, and an untouched switch stays None rather than defaulting to either state.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Reshape {
                    privileged, gpus, ..
                }),
        }) = parse(&["sandbox", "reshape", "abc123", "--memory", "default"])
        else {
            panic!("a memory-only reshape did not parse")
        };
        assert!(privileged.is_none() && gpus.is_none());
        // A switch needs its word: a bare `--privileged` must not be read as "on".
        assert!(parse(&["sandbox", "reshape", "abc123", "--privileged"]).is_err());
        assert!(parse(&["sandbox", "reshape", "abc123", "--privileged", "yes"]).is_err());
    }

    /* `--later` saves an ask for the next restart, so it needs one; `--forget` drops what is saved, so it takes none. */
    #[test]
    fn reshape_later_needs_an_ask_and_forget_refuses_one() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Reshape {
                    memory,
                    later: true,
                    forget: false,
                    ..
                }),
        }) = parse(&["sandbox", "reshape", "abc123", "--memory", "20g", "--later"])
        else {
            panic!("a saved reshape did not parse")
        };
        assert_eq!(memory.as_deref(), Some("20g"));
        assert!(parse(&["sandbox", "reshape", "abc123", "--later"]).is_err());
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Reshape {
                    forget: true,
                    later: false,
                    ..
                }),
        }) = parse(&["sandbox", "reshape", "abc123", "--forget"])
        else {
            panic!("--forget did not parse")
        };
        assert!(parse(&["sandbox", "reshape", "abc123", "--forget", "--cpus", "4"]).is_err());
        assert!(parse(&["sandbox", "reshape", "abc123", "--forget", "--later"]).is_err());
    }

    /* `shape` is the one verb that sets a shape: it always says when, or that it forgets. */
    #[test]
    fn shape_says_when_or_forgets_and_never_both() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Shape {
                    slug,
                    set,
                    memory,
                    cpus,
                    privileged,
                    gpus,
                    swap,
                    when,
                    forget: false,
                    skip_preflight: false,
                    no_resume: false,
                }),
        }) = parse(&[
            "sandbox",
            "shape",
            "abc123",
            "--memory",
            "20g",
            "--cpus",
            "default",
            "--privileged",
            "off",
            "--gpus",
            "on",
            "--swap",
            "4g",
            "--when",
            "next-restart",
        ])
        else {
            panic!("a whole shape for the next restart did not parse")
        };
        assert_eq!(swap.as_deref(), Some("4g"));
        assert_eq!(slug, "abc123");
        assert!(set.is_empty());
        assert_eq!(
            (memory.as_deref(), cpus.as_deref()),
            (Some("20g"), Some("default"))
        );
        assert_eq!((privileged, gpus), (Some(Switch::Off), Some(Switch::On)));
        assert_eq!(when, Some(When::NextRestart));
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Shape { when, .. }),
        }) = parse(&["sandbox", "shape", "abc123", "--cpus", "4", "--when", "now"])
        else {
            panic!("--when now did not parse")
        };
        assert_eq!(when, Some(When::Now));
        // Saying nothing about when is refused: a shape that silently restarted, or silently didn't, is the bug.
        assert!(parse(&["sandbox", "shape", "abc123", "--cpus", "4"]).is_err());
        // A when with nothing to set is refused; `restart` is the verb that applies what is saved.
        assert!(parse(&["sandbox", "shape", "abc123", "--when", "now"]).is_err());
        assert!(parse(&["sandbox", "shape", "abc123", "--when", "later"]).is_err());
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Shape {
                    forget: true,
                    when: None,
                    ..
                }),
        }) = parse(&["sandbox", "shape", "abc123", "--forget"])
        else {
            panic!("--forget did not parse")
        };
        assert!(parse(&["sandbox", "shape", "abc123", "--forget", "--cpus", "4"]).is_err());
        assert!(parse(&["sandbox", "shape", "abc123", "--forget", "--when", "now"]).is_err());
        assert!(parse(&["sandbox", "shape", "abc123", "--forget", "--skip-preflight"]).is_err());
        // Always named, like reshape: this changes a container's privileges.
        assert!(parse(&["sandbox", "shape", "--forget"]).is_err());
    }

    /* What every program sends: the contract's own shape as `--set` pairs and its own `when` (the argv the sandbox
    contract's `icShapeArgs` builds, asserted in its ic-shape-args.test.ts). */
    #[test]
    fn shape_takes_the_contracts_own_object_and_word_for_when() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Shape { set, when, .. }),
        }) = parse(&[
            "sandbox",
            "shape",
            "work",
            "--set",
            "memoryGib=20",
            "--set",
            "cpus=null",
            "--set",
            "privileged=false",
            "--set",
            "gpu=true",
            "--when",
            "nextRestart",
        ])
        else {
            panic!("the contract's argv did not parse")
        };
        assert_eq!(when, Some(When::NextRestart));
        assert_eq!(
            shape::Ask::from_fields(&set).unwrap(),
            shape::Ask {
                memory: Some("20g".into()),
                cpus: Some(String::new()),
                privileged: Some(false),
                gpus: Some(true),
                swap: None,
            }
        );
        // One spelling per call: the pairs and the older flags never mix.
        assert!(parse(&[
            "sandbox", "shape", "work", "--set", "cpus=4", "--swap", "4g", "--when", "now"
        ])
        .is_err());
        assert!(parse(&[
            "sandbox", "shape", "work", "--set", "cpus=4", "--memory", "12g", "--when", "now"
        ])
        .is_err());
        assert!(parse(&["sandbox", "shape", "work", "--set", "cpus=4", "--forget"]).is_err());
    }

    #[test]
    fn logs_takes_an_optional_slug_and_a_tail() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Logs { slug, tail }),
        }) = parse(&["sandbox", "logs", "work", "--tail", "50"])
        else {
            panic!("logs did not parse")
        };
        assert_eq!((slug.as_deref(), tail), (Some("work"), 50));
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Logs { slug: None, tail }),
        }) = parse(&["sandbox", "logs"])
        else {
            panic!("a bare logs did not parse")
        };
        assert_eq!(tail, 200);
    }

    /* What the machine agent's inspect_sandbox sends: the command's own words after the slug and the command, flags and
    all, each kept as one argument; `--help` among them is the command's, not ic's. */
    #[test]
    fn inspect_takes_the_commands_own_words_after_the_slug_and_the_command() {
        let inspected = |args: &[&str]| match parse(args) {
            Ok(Cli {
                command:
                    Command::Sandbox(SandboxCommand::Inspect {
                        slug,
                        command,
                        args,
                    }),
            }) => Some((slug, command, args)),
            _ => None,
        };
        let words = |list: &[&str]| list.iter().map(|word| word.to_string()).collect::<Vec<_>>();
        assert_eq!(
            inspected(&[
                "sandbox",
                "inspect",
                "work",
                "agents",
                "show",
                "glad-falcon-puep",
                "--transcript",
                "--last",
                "40",
                "--grep",
                "two words"
            ]),
            Some((
                "work".to_string(),
                "agents".to_string(),
                words(&[
                    "show",
                    "glad-falcon-puep",
                    "--transcript",
                    "--last",
                    "40",
                    "--grep",
                    "two words"
                ])
            ))
        );
        assert_eq!(
            inspected(&[
                "sandbox",
                "inspect",
                "work",
                "diagnostics",
                "errors",
                "--since",
                "60",
                "--json"
            ]),
            Some((
                "work".to_string(),
                "diagnostics".to_string(),
                words(&["errors", "--since", "60", "--json"])
            ))
        );
        assert_eq!(
            inspected(&["sandbox", "inspect", "work", "agents", "show", "--help"]),
            Some((
                "work".to_string(),
                "agents".to_string(),
                words(&["show", "--help"])
            ))
        );
        assert_eq!(
            inspected(&["sandbox", "inspect", "work", "agents", "--", "--help"]),
            Some(("work".to_string(), "agents".to_string(), words(&["--help"])))
        );
        // A `--` the command's own words carry, after the one that ends ic's flags, is the command's.
        assert_eq!(
            inspected(&["sandbox", "inspect", "work", "agents", "--", "find", "--", "-x"]),
            Some((
                "work".to_string(),
                "agents".to_string(),
                words(&["find", "--", "-x"])
            ))
        );
        // Bare, it parses, and the allowlist refuses it (sandbox/inspect.rs): the refusal names what is allowed.
        assert_eq!(
            inspected(&["sandbox", "inspect", "work", "agents"]),
            Some(("work".to_string(), "agents".to_string(), Vec::new()))
        );
        // Always named: the slug and the command are both required.
        assert!(parse(&["sandbox", "inspect"]).is_err());
        assert!(parse(&["sandbox", "inspect", "work"]).is_err());
    }

    #[test]
    fn power_verbs_take_an_optional_slug_and_list_takes_json() {
        for verb in ["start", "stop", "restart"] {
            assert!(parse(&["sandbox", verb]).is_ok(), "{verb}");
            assert!(parse(&["sandbox", verb, "abc123"]).is_ok(), "{verb}");
            assert!(parse(&["sandbox", verb, "a", "b"]).is_err(), "{verb}");
        }
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Stop { slug, .. }),
        }) = parse(&["sandbox", "stop", "abc123"])
        else {
            panic!("stop did not parse")
        };
        assert_eq!(slug.as_deref(), Some("abc123"));
        assert!(matches!(
            parse(&["sandbox", "list", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::List { json: true })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "list"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::List { json: false })
            })
        ));
    }

    #[test]
    fn sleep_takes_an_optional_slug_and_idle_minutes_and_wakes_takes_json() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Sleep {
                    slug,
                    idle,
                    json,
                    source,
                    reason,
                    unattended,
                }),
        }) = parse(&["sandbox", "sleep", "abc123"])
        else {
            panic!("sleep did not parse")
        };
        assert_eq!((slug.as_deref(), idle, json), (Some("abc123"), None, false));
        assert_eq!(source, FixSource::Command);
        assert_eq!(reason, None);
        assert!(!unattended);
        // The machine agent's keeper's own command line.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Sleep {
                    slug,
                    idle,
                    json,
                    source,
                    ..
                }),
        }) = parse(&[
            "sandbox", "sleep", "--idle", "30", "--json", "--source", "agent",
        ])
        else {
            panic!("sleep --idle did not parse")
        };
        assert_eq!((slug, idle, json), (None, Some(30), true));
        assert_eq!(source, FixSource::Agent);
        // The keeper's sleep for memory: one sandbox, an hour quiet, with why for its record.
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Sleep {
                    slug, idle, reason, ..
                }),
        }) = parse(&[
            "sandbox",
            "sleep",
            "abc123",
            "--idle",
            "60",
            "--json",
            "--source",
            "agent",
            "--reason",
            "this computer was short of memory",
        ])
        else {
            panic!("sleep --reason did not parse")
        };
        assert_eq!(
            (slug.as_deref(), idle, reason.as_deref()),
            (
                Some("abc123"),
                Some(60),
                Some("this computer was short of memory")
            )
        );
        assert!(parse(&["sandbox", "sleep", "--reason"]).is_err());
        // The keeper's sleep for memory counts an editor left alone as nobody, and only with --idle.
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Sleep { unattended, .. }),
        }) = parse(&[
            "sandbox",
            "sleep",
            "abc123",
            "--idle",
            "60",
            "--json",
            "--source",
            "agent",
            "--unattended",
        ])
        else {
            panic!("sleep --unattended did not parse")
        };
        assert!(unattended);
        assert!(
            parse(&["sandbox", "sleep", "abc123", "--unattended"]).is_err(),
            "a sleep asked for now has no quiet to read"
        );
        assert!(
            parse(&["sandbox", "sleep", "--idle", "0"]).is_err(),
            "at least a minute"
        );
        assert!(parse(&["sandbox", "sleep", "--idle"]).is_err());
        assert!(parse(&["sandbox", "sleep", "--idle", "soon"]).is_err());
        assert!(parse(&["sandbox", "sleep", "a", "b"]).is_err());
        assert!(matches!(
            parse(&["sandbox", "wakes", "--json", "--source", "agent"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Wakes {
                    json: true,
                    source: FixSource::Agent,
                    wait: 0,
                })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "wakes"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Wakes {
                    json: false,
                    source: FixSource::Command,
                    wait: 0,
                })
            })
        ));
        assert!(
            parse(&["sandbox", "wakes", "abc123"]).is_err(),
            "wakes takes no slug"
        );
        // The machine agent's held ask.
        assert!(matches!(
            parse(&["sandbox", "wakes", "--json", "--source", "agent", "--wait", "25"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Wakes {
                    json: true,
                    source: FixSource::Agent,
                    wait: 25,
                })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "wakes", "--wait", "0"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Wakes { wait: 0, .. })
            })
        ));
        for wait in ["26", "-1", "soon", "1.5"] {
            assert!(
                parse(&["sandbox", "wakes", "--wait", wait]).is_err(),
                "--wait {wait}"
            );
        }
        assert!(parse(&["sandbox", "wakes", "--wait"]).is_err());
    }

    #[test]
    fn default_is_the_persons_word_for_the_contracts_empty_value() {
        // Forwarded, never interpreted: only the one word this verb documents is translated; a cap's own
        // spelling (right or wrong) reaches the contract as typed, where it is validated by name.
        assert_eq!(seed_value(Some("default".into())), Some(String::new()));
        assert_eq!(seed_value(Some(" default ".into())), Some(String::new()));
        assert_eq!(seed_value(Some("12g".into())), Some("12g".to_string()));
        assert_eq!(seed_value(Some("12G".into())), Some("12G".to_string()));
        assert_eq!(seed_value(None), None);
    }

    #[test]
    fn rollback_takes_an_optional_target_and_the_watch_and_backup_verbs_parse() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Rollback { slug, to, .. }),
        }) = parse(&["sandbox", "rollback", "abc", "--to", "1.315.0"])
        else {
            panic!("rollback --to did not parse")
        };
        assert_eq!(
            (slug.as_deref(), to.as_deref()),
            (Some("abc"), Some("1.315.0"))
        );
        assert!(parse(&["sandbox", "rollback", "abc", "--to"]).is_err());
        // The machine agent's own command lines.
        assert!(matches!(
            parse(&["sandbox", "watch", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Watch {
                    slug: None,
                    json: true
                })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "swaps", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Swaps { json: true })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "backup", "abc", "--auto", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Backup {
                    auto: true,
                    json: true,
                    ..
                })
            })
        ));
        assert!(
            parse(&["sandbox", "update", "abc", "--to", "1.0.0"]).is_err(),
            "--to is a rollback's alone"
        );
    }

    #[test]
    fn a_drive_backup_its_kit_and_a_restore_that_creates_parse() {
        assert!(matches!(
            parse(&["sandbox", "backup", "--all", "--to", "/mnt/usb", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Backup {
                    slug: None,
                    all: true,
                    to: Some(_),
                    ..
                })
            })
        ));
        assert!(
            parse(&["sandbox", "backup", "abc", "--to", "/mnt/usb", "--repo", "/x"]).is_err(),
            "--to is not --repo"
        );
        assert!(
            parse(&["sandbox", "backup", "abc", "--all", "--to", "/mnt/usb"]).is_err(),
            "a slug or --all"
        );
        assert!(
            parse(&["sandbox", "backup", "--all"]).is_err(),
            "--all is a drive backup's"
        );
        assert!(
            parse(&["sandbox", "backup", "abc", "--to", "/mnt/usb", "--auto"]).is_err(),
            "a drive backup is a person's"
        );
        assert!(matches!(
            parse(&["sandbox", "backup-delete", "gone-one", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::BackupDelete { json: true, .. })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "backups-in", "/mnt/usb", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::BackupsIn { json: true, .. })
            })
        ));
        assert!(matches!(
            parse(&["sandbox", "backup-kit", "--out", "-", "--passphrase-stdin"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::BackupKit { .. })
            })
        ));
        assert!(
            parse(&["sandbox", "backup-kit", "--out", "-"]).is_err(),
            "the passphrase comes on stdin, said"
        );
        assert!(matches!(
            parse(&[
                "sandbox",
                "backup-kit-open",
                "-",
                "--passphrase-stdin",
                "--json"
            ]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::BackupKitOpen { json: true, .. })
            })
        ));
        assert!(matches!(
            parse(&[
                "sandbox",
                "backup-restore",
                "abc",
                "--snapshot",
                "latest",
                "--repo",
                "/mnt/usb/intentic-backups/abc/repo",
                "--create",
                "-y",
                "--json"
            ]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::BackupRestore {
                    create: true,
                    json: true,
                    ..
                })
            })
        ));
        assert!(
            parse(&[
                "sandbox",
                "backup-restore",
                "abc",
                "--snapshot",
                "latest",
                "--create",
                "--into",
                "x"
            ])
            .is_err(),
            "one place to restore to"
        );
    }

    #[test]
    fn a_restore_says_where_the_files_go_and_reset_owner_names_its_sandbox() {
        assert!(parse(&[
            "sandbox",
            "backup-restore",
            "abc",
            "--snapshot",
            "latest",
            "--to",
            "/tmp/x"
        ])
        .is_ok());
        assert!(parse(&[
            "sandbox",
            "backup-restore",
            "abc",
            "--snapshot",
            "latest",
            "--into",
            "def"
        ])
        .is_ok());
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::BackupRestore { repo, key_file, .. }),
        }) = parse(&[
            "sandbox",
            "backup-restore",
            "abc",
            "--snapshot",
            "latest",
            "--into",
            "def",
            "--repo",
            "s3:host/bucket/abc",
            "--key-file",
            "/keys/backup-abc.key",
        ])
        else {
            panic!("a restore from another repository did not parse")
        };
        assert_eq!(repo.as_deref(), Some("s3:host/bucket/abc"));
        assert_eq!(
            key_file,
            Some(std::path::PathBuf::from("/keys/backup-abc.key"))
        );
        assert!(matches!(
            parse(&["sandbox", "backup", "abc", "--repo", "/mnt/nas/x"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Backup { repo: Some(_), .. })
            })
        ));
        assert!(parse(&["sandbox", "backup-restore", "abc", "--snapshot", "latest"]).is_err());
        assert!(
            parse(&["sandbox", "backup-restore", "abc", "--to", "/tmp/x"]).is_err(),
            "which backup is never guessed"
        );
        assert!(parse(&["sandbox", "reset-owner"]).is_err());
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::ResetOwner { slug, yes }),
        }) = parse(&["sandbox", "reset-owner", "abc"])
        else {
            panic!("reset-owner did not parse")
        };
        assert_eq!(slug, "abc");
        assert!(!yes, "consent is never a default");
        assert!(matches!(
            parse(&["sandbox", "tidy", "--dry-run"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Tidy {
                    dry_run: true,
                    json: false,
                    auto: false,
                })
            })
        ));
    }

    /// A session is a credential: it is always for a named sandbox and always the one JSON line a program reads.
    #[test]
    fn a_session_names_its_sandbox_and_both_offline_reads_answer_json() {
        assert!(parse(&["sandbox", "session", "--json"]).is_err());
        assert!(parse(&["sandbox", "session", "abc"]).is_err());
        assert!(matches!(
            parse(&["sandbox", "session", "abc", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Session { ref slug, json: true }),
            }) if slug == "abc"
        ));
        assert!(parse(&["sandbox", "attention"]).is_err());
        assert!(matches!(
            parse(&["sandbox", "attention", "--json"]),
            Ok(Cli {
                command: Command::Sandbox(SandboxCommand::Attention { json: true }),
            })
        ));
    }

    /// `open` names a sandbox when the device runs several, and `--print` is the way to take the URL without a browser.
    #[test]
    fn open_takes_an_optional_sandbox_and_a_print_flag() {
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Open { slug, print }),
        }) = parse(&["sandbox", "open"])
        else {
            panic!("open did not parse without a slug")
        };
        assert_eq!(slug, None);
        assert!(!print);
        let Ok(Cli {
            command: Command::Sandbox(SandboxCommand::Open { slug, print }),
        }) = parse(&["sandbox", "open", "Work", "--print"])
        else {
            panic!("open did not parse with a slug and --print")
        };
        assert_eq!(slug.as_deref(), Some("Work"));
        assert!(print);
        let Ok(mut cli) = parse(&["sandbox", "open", "Work"]) else {
            panic!("open did not parse with a slug")
        };
        assert_eq!(
            named_sandboxes(&mut cli.command)
                .into_iter()
                .map(|given| given.clone())
                .collect::<Vec<_>>(),
            vec!["Work".to_string()]
        );
    }

    /// `code` names a sandbox when the device runs several; `--for` only means something with `--lan`, and is minutes.
    #[test]
    fn code_takes_an_optional_sandbox_a_door_and_how_long_the_door_stays() {
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Code {
                    slug,
                    lan,
                    minutes,
                    json,
                }),
        }) = parse(&["sandbox", "code"])
        else {
            panic!("code did not parse without a slug")
        };
        assert_eq!((slug, lan, minutes, json), (None, false, 60, false));
        let Ok(Cli {
            command:
                Command::Sandbox(SandboxCommand::Code {
                    slug,
                    lan,
                    minutes,
                    json,
                }),
        }) = parse(&["sandbox", "code", "Work", "--lan", "--for", "5", "--json"])
        else {
            panic!("code did not parse with every flag")
        };
        assert_eq!(
            (slug.as_deref(), lan, minutes, json),
            (Some("Work"), true, 5, true)
        );
        assert!(parse(&["sandbox", "code", "--for", "5"]).is_err());
        assert!(parse(&["sandbox", "code", "--lan", "--for", "0"]).is_err());
        assert!(parse(&["sandbox", "code", "--lan", "--for", "soon"]).is_err());
        let Ok(mut cli) = parse(&["sandbox", "code", "Work"]) else {
            panic!("code did not parse with a slug")
        };
        assert_eq!(
            named_sandboxes(&mut cli.command)
                .into_iter()
                .map(|given| given.clone())
                .collect::<Vec<_>>(),
            vec!["Work".to_string()]
        );
    }

    /// A restore's source names a backup (possibly another machine's), so only the sandbox it is written into is
    /// looked up by name; the drive import's target is a sandbox here like any other.
    #[test]
    fn only_the_restore_target_is_looked_up_by_name() {
        let Ok(mut cli) = parse(&[
            "sandbox",
            "backup-restore",
            "Translations",
            "--snapshot",
            "latest",
            "--into",
            "Other",
        ]) else {
            panic!("a restore did not parse")
        };
        let named: Vec<String> = named_sandboxes(&mut cli.command)
            .into_iter()
            .map(|given| given.clone())
            .collect();
        assert_eq!(named, vec!["Other".to_string()]);
        let Ok(mut cli) = parse(&[
            "sandbox",
            "backup-restore",
            "abc",
            "--snapshot",
            "latest",
            "--to",
            "/tmp/x",
        ]) else {
            panic!("a restore to a folder did not parse")
        };
        assert!(named_sandboxes(&mut cli.command).is_empty());
        let Ok(mut cli) = parse(&["os", "drives", "import", "/dev/sdb1", "--to", "Photos"]) else {
            panic!("a drive import did not parse")
        };
        assert_eq!(
            named_sandboxes(&mut cli.command)
                .into_iter()
                .map(|given| given.clone())
                .collect::<Vec<_>>(),
            vec!["Photos".to_string()]
        );
    }

    #[test]
    fn a_verb_typo_is_refused_rather_than_guessed() {
        // The shims build these command lines; a silently-accepted near-miss would run the wrong flow.
        assert!(parse(&["sandbox", "updat", "abc"]).is_err());
        assert!(parse(&["sandbox"]).is_err());
        assert!(parse(&[]).is_err());
    }
}
