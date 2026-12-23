# netd

The sandbox's network daemon, named the Unix way (like sshd): a Rust binary that owns every port and the ingress tunnel, relays each request to the Node daemon or a preview, and keeps the daemon running.

```mermaid
flowchart LR
    browser["Browser"] --> tunnel["Ingress tunnel<br/>one outbound dial"]
    tunnel --> netd(["intentic-netd"])
    ports["Daemon · preview<br/>loopback ports"] --> netd
    netd -->|"HTTP on a Unix socket"| node["Node daemon"]
    netd --> preview["Preview upstreams<br/>dev servers"]
    node -->|"control socket"| netd
```

- Relays with the edge's own code: the [relay](../../_shared/relay) crate (one exchange over any stream, one reading
  of a host, one list of hop-by-hop headers) and the tunnel crate are built by both.
- Runs as the container's main process. `docker-entrypoint.sh` execs `intentic-netd -- node … main.js`, and the
  netd starts Node as its child, in a process group of its own. A crash restarts Node with backoff while every
  listener and connection stays open, once the group is ended too: SIGTERM, then SIGKILL a second later, so the translator
  or an `intentic` run the dead daemon started never runs on beside its replacement. Whatever is meant to outlive a
  restart starts in a group of its own (services, X displays, tmux panes). So do agent runtimes (a pooled ACP agent,
  a turn's Codex, Pi, Cursor or Muse process), so that stopping one ends what it started; the next daemon's boot sweep
  ends those a crash left, by the earlier run's generation stamp. A Node that leaves a
  `ping` unanswered for 5 minutes has an event loop that is not turning at all, since a busy one answers within
  seconds: netd SIGKILLs it (its SIGTERM handler would need that loop) and restarts it as after a crash. A clean
  exit or a refused config ends netd, and with it the container. `docker run` gives the container a 30 s
  `--stop-timeout`, past the 25 s netd gives Node to stop and the 2 s it then gives every tunnel carrier, together, to
  close.
- One netd serves a run directory: it holds a lock on `netd.lock` there for as long as it runs, and a second one
  started on the same directory says so and exits 1, leaving the first one's sockets alone. A daemon started by hand
  beside the sandbox's own (a test's, a developer's) names its own with `--run-dir`.
- Daemon replies expose Resource Timing to the origin their CORS response already permits, so the editor can read the
  negotiated HTTP protocol and reserve browser connections when multiplexing is unavailable.
- `route.rs` picks the target from the listener a request arrived on and the leftmost DNS label of its Host. On the
  preview port and the tunnel, `sandbox-<id>` is Node and every other label is a preview. The label rules are held to
  the contract's shared `hostnames.fixture.json`.
- Reachability is netd's own dial (`tunnel.rs`): two WebSockets at `/tunnel/v2`, `interactive` and `bulk`, each
  presenting the sandbox's grant and the daemon's transfer routes and then carrying yamux, and a QUIC connection beside
  them (`quic.rs`), dialled only once the edge's answer declares `quic` (`x-intentic-transports`). Either way the edge
  opens a stream per request, and netd serves every stream as one HTTP/1.1 connection (`Netd::serve_stream`), an
  upgrade included. A transfer rides the bulk socket over TCP and yields by itself over QUIC, so it never queues a
  keystroke. It never gives up for long, because it is the only way in. netd pings its sockets; the edge proves
  QUIC with a probe stream every 15 s, which netd answers before reading the stream as HTTP.
- One copy of a sandbox holds its tunnel (2026-10-05). netd mints an instance id once per process (it lives as
  long as the container), hands it to Node as `INTENTIC_INSTANCE`, and presents it on every dial with the machine the
  container's `HOST_LABEL`, `HOST_PLATFORM` and `HOST_ENV` name (`x-intentic-instance`, `x-intentic-host`, and in the
  QUIC hello). The edge refuses a second live copy (409 naming the holder, or close code 4009) rather than letting the
  two trade the tunnel every minute. Each carrier then paces its redials (`standing.rs`): a drop climbs the ladder from
  1 s to 30 s, starting again once a carrier answered one ping or probe rather than only after a minute (an idle timeout
  at 45 s never reached it); a displacement or a refusal stands back 60-120 s, drawn; three refusals in a row slow it
  to every 15 minutes and tell Node where the holder runs; a deletion (403 with the `unknown-sandbox` verdict, close
  code 4010, or QUIC's `Gone`) stops it for an hour. A dial the edge has not answered in 30 s is abandoned, the QUIC
  hello waits 15 s (past the edge's slowest answer; at 5 s the edge could register a connection netd had given
  up on) and is acknowledged before the edge registers it, and a dead accept loop closes its QUIC connection.
- Node hears where the tunnel stands on every change (`ToNode::Tunnel`): `connected`, netd's `reason` when it is
  not held, and `refused` when netd slowed or stopped (`elsewhere` with the holder's host, `deleted`, or `superseded`).
  Node logs each change with its reason and raises one push notification while another copy holds the tunnel
  (2026-10-05: Node logged "the ingress tunnel dropped" with no reason, once a minute for four hours).
- (2026-11-11) A copy the platform says is not the one that runs the sandbox stands netd down: Node sends
  `FromNode::Tunnel` with no tunnel and `superseded` naming the active host, and netd forgets the remembered tunnel,
  dials nothing and answers `refused: superseded` until Node sends a tunnel again. Rejected: leaving it on the
  15-minute redial `elsewhere` keeps, which took the address back whenever the active copy dropped for a moment. A
  netd older than the field reads the frame as a bare stand-down and stops dialling all the same.
- Terminals are netd's own: `GET /system/terminal` never reaches Node's HTTP. Node answers once what a socket may
  open, and netd serves it with one `tmux -C` client per session shared by every viewer; one that falls behind
  gets a snapshot instead of a backlog. The shared grid is the minimum columns and rows across the viewers showing
  the pane, recomputed on join, resize, `away` and leave, and applied to tmux only when it changes. A viewer out of
  sight (a parked tab, a hidden panel, a background browser tab) says `away`, or `away=1` in its query, and bounds
  nothing until its next resize. With none in sight the grid stays, and only a pane with no grid yet takes a hidden
  viewer's size. A `grid` message tells every editor what to render; viewport requests stay separate from that grid.
  (2026-10-01: smallest-fits-all was chosen over largest-with-scaling to keep the editor's current font size and avoid
  a new scaling UI. Older editors ignore `grid` and still attach, though their local grid can differ; newer editors
  fall back to local fitting with older netd versions. 2026-10-28: a panel left docked at its default 13 rows in a
  background tab held the pane at 13 rows in every other window, so only viewers in sight count.)
  A terminal is a WebSocket however it arrives: a browser's over TCP, or one the
  editor speaks on a WebTransport stream, which the edge relays as the same HTTP/1.1 upgrade.
  tmux answers some of what a pane program asks its terminal (device attributes, cursor position, colours) and still
  forwards the raw query in `%output`, so a tmux session's socket names those queries before any pane byte (`answers`)
  and the editor's xterm leaves them to tmux instead of answering again as if typed (2026-12-04,
  `term/answers.rs`, which asks the installed tmux once per netd rather than trusting a table of releases).
- A browser window's media socket is netd's to carry and castd's to answer (2026-11-19): `GET
  /system/browser-media/<session>` on the daemon's host, from any listener or the tunnel, is relayed as the HTTP/1.1
  upgrade it is to that window's castd on `/run/intentic/cast/<session>.sock` (browser-wire's `BROWSER_MEDIA_PATH`
  and `BROWSER_MEDIA_SOCKET_DIR`), then spliced, before anything waits for Node: a picture, sound and the person's
  input keep flowing while the daemon restarts, and none of it crosses Node's event loop. netd checks only the name
  (`[A-Za-z0-9_-]{1,64}`, else 404, since it becomes a file name) and that it is an upgrade (else 426); the token in
  its query is castd's to check. An upgrade that arrived on the loopback port is relayed with `x-intentic-listener:
  loopback` (browser-wire's `MEDIA_LISTENER_HEADER`, netd's own header name, stripped from everything arriving), which
  is how castd knows its viewer runs on this computer and gives it the local profile and exact pictures (2026-11-20). No castd listening is netd's own 502 naming the session. A test's netd looks in
  `cast/` beside its run directory. (Rejected: relaying through Node, which the daemon does only behind a netd older
  than this route, `browser/media/media-relay.ts`.)
- A connected computer's screen and terminals are carried here too, and served there (2026-11-20, `uplinks.rs`). The
  computer's `intentic-remoted` dials `GET /system/device-uplink` (browser-wire's `DEVICE_UPLINK_PATH`) on the daemon's
  host, from any listener or the tunnel, with `authorization: Bearer <uplink token>` and `x-intentic-device`, and the
  WebSocket then carries one yamux session: the tunnel crate's own, its ends swapped, so here netd opens a stream per
  exchange and pings, and remoted answers each stream as one HTTP/1.1 connection. netd takes a dial only for a token
  whose SHA-256 Node registered for that device (`FromNode::DeviceUplink`; 401 otherwise, 403 for a header naming
  another device), keeps the newest uplink per device (the one before it closed with `DEVICE_UPLINK_DISPLACED`, 4001),
  and closes it with `DEVICE_UPLINK_WITHDRAWN` (4003) when Node withdraws the device (`FromNode::DeviceWithdraw`) or
  registers another token. A person's viewer at `/system/device-media/<device>/<session>` or
  `/system/device-terminal/<device>/<session>` (both names `[A-Za-z0-9_-]{1,64}`, else 404; an upgrade, else 426) goes
  down a new stream with its path rewritten to remoted's `/media/<session>` or `/terminal/<session>`, its query (the
  token remoted checks) kept and `x-intentic-listener: loopback` added as for a window's media socket, then spliced; no
  uplink for that device is netd's own 502 naming it. Node calls remoted's control routes on
  `/run/intentic/devices/<device>.sock` (browser-wire's `DEVICE_SOCKET_DIR`, 0600, `devices/` beside a test netd's run
  directory), each connection one stream down the uplink. Registrations outlive a Node restart, as terminals do, and
  netd tells every Node that says hello which devices it holds and whether each uplink is up
  (`ToNode::DeviceUplinks`); a Node registers nothing with a netd that never told it, since an older netd closes the
  link on a frame kind it does not know.
- A runner's views and previews are carried here too (2026-11-23). A runner is another machine's sandbox container
  running a conversation's turns for a parent; it publishes no port and runs without auth, so the parent's netd is its
  only gate. **On the runner** (`parent.rs`) Node sends `FromNode::ParentUplink` with the parent's address, the runner's
  id and its durable token, and netd dials `GET /system/runner-uplink` (browser-wire's `RUNNER_UPLINK_PATH`) on the
  parent's origin (`http(s)` becomes `ws(s)`) with `authorization: Bearer <token>` and `x-intentic-runner: <id>`, then
  serves every yamux stream the parent opens as one HTTP/1.1 connection on `Listener::Parent`: routed as the loopback
  port is, never guarded, and marked `x-intentic-listener: parent` (netd-wire's `PARENT_LISTENER`) to Node and castd,
  never `loopback`, so no proof or origin bound to this machine follows from it. It redials at the tunnel's pace
  (`standing::Pace`): a drop on the ladder; a displacement (4001) or a refusal (401, 403, 404 from a parent older than
  the route, or 4003 withdrawn) standing back 60-120 s, and after three refusals in a row every 15 minutes. It tells Node
  `ToNode::ParentUplink` on every change and after each hello, configured or not, which is how Node knows to send the
  config at all. **On the parent** runners are a registry of their own beside devices' (`uplinks.rs`, one `Uplinks` per
  `Kind`), so a device's token never opens a runner's uplink: `FromNode::RunnerUplink` registers a runner by its token's
  SHA-256, `FromNode::RunnerWithdraw` closes it, `ToNode::RunnerUplinks` reports them whole. A stream a runner opens is
  refused. A person's view goes through `/system/runner-view/<runner>/<path on the runner>` (`RUNNER_VIEW_PATH`), only
  as an upgrade (426), only for a runner name `[A-Za-z0-9_-]{1,64}` and a path matched as written against the allowlist
  `system/terminal`, `system/browser-view`, `system/desktop-view` and `system/browser-media/<session>` (anything else is
  404, before Node is asked). For the first three netd asks Node `Question::RunnerView{runner, path, query}`, which
  redeems a one-shot ticket its daemon minted for that runner, view and session (`runners/uplink/runner-view-tickets.ts`), and
  anything but an answer that allows it is 403; a media socket rides castd's own token. What goes down the uplink is the
  path on the runner with the query less its `ticket`, without `authorization`, `cookie` or `origin`, and Host
  `localhost`; the splice is recorded with the ticket's member, and `FromNode::Revoke` ends that member's views (any
  revocation ends every runner media socket, whose viewers redial with fresh tokens). No uplink is netd's own 502. A
  runner-slot preview is `PreviewRoute::Runner{runner, port, frameable}` from Node: the parent runs its preview guard,
  carries the request down the uplink with `x-intentic-runner-port` (`NetdHeader::RunnerPort`), and applies `frameable`
  and the pass to the answer; the runner's netd honours that header only on `Listener::Parent`, read before every netd
  header is stripped, relaying to its own `localhost:<port>` without asking its Node. A port that is one of the runner's own listeners (daemon, preview, loopback) is refused 403 without a dial, and so is any local preview upstream on a loopback host and one of netd's own listener ports, on any sandbox: either would put the daemon, its loopback port's proof included, at a preview's address. (Rejected: reusing the loopback
  listener value for parent streams, which the daemon reads as this machine's own proof; and generalising the edge's
  carrier, `tunnel.rs`, whose identity and lanes a runner has no use for.)
- In the editor's own sessions (`web-…`, never an agent's) netd also notices a password typed at a hidden prompt (2026-10-19,
  `term/hidden.rs`): output that stopped on a password-ish question, then keystrokes while the pane's tty has echo off
  (asked of the tty with `tcgetattr`). The line is edited as the tty does and told to Node once (`ToNode::HiddenLine`),
  for Passwords to keep if the owner turned that on. No other byte of a pane reaches Node.
- A request it hands Node from the machine-published loopback port carries `x-intentic-listener: loopback`
  (`NetdHeader::Listener`), which netd strips from every request arriving from outside, like its other headers. It is
  how the daemon admits the desktop app's own bundled page there and nowhere else (2026-10-16: the offline sandbox face,
  the daemon's `auth/browser-origins.ts`): only netd knows which port a request came in on. (2026-12-18) A request on
  that port marked `x-intentic-lan-door` came from another device through `ic sandbox code --lan`'s door, so it is
  stamped with no listener at all (`stamp_listener`).
- The owner may keep previews to the sandbox's members (2026-10-27, `guard.rs`). The listen config's `previewGuard` names
  which hosts need a pass (panel previews, and forwarded ports when the owner chose them too; never the outbox), the
  cookie a pass rides in and its HMAC key. On the preview port and the tunnel, never the loopback port, netd checks a
  covered host's request before asking Node anything: a pass is `v1.<expiry>.<signature>`, the signature HMAC-SHA256 of
  `v1.<expiry>` under the key, and netd takes it off the `Cookie` header and relays the request as usual. An upstream's
  `Set-Cookie` naming it is dropped. The probe and a CORS preflight pass without one. The pass's exchange path is handed
  back to Node marked `pass` (`NetdHeader::Preview`), and a navigation with no pass marked `signin`, for Node's page.
  Anything else gets netd's own 401, never a redirect, since a WebSocket or a service worker's script fails on one.
  Node ends every pass by handing over a new key, which netd remembers with the rest of the listen config.
- Every address netd has is Node's word: its ports, the loopback certificate and the tunnel, sent over the control
  socket. netd writes the last of each down (`remember.rs`, `last-config.json` in the run directory, 0600) and applies
  them again when it starts, before any Node has spoken, and the next Node's word replaces them. A container whose
  daemon dies before it speaks (a module it cannot load) used to answer nobody at all, its vitals included, and its
  owner watched a spinner; restarted, it now answers on its ports and over its tunnel with the vitals that say it is
  crashing and netd's own "restarting" (2026-10-06). The file lives on the container's own filesystem, so it survives a
  restart and goes with a recreate, where the new container's first Node is the first word. It holds the tunnel's
  grant and the loopback key, neither reaching further than it did: the grant is in netd's own environment, the
  container's, which only root reads, and the key in the daemon's certificate store.
- The sandbox's proof of life is netd's too: `GET /system/vitals` on the daemon's host (`vitals.rs`) is answered
  before anything waits for Node, whether Node has not said hello yet, is up, or is being restarted, on whichever
  ports netd holds. netd also writes them to `/run/intentic/vitals.json` (browser-wire's `VITALS_FILE`) on every
  restart, every change of Node's link or of the tunnel's standing, and when the oldest restart leaves the count's
  10-minute window (2026-12-07: no longer once a minute besides; uptime, lag and pressure there are as of the last
  write), for a host that reaches the container but not its address:
  a fresh container whose daemon dies before naming netd's ports has no address to ask, and `ic`'s swap and probation
  and the hosted gate read the file there (2026-10-06). A netd from before the file is read off its log line instead,
  `the daemon crashed; restarting it`, as `dev-restart.sh` and `smoke-image.sh` do. It reports Node's
  link (`starting`, `up`, `restarting`), its lag, how many times netd restarted it in the last 10 minutes, the
  container's uptime, cgroup v2's `some avg10` pressure for cpu, memory and io, and the tunnel (`tunnel`: whether it is
  held, dialling, held by another copy and where, or deleted, whether QUIC is held, and how many times a held tunnel
  dropped in the last hour; 2026-10-05). The lag is the round trip of a
  `ping` netd sends over the control socket every 2 s once the previous one was answered, or how long the
  outstanding one has waited when that is longer, and Node answers it in the link itself. Any origin may read the
  answer and nothing may cache it, since it carries nothing of the workspace. (2026-09-30: the editor's only liveness
  signal was the heartbeat on Node's `/events` stream, which Node's event loop sends, so a sandbox starved by a build
  or by swap read as a dead one.) A Node that has not said its first hello 3 minutes after it started is treated as
  hung, killed and restarted like one that stopped answering pings (2026-10-05: one hung before its hello was never
  killed, since pings start at the hello).
- (2026-11-16) netd keeps the last daemon build that booted and starts it when a new one cannot boot (`fallback.rs`).
  Only where the daemon runs compiled trees bind-mounted from a checkout (dev-mounts.mjs: `/opt/sandbox/dist` and each
  workspace package's `dist`, found in `/proc/self/mountinfo`), since only there does the build change without the
  container changing; a baked image's way back is `ic`'s probation or the platform's. A start whose `/health` says
  `boot.ready` and that is still running a minute later has its trees' JavaScript copied to `/history/daemon-builds/last-good`, the one build kept, replacing the one before; a build is told by a
  fingerprint of its files' paths, sizes and mtimes (a checkout build always says 0.0.0), and one that changed under
  the running daemon is not kept. Ready is heard, not asked on a clock (2026-12-07): once Node says hello on the
  control socket (it listens first), netd sends its socket a request no route serves, which the daemon's boot gate
  (app.ts) holds until the boot converges, and asks `/health` once that is answered. Three starts in a row that exit before ready, within 10 minutes, start the kept build
  instead: the same command with `--import` of a loader netd writes from its own binary (`fallback-hook.mjs`), which
  reads each module's source from the kept copy while every URL, and so resolution and `node_modules`, stays the live
  one. netd writes `rolled-back` to `netd-kills.jsonl` with both builds and the error the failed boot left in
  `/history/boot-failure.json`; the restart record's post-mortem tells it, and the daemon, told in
  `INTENTIC_ROLLED_BACK`, puts it on the owner's settings-problems card. The kept build failing three times too goes
  back to the live build, written down as `rollback-failed`, and never rolls back again for that build. A new build in
  the trees is always tried first with strikes of its own, and a restarted container starts with none (2026-11-11: an
  `ic sandbox dev` build crashed at "Opening the netd door" and was restarted 16 times in four minutes).
- Before it kills a daemon stuck or one that never said hello, netd keeps what it was doing (`src/evidence.rs`,
  2026-11-24): every thread's state, wait channel, syscall and kernel stack (the stack only where the kernel lets netd
  read it) from `/proc`, with the process's `status`, in `netd-stuck.<at>.<pid>.json` beside the records (the newest
  ten stay); then the Node diagnostic report the daemon was started to write on SIGUSR2 (`--report-on-signal`,
  docker-entrypoint.sh), waited for at most 5 s. The signal goes only to a daemon whose command line asks for reports
  on it and that catches it. Node answers that signal on its event loop, so a loop truly stuck writes no report and the
  capture is the evidence: a main thread in `D` on a cifs wait channel is a hung network mount, one in `R` is code
  that never yielded. The kill's line names both (`evidence`), and the daemon's next boot says them in its post-mortem.
- Memory is netd's to watch too (2026-11-05: one process an agent started grew to 17.6 GB of RSS and 33 GB of swap,
  the VM thrashed for 1 h 48 m, the daemon's event loop froze and its own sampler with it, and netd, up and answering
  throughout, killed the frozen daemon and every one it restarted every three minutes, saying so only on stderr). Every
  kill netd makes of the daemon is written to `netd-kills.jsonl` in the history volume's `logs/` (`stuck`, `no-hello`,
  and the build switches above, `rolled-back` and `rollback-failed`,
  with the pid, how long it had been silent and the memory pressure; a `stuck` or `no-hello` kill also names what netd
  kept of the daemon first, `evidence`), and a restart after a crash or a kill waits while
  the sandbox stalls on memory (`full avg10` at or above 20%) until it is below 10%, read every 5 s for 10 minutes at
  most, and is written down as `restart-held`; a first start is never held. The memory guard (`memguard/`) runs on a
  thread of its own, needing neither Node nor netd's async runtime, and while memory is short reads nine cgroup files
  a second: the container's `memory.pressure`, and the memory and swap, used and allowed, of the `workload` leaf and
  of the whole container. While memory is calm it reads nothing (2026-12-07, `memguard/alarm.rs`): it sleeps until a
  PSI trigger on one of the container's cgroups fires (100 ms of `some` stall in 2 s; the container's own file is the
  cgroup namespace's root, which refuses triggers), the container's `memory.events` or `memory.swap.events` moves, or
  a cgroup is made there (`/docker`, `sync`), which gets a trigger too. A kernel that arms no trigger leaves it reading
  every second, as before. When `full avg10` has held at or above 20% for 10 s while the pressure is the sandbox's own (memory and
  swap together at or above 80% of a bounded `memory.max`, in the leaf or in the whole container, or neither bounded
  to measure against), or the leaf has held at or above 95% of both a bounded `memory.max` and a bounded, non-zero
  `swap.max` for 5 s, it SIGKILLs the one process whose kill frees the most outside the daemon's leaf (in
  `workload`, or in a Docker container the sandbox runs itself, under `/docker`; never pid 1, netd or Node, nor a
  kernel thread, a zombie or a process the kernel scores 0), alone and not its group, then rests 15 s. "Frees the
  most" is its resident memory and swap weighed up by its tier (`oom_score_adj`: size × (1000 + tier) / 1000), and a
  victim holds at least 2% of the sandbox's memory and swap in use (else at least 32 MiB; else nothing is killed).
  (2026-11-17, the shinobi-society audit: ranking by the kernel's `oom_score` let a build's tier outweigh size, so the
  guard killed 20 KB `sccache` processes one after another while a 9.9 GB command ran on.) Then it reads what that process was first (its memory, command
  line, group, cgroup and the `INTENTIC_TURN_OWNER` stamp, the command line and owner off its own thread with a 2 s
  deadline, since they are read out of memory that may be in swap) and appends it to `memory-kills.jsonl`. The pressure
  has to be the sandbox's own because every sandbox on a host shares the VM's memory: on 2026-11-05 the sandbox next to
  the runaway read `full` near 50% while using 0.7 of its 18 GiB, and counting that would have killed its processes one
  by one for nothing the VM was short of. The whole container counts beside the leaf because the sandbox's inner
  dockerd puts its containers in `/docker`, outside the leaf: a runaway there fills the sandbox's cap while the leaf
  reads small. While `full avg10` is at or above 10%, or the leaf's swap is half spent, it
  writes a sample to `pressure.jsonl` every 10 s with the three processes it would reach for first, and one more once
  it eased (moved to `.1` past 5 MB). Every line is flushed to the disk as it is written. The shapes are the daemon's, in
  `_sandbox/sandbox/src/system/resources/memory-records.ts`, mirrored by hand in `records.rs`. Only the container's own
  netd (the default run directory, in the entrypoint's daemon leaf) runs the guard and holds restarts; a test's netd
  writes its records beside its run directory and kills nothing. `cgroup.rs` keeps the leaf right as well: Node moves
  back into the daemon leaf whenever it is found outside (seen live on 2026-11-05, Node in `workload` and netd alone in
  `daemon`), and a child of netd's is let stay a tick before it is moved out as a stray, since the Node being started is
  one until its pid is known.
- (2026-11-15) File sync is bounded here too (`synccap.rs`). A device's Mutagen starts its agent in the sandbox through
  `docker exec` or sshd, so it ran in `workload` at nice 0, outside every class the daemon gives what it spawns. On rog,
  after a swap gave a sandbox a fresh container, its agent hashed the state backup's 77 GB of artifacts again at about
  534 MB/s, 166 GB read in some ten minutes, with the VM's IO pressure `full` near 20% and the owner's PC stuttering.
  Every 2 s netd moves each `mutagen-agent` into a `sync` leaf beside `daemon` and `workload` and lowers its threads to
  nice 19. The leaf reads and writes at most 64 MiB/s on each block device holding `/work` or `/history` (`io.max`,
  devices from `/proc/self/mountinfo`), runs on half a core (`cpu.max 50000 100000`), and weighs 20 for cpu and io where
  the kernel weighs them. `io.max` is the bound that holds on WSL, whose disks run the `none` scheduler where ionice and
  `io.weight` do nothing. The settings are written again every minute, and a refusal is said once per file. Only the
  container's own netd does this; an ordinary scan, which `stat`s what Mutagen's cache already knows, never nears it.
- The change feed: netd keeps a generation per checkout Node reads git in, moved by one inotify instance on
  whatever a `git status` there reads, so Node answers an untouched checkout from memory.
- Node drives netd over the control socket: length-prefixed JSON frames on a Unix socket that push listen config
  and certificates, and either side asks the other a question under one envelope (an id, an answer or a refusal, five
  seconds' patience; netd's `ping` waits as long as its connection lasts). A reply netd cannot read refuses
  its own question and leaves the link up, which is how an older Node answers a question it does not know. A new
  connection becomes the link at its first frame that decodes (Node says hello last, once it serves HTTP) while no Node
  that said hello holds it; one whose first frame does not is refused and the live link stands, and one that spoke HTTP
  is told in HTTP that this is not the daemon's HTTP socket. (2026-10-04: an agent ran `curl --unix-socket` on the
  control socket, netd handed it the link at accept, and Node, reading its link closing as the box going down,
  stopped and took the container with it.) While a Node that said hello holds the link, a new connection is held back
  until its own hello, which takes the link only if it names a newer start (`INTENTIC_NODE_GENERATION`, which netd
  counts and sets on each Node it spawns); a copy naming the same start or none is refused, and a connection that lost
  the link is closed with nothing more it sends applied. Node itself takes netd's sockets only as the container's
  own daemon (or a local one): a guest whose netd the live owner dials refuses to start its netd door. The listener
  is rebound after repeated accept failures, and the change feed reopens its inotify instance with backoff after a
  read error instead of turning off for good (2026-10-05). netd owns every socket and byte, Node every decision about them: which terminal a socket
  opens onto (netd composes tmux's command), and what becomes of a preview request (an upstream to relay, a page
  to write, or the outbox to hand back), decided once when asked. [crates/netd-wire](crates/netd-wire) defines the frames, and nothing a browser sees;
  [crates/browser-wire](crates/browser-wire) defines what one does (the terminal's messages, the browser view's,
  the vitals, the WebTransport path, the edge's verdict), and the edge builds it too. The browser view is Node's
  today; its messages are written there so netd can serve it the way it serves terminals. Each crate's tests, and the tunnel crate's, write their TypeScript
  and a JSON manifest into `@intentic/sandbox-contract`, whose `contract.lock.json` pins the manifests.

## Key files

- [crates/netd/src/route.rs](crates/netd/src/route.rs) — which side answers a request.
- [crates/netd/src/supervise.rs](crates/netd/src/supervise.rs) — runs Node, restarts it and ends what it left, reaps orphans as PID 1.
- [crates/netd/src/guard.rs](crates/netd/src/guard.rs) — the owner's guard on preview hosts: which requests need a pass, and checking one.
- [crates/netd/src/memguard/mod.rs](crates/netd/src/memguard/mod.rs) — the memory guard: when to kill, when to sample, when to hold a restart.
- [crates/netd/src/records.rs](crates/netd/src/records.rs) — what netd writes down about memory, in the daemon's shapes.
- [crates/netd/src/cgroup.rs](crates/netd/src/cgroup.rs) — the daemon's cgroup leaf kept to netd and Node, Node's children reniced.
- [crates/netd/src/synccap.rs](crates/netd/src/synccap.rs) — Mutagen's agent in a `sync` leaf of its own, its disk and CPU bounded.
- [crates/netd/src/tunnel.rs](crates/netd/src/tunnel.rs) — the ingress tunnel: grant, then a stream per request.
- [crates/netd/src/standing.rs](crates/netd/src/standing.rs) — where the tunnel stands for Node and the vitals, and
  each carrier's redial pace.
- [crates/netd/src/uplinks.rs](crates/netd/src/uplinks.rs) — connected computers' and runners' uplinks: who may dial, one yamux
  session each, and the socket Node reaches remoted on.
- [crates/netd/src/term/mod.rs](crates/netd/src/term/mod.rs) — a terminal socket from Node's plan to its close.
- [crates/netd/src/term/hidden.rs](crates/netd/src/term/hidden.rs) — a password typed at a hidden prompt in an editor terminal: the line edited as the tty does and told to Node once (`ToNode::HiddenLine`), for Passwords.
- [crates/netd-wire/src/lib.rs](crates/netd-wire/src/lib.rs) — the control socket's frames, their only definition.
- [crates/netd/tests/routes.rs](crates/netd/tests/routes.rs) — the real binary on real ports: routing, preview relay, TLS, upgrades.

## Commands

```sh
(cd _sandbox/netd && cargo test)          # the wire crates' tests also rewrite the contract's generated/ files
bash _tools/scripts/image/build-netd.sh   # the binary for the sandbox image, _shared/relay passed beside it
```
