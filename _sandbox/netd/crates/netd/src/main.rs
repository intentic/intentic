//! intentic-netd: the sandbox's network daemon and the Node daemon's supervisor. Owns every port and the ingress
//! tunnel, relays what Node answers over a Unix socket, and keeps all of it open across a Node restart.

mod cgroup;
mod connect;
mod evidence;
mod fallback;
mod feed;
mod guard;
mod link;
mod listen;
mod memguard;
mod parent;
mod proxy;
mod quic;
mod records;
mod remember;
mod resident;
mod route;
mod standing;
mod supervise;
mod synccap;
mod term;
mod tls;
mod tunnel;
mod uplinks;
mod vitals;

use std::ffi::OsString;
use std::fs::{File, TryLockError};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use netd_wire::{INSTANCE_ENV, NETD_SOCKET_ENV, NODE_SOCKET_ENV, NetdAnswer, NetdQuestion};
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::{Mutex, mpsc, watch};
use tracing_subscriber::EnvFilter;

use crate::feed::Feed;
use crate::link::{Link, Pushed};
use crate::listen::Listeners;
use crate::memguard::Container;
use crate::parent::ParentUplink;
use crate::proxy::Netd;
use crate::records::Records;
use crate::standing::Standing;
use crate::supervise::{NodeCommand, Restarts};
use crate::term::{Hubs, Terminals, Tmux};
use crate::tls::CertificateSlot;
use crate::tunnel::Tunnel;
use crate::uplinks::{Kind, Uplinks};
use crate::vitals::Vitals;

const USAGE: &str = "usage: intentic-netd [--run-dir DIR] -- NODE_COMMAND [ARGS...]";

// netd's run directory unless `--run-dir` names another: its sockets, the config it remembers, its vitals file.
const RUN_DIR: &str = "/run/intentic";

// The vitals file's name in the run directory, which is browser-wire's VITALS_FILE under the default one.
const VITALS_FILE_NAME: &str = "vitals.json";

fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("NETD_LOG").unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_writer(std::io::stderr)
        .with_target(false)
        .init();
    let arguments: Vec<OsString> = std::env::args_os().skip(1).collect();
    let Some(split) = arguments.iter().position(|argument| argument == "--") else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let (options, node) = (&arguments[..split], &arguments[split + 1..]);
    let run_dir = match options {
        [] => PathBuf::from(RUN_DIR),
        [flag, dir] if flag == "--run-dir" => PathBuf::from(dir),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    let Some((program, args)) = node.split_first() else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("netd")
        .build()
        .expect("a tokio runtime starts");
    let code = runtime.block_on(run(run_dir, program.clone(), args.to_vec()));
    ExitCode::from(u8::try_from(code).unwrap_or(1))
}

// ONE NETD PER RUN DIRECTORY. netd removes the socket files it finds and binds its own, so a second one on the same
// directory took the first one's place, and once it ended nothing listened there: on 2026-12-22 a daemon started from
// source inside the sandbox did that, and every request to the real one answered 502 for 14 minutes. A lock on a file in
// the directory holds across PID and mount namespaces, which that daemon had of its own. Nothing netd starts inherits it.
fn claim(run_dir: &Path) -> Result<File, TryLockError> {
    let file = File::options()
        .create(true)
        .append(true)
        .open(run_dir.join("netd.lock"))
        .map_err(TryLockError::Error)?;
    file.try_lock()?;
    Ok(file)
}

async fn run(run_dir: PathBuf, program: OsString, args: Vec<OsString>) -> i32 {
    // Owner-only: the sockets inside carry the loopback certificate and every request unauthenticated.
    if let Err(error) = std::fs::create_dir_all(&run_dir)
        .and_then(|()| std::fs::set_permissions(&run_dir, std::fs::Permissions::from_mode(0o700)))
    {
        tracing::error!(%error, dir = %run_dir.display(), "could not prepare the run directory");
        return 1;
    }
    // Held for as long as this process runs, and let go by the kernel however it ends.
    let _claim = match claim(&run_dir) {
        Ok(claim) => Some(claim),
        Err(TryLockError::WouldBlock) => {
            tracing::error!(dir = %run_dir.display(), "another intentic-netd serves from this run directory: give this one its own with --run-dir");
            return 1;
        }
        // A file system that keeps no locks is no reason to leave the sandbox without a way in.
        Err(TryLockError::Error(error)) => {
            tracing::warn!(%error, dir = %run_dir.display(), "could not lock the run directory");
            None
        }
    };
    // An earlier netd's vitals say nothing of this one's daemon, and a host reading them as this one's could take a crash
    // loop that ended with the last start for the current one: gone before anything else, rewritten once Vitals runs.
    let _ = std::fs::remove_file(run_dir.join(VITALS_FILE_NAME));
    let control = run_dir.join("netd.sock");
    let http = run_dir.join("node.sock");

    // This netd, as its tunnels present it and as its daemon announces it: an instance minted once per process, which
    // lives as long as the container, and the machine the container's environment names.
    let instance = instance_id();
    let identity = ::tunnel::Identity::new(
        instance.clone(),
        &std::env::var("HOST_LABEL").unwrap_or_default(),
        &std::env::var("HOST_PLATFORM").unwrap_or_default(),
        &std::env::var("HOST_ENV").unwrap_or_default(),
    );
    tracing::info!(instance = %identity.instance, host = %identity.host, "this netd's instance");

    let (pushed_sender, mut pushed) = mpsc::unbounded_channel();
    let link: &'static Link = Box::leak(Box::new(Link::new(pushed_sender)));
    let serving = control.clone();
    tokio::spawn(async move { link.serve(&serving).await });

    // THE CONTAINER'S OWN NETD, AND WHAT ONLY IT DOES ABOUT MEMORY. The entrypoint starts netd with the default run
    // directory, from the `daemon` cgroup leaf it made; a test's netd names a run directory of its own, from wherever its
    // shell runs. Only the container's writes its records to the history volume, where the daemon reads them back,
    // holds the daemon's restarts while the sandbox stalls on memory, and, from the daemon leaf, runs the memory guard,
    // which may kill: another netd (a test's, a developer's) writes beside its run directory and kills nothing.
    let own = run_dir == Path::new(RUN_DIR);
    if own {
        match resident::hold_binary() {
            Ok(held) => tracing::info!(
                locked_bytes = held.locked,
                paged_bytes = held.paged,
                "netd's own pages stay in memory once used"
            ),
            Err(error) => {
                tracing::warn!(%error, "netd's own pages may be dropped while memory is short")
            }
        }
    }
    let leaves = cgroup::leaves();
    let records = Arc::new(Records::in_dir(if own {
        records::history_logs()
    } else {
        run_dir.join("logs")
    }));
    let container = Container::new(
        leaves.as_ref().map_or_else(
            || PathBuf::from(cgroup::CGROUP_ROOT),
            |leaves| leaves.container().to_owned(),
        ),
        own,
        records.clone(),
    );

    // Only the container's own: a test's or a developer's netd keeps no build on the history volume.
    let fallback = own
        .then(|| fallback::Fallback::discover(&run_dir, &http, link.state(), records.clone()))
        .flatten();
    let restarts = Arc::new(Restarts::default());
    let standing = Arc::new(Standing::default());
    let vitals = Arc::new(Vitals::new(link, restarts.clone(), standing.clone()));
    let stuck = vitals.stuck();
    let pinging = vitals.clone();
    tokio::spawn(async move { pinging.keep_pinging().await });
    let greeting = vitals.clone();
    let recording = vitals.clone();
    let vitals_file = run_dir.join(VITALS_FILE_NAME);
    tokio::spawn(async move { recording.keep_written(&vitals_file).await });

    let (config_sender, config) = watch::channel(None);
    // A password the person types at a hidden prompt in an editor terminal goes to Node, which may hand it to Passwords.
    let teller: crate::term::Teller = Arc::new(move |message| {
        let _ = link.tell(&message);
    });
    let hubs = Hubs::telling(Tmux::default(), Some(teller));
    // Which queries tmux answers itself is asked of it now, so the first terminal opened does not wait on it.
    tokio::spawn({
        let hubs = hubs.clone();
        async move {
            hubs.answers().await;
        }
    });
    let terminals = Terminals::new(hubs);
    // The windows' media daemons listen where browser-wire says; a test's netd looks beside its own run directory.
    let cast_dir = if own {
        PathBuf::from(browser_wire::BROWSER_MEDIA_SOCKET_DIR)
    } else {
        run_dir.join("cast")
    };
    // Each connected computer's remoted, served to the daemon where browser-wire says; a test's netd beside its run
    // directory. What netd says about them goes to whichever Node holds the link.
    let devices_dir = if own {
        PathBuf::from(browser_wire::DEVICE_SOCKET_DIR)
    } else {
        run_dir.join("devices")
    };
    let telling: uplinks::Tell = Arc::new(move |message| {
        let _ = link.tell(message);
    });
    let devices = Arc::new(Uplinks::new(Kind::device(devices_dir), telling.clone()));
    // This sandbox's runners, when it is a parent: a registry of their own, so no device's token opens one.
    let runners = Arc::new(Uplinks::new(Kind::runner(), telling.clone()));
    let netd = Arc::new(Netd::new(
        link,
        http.clone(),
        config,
        terminals.clone(),
        vitals,
        cast_dir,
        devices.clone(),
        runners.clone(),
    ));
    // This sandbox's uplink to its parent, when it is a runner: nothing is dialled until Node names the parent.
    let mut parent_uplink = ParentUplink::new(netd.clone(), telling);
    let revoking = netd.clone();
    let certificates = Arc::new(CertificateSlot::default());
    let mut listeners = Listeners::new(netd.clone(), certificates.clone());
    let tunnel = Arc::new(Mutex::new(Tunnel::new(netd, link, identity, standing)));

    let (node_pid, node_pids) = watch::channel(None);
    if std::process::id() == 1 {
        tokio::spawn(supervise::reap_orphans(node_pids.clone()));
    }
    let started = node_pids.clone();
    tokio::spawn(async move { greeting.deadline_first_hellos(started).await });
    tokio::spawn(cgroup::govern(leaves.clone(), node_pids.clone()));
    // Mutagen's agent, which a device's folder sync starts here, in a leaf of its own with its disk and CPU bounded
    // (synccap.rs): only from the container's own daemon leaf, where the leaves it sits beside are the entrypoint's.
    if own && let Some(leaves) = &leaves {
        tokio::spawn(synccap::govern(leaves.clone()));
    }
    match leaves {
        Some(leaves) if own => memguard::start(leaves, records, node_pids),
        _ => tracing::info!(
            "the memory guard is off: this netd is not the container's own, in its daemon cgroup leaf"
        ),
    }

    // Unavailable (no inotify) is a feed that knows nothing: every sync answers null and Node reads git itself.
    let feed = match Feed::start(run_dir.join("feed")) {
        Ok(feed) => Some(feed),
        Err(error) => {
            tracing::error!(%error, "the change feed could not start");
            None
        }
    };

    // What the last Node said, applied before this one says anything (remember.rs): a Node that never gets that far
    // still leaves a sandbox that answers, with its vitals and netd's own "restarting".
    let mut memory = remember::Memory::open(&run_dir);
    let last = memory.held().clone();
    if last != remember::Remembered::default() {
        tracing::info!("serving as the daemon last configured it, until it says otherwise");
    }
    if let Some(certificate) = last.certificate.as_ref()
        && let Err(error) = tls::apply(&certificates, Some(certificate))
    {
        tracing::warn!(%error, "the remembered loopback certificate is unusable");
    }
    if let Some(listen) = last.listen {
        config_sender.send_replace(Some(Arc::new(listen.clone())));
        listeners.apply(&listen).await;
    }
    if last.tunnel.is_some() {
        tunnel.lock().await.configure(last.tunnel);
    }

    let applying = tunnel.clone();
    tokio::spawn(async move {
        while let Some(message) = pushed.recv().await {
            match message {
                Pushed::Listen(listen) => {
                    memory.listen(&listen);
                    config_sender.send_replace(Some(Arc::new(listen.clone())));
                    listeners.apply(&listen).await;
                }
                Pushed::Certificate(certificate) => {
                    memory.certificate(certificate.as_ref());
                    if let Err(error) = tls::apply(&certificates, certificate.as_ref()) {
                        tracing::error!(%error, "the loopback certificate is unusable; keeping the one held");
                    }
                }
                Pushed::Tunnel(wanted, superseded) => {
                    // Forgotten on a stand-down too, so a standby copy's restarted netd dials nothing before Node speaks.
                    memory.tunnel(wanted.as_ref());
                    let mut applying = applying.lock().await;
                    applying.configure(wanted);
                    if let Some(host) = superseded {
                        applying.superseded(host);
                    }
                }
                Pushed::Hello => {
                    applying.lock().await.report_again();
                    devices.report_again();
                    runners.report_again();
                    parent_uplink.report_again();
                    if let Some(feed) = &feed {
                        feed.reset();
                    }
                }
                Pushed::Revoke(member) => {
                    terminals.revoke(member.as_deref());
                    revoking.revoke_views(member.as_deref());
                }
                Pushed::DeviceUplink { device, digest } => devices.register(device, digest),
                Pushed::DeviceWithdraw(device) => devices.withdraw(&device),
                Pushed::ParentUplink(uplink) => parent_uplink.configure(uplink),
                Pushed::RunnerUplink { runner, digest } => runners.register(runner, digest),
                Pushed::RunnerWithdraw(runner) => runners.withdraw(&runner),
                Pushed::Watch(checkout) => {
                    if let Some(feed) = feed.clone() {
                        tokio::task::spawn_blocking(move || feed.watch(&checkout));
                    }
                }
                Pushed::Unwatch(dir) => {
                    if let Some(feed) = &feed {
                        feed.unwatch(&dir);
                    }
                }
                Pushed::Asked {
                    id,
                    question: NetdQuestion::Sync { dirs },
                } => {
                    let feed = feed.clone();
                    tokio::spawn(async move {
                        let generations = match feed {
                            Some(feed) => feed.sync(&dirs).await,
                            None => vec![None; dirs.len()],
                        };
                        link.answer(id, Ok(NetdAnswer::Sync { generations }));
                    });
                }
            }
        }
    });

    let (stop, stopping) = watch::channel(false);
    tokio::spawn(async move {
        let (Ok(mut terminate), Ok(mut interrupt)) = (
            signal(SignalKind::terminate()),
            signal(SignalKind::interrupt()),
        ) else {
            return;
        };
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
        tracing::info!("stopping: the daemon first, then the tunnel");
        stop.send_replace(true);
    });

    let command = NodeCommand {
        program,
        args,
        env: vec![
            (NETD_SOCKET_ENV.into(), control.into_os_string()),
            (NODE_SOCKET_ENV.into(), http.into_os_string()),
            (INSTANCE_ENV.into(), instance.into()),
        ],
        fallback,
    };
    let code =
        supervise::supervise(command, node_pid, stopping, stuck, &restarts, &container).await;
    tunnel.lock().await.shut().await;
    code
}

// Sixteen hex digits from the kernel's randomness: unique among the copies of one sandbox, which is all it is compared
// against. Should the kernel refuse (it does not), the clock and the pid still tell two processes apart.
fn instance_id() -> String {
    let mut bytes = [0_u8; 8];
    // SAFETY: getrandom writes at most `bytes.len()` bytes into a buffer this function owns.
    let filled = unsafe { libc::getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) };
    if usize::try_from(filled).ok() != Some(bytes.len()) {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        let mixed = (nanos as u64) ^ (u64::from(std::process::id()) << 40);
        bytes = mixed.to_be_bytes();
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Hosts read the file where browser-wire says netd writes it, which is only true of the default run directory.
    #[test]
    fn the_vitals_file_is_where_browser_wire_says_it_is() {
        assert_eq!(
            std::path::Path::new(RUN_DIR).join(VITALS_FILE_NAME),
            std::path::Path::new(browser_wire::VITALS_FILE)
        );
    }
}
