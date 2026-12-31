#!/bin/sh
set -e

# THE HOSTED FLAVOR — SANDBOX_VM=1 means this image IS the whole machine (a microVM booting it, one
# persistent volume at /data), not a container among containers. Everything VM-shaped happens here and runs
# FIRST: the moment anything below touches /work or /history they must already be the volume, because the
# machine's root filesystem is rebuilt from the image on every start and only /data survives. The layout
# mirrors @intentic/sandbox-run/fly (FLY_VOLUME_LAYOUT) — change one, change both.
if [ "${SANDBOX_VM:-}" = "1" ]; then
    # The image's WORKDIR is /work, so this script starts with its cwd inside the directory this block replaces.
    # Removing that directory in place leaves the process holding an unlinked cwd: the first Node call then
    # dies in process.cwd() with ENOENT (uv_cwd), and Fly exhausts the machine's restart allowance. Step out
    # before replacing it, then enter the persistent target once the link exists.
    cd /
    mkdir -p /data/work /data/history /data/docker

    # The image bakes /work (its WORKDIR) and /history as plain, EMPTY directories (nothing is seeded at
    # build time — the daemon scaffolds at runtime), so linking them onto the volume loses nothing and keeps
    # every "/work" in the product literally true on a VM. Idempotent: a restart finds the links and moves on.
    if [ ! -L /work ]; then
        rmdir /work 2>/dev/null || rm -rf /work
        ln -s /data/work /work
    fi
    if [ ! -L /history ]; then
        rmdir /history 2>/dev/null || rm -rf /history
        ln -s /data/history /history
    fi

    # The nested Docker Engine's state must outlive the ephemeral rootfs. Merged, never overwritten — the GPU
    # fragment's nvidia runtime entry (docker.ts's daemon.json stance) would be silently lost to a wholesale
    # write. No jq dependency games: the image bakes node, and node is already the daemon's runtime.
    mkdir -p /etc/docker
    node -e '
        const fs = require("fs");
        const path = "/etc/docker/daemon.json";
        let current = {};
        try { current = JSON.parse(fs.readFileSync(path, "utf8")); } catch {}
        fs.writeFileSync(path, JSON.stringify({ ...current, "data-root": "/data/docker" }, null, 4) + "\n");
    '

    cd /work
fi

# WHAT THE DAEMON LOADS FIRST, READ AHEAD (2026-12-24). A sandbox that slept for hours seldom finds any of it in memory
# (on a Windows PC the machine agent drops WSL's file cache whenever Windows runs short, _devices/machine's
# wsl-cache-drop.ts), and Node then waits for its own binary, the daemon's bundle and its compiled code piece by piece.
# They are read here beside this script, which leaves the disk idle: with nothing in memory, a start answered its first
# request a quarter of a second sooner. Forked twice, so the container's init reaps them. Not on a machine of ours,
# whose root disk this was never measured on.
# Of the compiled code, only the bundle's own entry (10 MB): Node names an entry by the CRC-32 of a module's kind and
# path, so this one has the same name in every release. NEVER THE WHOLE FOLDER, which only grows: each engine update
# adds 1.3 MB and leaves the last version's behind, and one two months old held 103 MB. Read ahead whole, a folder like
# it made a start on a slow disk (80 MB/s) more than two seconds longer, and one on a fast disk no shorter.
if [ "${SANDBOX_VM:-}" != "1" ]; then
    ( cat /usr/local/bin/node > /dev/null 2>&1 & )
    ( cat /opt/sandbox/netd/intentic-netd /opt/sandbox/dist/main.js "${HISTORY_ROOT:-/history}"/cache/node-compile/*/4452df37 > /dev/null 2>&1 & )
fi

# THE HOST GPU'S LIBRARIES, OFF EVERY PROCESS'S LIBRARY PATH (2026-11-03). An engine older than 2026-11-03 put WSL's GPU
# driver libraries on the whole container's LD_LIBRARY_PATH, so the daemon, every agent shell and every browser loaded
# Mesa's d3d12 driver and rendered on the owner's display GPU without asking; one GPU hang powered rog off. They come off
# here, before anything starts, and their place is kept for `gpu-run`, the one way a command asks for the GPU
# (bin/gpu-run; the daemon does the same for itself in bootstrap/daemon-env.ts, for a start that skips this script).
case ":${LD_LIBRARY_PATH:-}:" in
    *:/usr/lib/wsl/lib:* | *:/usr/lib/wsl/lib/:*)
        export INTENTIC_GPU_LIBRARY_PATH="${INTENTIC_GPU_LIBRARY_PATH:-/usr/lib/wsl/lib}"
        LD_LIBRARY_PATH="$(printf '%s\n' "$LD_LIBRARY_PATH" | tr ':' '\n' | grep -vxE '/usr/lib/wsl/lib/?' | paste -sd: -)"
        if [ -n "$LD_LIBRARY_PATH" ]; then export LD_LIBRARY_PATH; else unset LD_LIBRARY_PATH; fi
        ;;
esac

# EVERY OTHER PROCESS RENDERS ON THE CPU, BY NAME (2026-11-19): OpenGL on llvmpipe and Vulkan on lavapipe (where the image
# has it), exported here for the whole container, so no project carries its own wrapper for it (shinobi-society's
# soft.sh wrapped 316 commands). `gpu-run --software-env` prints the variables, leaving out any the image already sets,
# and gpu-run takes them back for the one command it puts on the GPU (bin/gpu-run says why).
if command -v gpu-run >/dev/null 2>&1; then
    eval "$(gpu-run --software-env)" || true
fi

# Reachability belongs to the daemon's outbound tunnel, using the signed grant and ingress URL from its environment.
# The edge derives sandbox ownership from the hostname's ID; replacing a tunnel displaces the old one without hub-side provisioning.

# sshd backs the local-sync path: the laptop's Mutagen connects over SSH and auto-injects its agent, which
# reads/writes /work. It is reached on 127.0.0.1 here — the daemon carries the stream in from its own HTTPS
# surface (hosts/desktop-sync-ssh.ts), so nothing about this listener depends on how the sandbox is reachable, and
# no port of it is ever published. Key-only auth; the machine's public key is enrolled at runtime by the
# daemon's POST /system/authorized-key (authorized by a browser-minted pairing, or the owner's Google token).

# The host key is the sandbox's SSH IDENTITY, so it must outlive the container. Every runner recreates this
# container — recreate.sh (any mode) and a provider update all `docker rm -f` + `docker run`,
# keeping only the named volumes — and the image used to carry a build-time `ssh-keygen -A`, so each rebuild
# shipped a NEW identity. The laptop pins the old one in its own known_hosts with `StrictHostKeyChecking
# accept-new`, which auto-accepts an unknown host but hard-refuses a CHANGED one, so sync died in the SSH
# handshake ("REMOTE HOST IDENTIFICATION HAS CHANGED", surfacing in `intentic-sync status` as the opaque "unable to
# read message length: unexpected EOF") and stayed dead until the entry was cleared by hand. Generating it once
# onto /history instead — the daemon's own volume, which already carries the ssh capability's keys (see
# capabilities/ssh-hosts.ts) and is outside the agent's /work mount — makes the identity stable across rebuilds.
# An explicit HostKey also narrows sshd to ed25519 (the baked `-A` made rsa/ecdsa too); every client that
# reaches this sandbox — OpenSSH and Mutagen's Go ssh — has supported it for a decade.
HISTORY_ROOT="${HISTORY_ROOT:-/history}"
host_key_dir="$HISTORY_ROOT/ssh-host-keys"
host_key="$host_key_dir/ssh_host_ed25519_key"
mkdir -p "$host_key_dir"
chmod 700 "$host_key_dir"
if [ ! -f "$host_key" ]; then
    ssh-keygen -q -t ed25519 -N "" -C intentic-sandbox -f "$host_key"
fi
printf 'HostKey %s\n' "$host_key" > /etc/ssh/sshd_config.d/intentic-hostkey.conf

# The terminal's zsh writes its history here (HISTFILE, image .zshrc) so autosuggestions survive a rebuild
# along with everything else on this volume. zsh creates the FILE but not its directory, and the first shell
# after a rebuild can open before anything else has touched /history — so the directory is made once, here,
# rather than raced for by every shell.
mkdir -p "$HISTORY_ROOT/shell"

# THE DAEMON'S COMPILED CODE, KEPT FOR ITS NEXT START (2026-10-19). Node loads about 2,800 modules before the daemon
# logs its first line, and every start of a container (a wake from sleep is one) paid for compiling all of them again:
# measured in the image on rog, the import took 2.0 s in a fresh container and 1.2 s warm, and Node's compile cache
# took 0.27 to 0.3 s off the warm figure. Node writes what it compiled into this folder and reads it back on the next
# start; a module whose file changed is compiled again and its entry replaced, so an update reuses whatever it did not
# change. On /history, so it outlives a recreate as well as a stop. Node keeps one folder per Node version, so a folder
# no start has written to for a month belongs to a Node this image no longer runs. Set for the daemon alone: it takes
# the variable out of its own environment before it starts anything (bootstrap/daemon-env.ts), so neither the agents'
# shells nor the owner's own Node programs write here.
node_compile_cache="$HISTORY_ROOT/cache/node-compile"
if mkdir -p "$node_compile_cache" 2>/dev/null; then
    find "$node_compile_cache" -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} + 2>/dev/null || true
    # The standard cache tag, so a backup (restic's --exclude-caches, ic's backup.blood) leaves out what rebuilds itself.
    [ -f "$node_compile_cache/CACHEDIR.TAG" ] ||
        printf 'Signature: 8a477f597d28d172789f06886806bc55\n# The daemon'"'"'s compiled code (docker-entrypoint.sh); it rebuilds itself.\n' \
            > "$node_compile_cache/CACHEDIR.TAG" 2>/dev/null || true
    export NODE_COMPILE_CACHE="$node_compile_cache"
fi

# MUTAGEN'S MEMORY OF THIS SANDBOX'S FILES, KEPT ACROSS A RECREATE (2026-11-15). File sync's agent here (installed by the
# device's Mutagen over `docker exec` or sshd, into $HOME/.mutagen) keeps one cache per session of every file's size,
# mtime, inode and digest, and a scan re-reads only what that cache cannot vouch for. In the container's own root it
# died with every update and swap, and the first scan after one read and hashed every byte the sessions cover again:
# measured on rog, a swapped sandbox's state backup re-hashed 77 GB of artifacts, 166 GB read in ten minutes at up to
# 534 MB/s, and the owner's PC stuttered throughout. /work and /history are volumes, so inodes and mtimes outlive the
# container and the cache stays true. A cache no scan has written for a month belongs to a session that is gone.
# Only `caches` moves: Mutagen installs its agent by renaming it from $HOME into `.mutagen/agents`, which fails across
# volumes ("invalid cross-device link", measured with 0.18.1), and a cache is written beside itself and renamed in place.
mutagen_caches="$HISTORY_ROOT/cache/mutagen/caches"
if mkdir -p "$mutagen_caches" /root/.mutagen 2>/dev/null; then
    chmod 700 "$mutagen_caches" /root/.mutagen 2>/dev/null || true
    find "$mutagen_caches" -mindepth 1 -maxdepth 1 -type f ! -name CACHEDIR.TAG -mtime +30 -delete 2>/dev/null || true
    [ -f "$mutagen_caches/CACHEDIR.TAG" ] ||
        printf 'Signature: 8a477f597d28d172789f06886806bc55\n# Mutagen'"'"'s scan caches (docker-entrypoint.sh); they rebuild themselves.\n' \
            > "$mutagen_caches/CACHEDIR.TAG" 2>/dev/null || true
    if [ "$(readlink /root/.mutagen/caches 2>/dev/null)" != "$mutagen_caches" ]; then
        rm -rf /root/.mutagen/caches && ln -s "$mutagen_caches" /root/.mutagen/caches || true
    fi
fi

# Add local subnet endpoints to /etc/hosts to avoid slow gateway PTR lookups blocking the daemon's event loop.
# Bound other DNS retries at 2s per attempt: 1s failed under concurrent load, while defaults allowed long stalls.
# Apply on every boot and write in place; recreate resets these bind mounts and sed -i's rename fails with EBUSY.
gateway="$(ip route show default 2>/dev/null | awk '/default/ {print $3; exit}')"
if [ -n "$gateway" ] && ! grep -q "^${gateway}[[:space:]]" /etc/hosts 2>/dev/null; then
    printf '%s\tdocker-gateway\n' "$gateway" >> /etc/hosts
fi
if [ -f /etc/resolv.conf ] && ! grep -q 'timeout:' /etc/resolv.conf 2>/dev/null; then
    awk '/^options /{print $0" timeout:2 attempts:2"; found=1; next} {print} END{if(!found) print "options timeout:2 attempts:2"}' \
        /etc/resolv.conf > /tmp/resolv.conf.new && cat /tmp/resolv.conf.new > /etc/resolv.conf && rm -f /tmp/resolv.conf.new
fi

# THE SANDBOX'S NIX STORE (bin/environment-nix.mjs): a store kept on /history is bound onto /nix again, since a container's
# mounts do not outlive it, and Nix's config in /etc (the container's own layer) is written again. A workspace that
# declares packages over a store without their profile (moved to another computer, a new volume, a store built for
# another processor) has it rebuilt in the background. A store remembered on its own volume that this container was
# started without is said, never bound over or rebuilt. Skipped, node and all, in a sandbox that never used Nix, and
# never a reason not to start.
if [ -d /history/nix ] || [ -d /nix/var/nix ] || [ -f /history/environment-nix-store.json ] \
    || [ -f /mnt/intentic-main/.intentic/config/nix/packages.nix ] || [ -f /work/.intentic/config/nix/packages.nix ]; then
    /usr/local/bin/environment nix boot || true
fi

# Read with the shell's own words, not a `cat` or a `grep` each: somebody waits for every start of this script, a wake from
# sleep among them, and the sections below ran some twenty such processes, a quarter of its time (2026-12-24).
# A control file's line in `value`, or $2 where it cannot be read.
cgroup_get() { { read -r value < "$1"; } 2>/dev/null || value="${2:-}"; }
# Whether $2 is one of the words of $1, as `grep -w` tells a word.
has_word() { case " $1 " in *[!a-zA-Z0-9_]"$2"[!a-zA-Z0-9_]*) return 0 ;; *) return 1 ;; esac; }

# Persist fatal-error reports on /history so the next boot can diagnose failures after container logs disappear.
# Size V8's heap from this sandbox's cgroup cap, not host memory: use one quarter, clamped to 768 MiB-3 GiB.
# Missing/unlimited cgroups use a bounded fallback; crossing the heap cap yields a report instead of unbounded growth and a kernel victim.
heap_mb=1536
cgroup_get /sys/fs/cgroup/memory.max max
cgroup_max="$value"
# A cap past the engine's own total never binds, so the smaller of the two is what this box has.
engine_kib="$(sed -n 's/^MemTotal: *\([0-9][0-9]*\) kB$/\1/p' /proc/meminfo 2>/dev/null || true)"
if [ "$cgroup_max" != "max" ] && [ -n "$cgroup_max" ] && [ -n "$engine_kib" ] && [ "$engine_kib" -gt 0 ] && [ "$cgroup_max" -gt $((engine_kib * 1024)) ]; then
    cgroup_max=$((engine_kib * 1024))
fi
if [ "$cgroup_max" != "max" ] && [ -n "$cgroup_max" ]; then
    quarter=$((cgroup_max / 1048576 / 4))
    if [ "$quarter" -lt 768 ]; then heap_mb=768
    elif [ "$quarter" -gt 3072 ]; then heap_mb=3072
    else heap_mb="$quarter"
    fi
fi

# THE CGROUP FILESYSTEM, WRITABLE. Docker mounts cgroup2 read-only in any container it does not run privileged: every
# sandbox started from the setup page's Docker Compose file, and an `ic` one without the Docker capability. Everything
# below that writes to it then failed in silence, the memory brake and the daemon's no-swap leaf with it, since root
# passes `[ -w ]` on a read-only mount and only the writes said no. A compose sandbox ran that way for hours with its
# daemon's heap free to swap, and the first visit after a long idle waited minutes for it to fault back in (2026-10-27).
# CAP_SYS_ADMIN, which every sandbox is given, may remount it read-write, and that is only done in a cgroup namespace of
# the container's own (its own cgroup reads as `/`): there nothing written reaches past the limits the engine set on
# it. Under the host's namespace (`--cgroupns=host`) the root is the host's, and it is left alone. A host security profile
# that forbids mounts (AppArmor's docker-default) keeps it read-only; the daemon block below says so.
cgroup_root=/sys/fs/cgroup
cgroup_look() { cgroup_options="$(awk -v root="$cgroup_root" '$2 == root && $3 == "cgroup2" { print $4; exit }' /proc/mounts 2>/dev/null || true)"; }
cgroup_writable() { case ",$cgroup_options," in *,rw,*) return 0 ;; *) return 1 ;; esac; }
cgroup_look
if ! cgroup_writable && [ -n "$cgroup_options" ] && [ "$(sed -n 's/^0:://p' /proc/self/cgroup 2>/dev/null)" = "/" ]; then
    mount -o remount,rw "$cgroup_root" 2>/dev/null || true
    cgroup_look
fi

# memory.high, the kernel's own brake, set below the hard cap so reclaim starts BEFORE the cliff rather than at it.
# `memory.max` is a wall: cross it and something is killed. `memory.high` is throttle-and-reclaim, which spends time
# instead of a process, and it raises PSI early enough that the resource budget (src/workload/resource-budget.ts)
# can see a tight box while it is still only tight. Docker has no flag for this — `--memory-reservation` is
# memory.low, protection rather than a brake — so it is set here, from inside, where cgroup2 is delegated rw.
#
# 90% because the measured peak on a 16 GiB box was 14.45 GiB: the brake engages at the top of normal, not inside it.
# Never overrides a value an operator already set, and every failure is silent — a cgroup that refuses the write
# leaves a sandbox running exactly as it did before, which is the only acceptable outcome for a tuning knob.
# Silent on refusal: stderr leaves before the write, so a file this kernel lacks (io.weight, no iocost) says nothing.
cgroup_set() { { echo "$2" > "$1"; } 2>/dev/null || true; }

memory_high_percent="${INTENTIC_MEMORY_HIGH_PERCENT:-90}"
case "$memory_high_percent" in '' | *[!0-9]*) memory_high_percent=0 ;; esac
if [ "$memory_high_percent" -gt 0 ] && [ "$cgroup_max" != "max" ] && [ -n "$cgroup_max" ]; then
    cgroup_get /sys/fs/cgroup/memory.high max
    if [ "$value" = "max" ]; then
        cgroup_set /sys/fs/cgroup/memory.high $((cgroup_max / 100 * memory_high_percent))
    fi
fi

# The daemon in a cgroup of its own, beside one for everything it starts. On a box short of memory the kernel swaps out
# whatever is idle, and most of the daemon's heap is idle between requests: faulting it back in froze the event loop for
# seconds (in minutes with heavy faulting, a quarter held a freeze over 5 s). `memory.swap.max` 0 keeps it resident, and
# a larger cpu and io weight keeps an agent's build from starving the process every keystroke waits on. netd keeps
# the leaf to itself and the daemon, moving everything else into `workload` (_sandbox/netd, cgroup.blood). Silent on
# refusal, like memory.high above, except where the filesystem itself stays read-only.
cgroup_get "$cgroup_root/cgroup.controllers"
cgroup_controllers="$value"
workload_home="$cgroup_root/workload"
if ! cgroup_writable && has_word "$cgroup_controllers" memory; then
    echo "intentic: $cgroup_root is read-only in this container, so the daemon's heap is not kept out of swap and the first visit after a long idle can wait while it pages back in; run the container privileged, or let it mount (security_opt apparmor=unconfined)" >&2
elif has_word "$cgroup_controllers" memory; then
    # `helpers` beside the two holds what the sandbox itself relies on: the extensions' host, the model translator and filesd,
    # each put there by whoever starts it (workload-class.ts, netd's cgroup.blood). When the workload has used up its memory the
    # kernel ends one of the workload's processes, so a build that fills it, wherever it was started, takes none of these.
    mkdir -p "$cgroup_root/daemon" "$cgroup_root/workload" "$cgroup_root/helpers" 2>/dev/null || true
    # `workload` in two where the host lets a cgroup count processes: `agents` for the commands agents run, `own` for the
    # rest (the owner's terminals and dev servers, the agents' runtimes, sshd, a `docker exec`), so that a command that
    # forks without end fills the first and never the second. A cgroup with children holds no process itself, so
    # everything that would have gone into `workload` goes into `own`: here, and by netd (cgroup.blood). Without the
    # controller (a rootless engine, an old host) it stays the one leaf it was.
    if has_word "$cgroup_controllers" pids && mkdir -p "$cgroup_root/workload/own" "$cgroup_root/workload/agents" 2>/dev/null; then
        workload_home="$cgroup_root/workload/own"
    fi
    # A cgroup whose children get controllers may hold no process itself, so every process here moves to a leaf first.
    # Tried a few times: a process forked between the read and the write (a `docker exec` that lands here, or sshd
    # answering a local-sync connection, while it still started before this) is left in the root, and the kernel refuses
    # every controller with EBUSY while one remains. A sandbox ran a day with its daemon's leaf at the defaults that way
    # (2026-10-13), swapping the daemon's heap.
    # allow(product-polling): three bounded retries against a process forked mid-move, once at container start.
    for attempt in 1 2 3; do
        while read -r pid; do
            cgroup_set "$workload_home/cgroup.procs" "$pid"
        done < "$cgroup_root/cgroup.procs"
        for controller in cpu io pids memory; do
            if has_word "$cgroup_controllers" "$controller"; then
                cgroup_set "$cgroup_root/cgroup.subtree_control" "+$controller"
            fi
        done
        cgroup_get "$cgroup_root/cgroup.subtree_control"
        has_word "$value" memory && break
        sleep 0.2
    done
    cgroup_set "$cgroup_root/daemon/cgroup.procs" $$
    cgroup_set "$cgroup_root/daemon/memory.swap.max" 0
    cgroup_set "$cgroup_root/daemon/cpu.weight" 1000
    cgroup_set "$cgroup_root/daemon/io.weight" "default 1000"
    # The one knob worth a word when it did not take, unlike the tuning above: without it a short box pages the daemon's
    # heap out, and its event loop freezes while it comes back. The daemon checks again once it is up (daemon-cgroup.ts).
    cgroup_get "$cgroup_root/daemon/memory.swap.max"
    if [ "$value" != "0" ]; then
        echo "intentic: the daemon's cgroup is not yet kept out of swap; the daemon tries again once it starts" >&2
    fi

    # THE WORKLOAD LEAF'S BOUNDS (2026-11-05). Everything an agent starts runs in `workload`, and it ran there with no
    # bound of its own: one game client grew to 17.6 GB resident and 33 GB of swap, because the engine silently drops
    # `--memory-swap` and the container's swap had no end. The WSL VM paged for 1 h 48 m, the daemon's event loop froze
    # until netd killed it, and five turns came back interrupted with nothing on file saying why. The leaf now has a
    # wall below the sandbox's cap, leaving the daemon its heap and a margin, and a swap bound short enough that a
    # runaway meets the leaf's own OOM in under a minute, where the kernel kills that one process instead of the
    # machine grinding. `memory.oom.group` 0: the kernel kills the process it scores worst, never every process in the
    # leaf with it (the owner's dev server and every other conversation's build live there too).
    #
    # The formulas are TypeScript's, written again here in shell because nothing of the daemon is running yet: the wall
    # is memory-records.ts's workloadMemoryMax (src/system/resources), the default swap @intentic/sandbox-run's
    # defaultSandboxSwapGib (_shared/sandbox-run/src/index.ts), the one source ic's shape.blood copies too; change the
    # source, change the copies (docker-entrypoint.integration.test.ts holds this one to it). The daemon keeps the same
    # bounds every minute after (daemon-cgroup.ts), which is also how a live reshape by ic reaches the leaf.
    cgroup_get "$cgroup_root/memory.max" max
    workload_cap="$value"
    case "$workload_cap" in '' | *[!0-9]*) workload_cap=max ;; esac
    if [ "$workload_cap" != "max" ]; then
        # workloadMemoryMax: the cap less the daemon's reserve (a quarter of the cap, at most 3.5 GiB), down to a MiB.
        workload_reserve=$((workload_cap / 4))
        [ "$workload_reserve" -gt $((3584 * 1048576)) ] && workload_reserve=$((3584 * 1048576))
        cgroup_set "$cgroup_root/workload/memory.max" $(((workload_cap - workload_reserve) / 1048576 * 1048576))
    fi
    # The swap bound in whole GiB: what ic wrote into the running container on a live reshape, else what it set on the
    # container (SANDBOX_SWAP, `<n>g`), else a quarter of the cap between 1 and 4 (defaultSandboxSwapGib). Never 0: a
    # cgroup with no swap livelocks reclaiming file pages instead of reaching its OOM. With no cap at all, the machine's
    # own memory stands in for it, as it does for the daemon's heap above.
    workload_swap_gib=""
    if [ -f /run/intentic/workload-bounds.json ]; then
        workload_swap_gib="$(sed -n 's/.*"swapGib"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' /run/intentic/workload-bounds.json 2>/dev/null | head -n 1)"
    fi
    case "$workload_swap_gib" in '' | *[!0-9]* | 0) workload_swap_gib="" ;; esac
    if [ -z "$workload_swap_gib" ]; then
        case "${SANDBOX_SWAP:-}" in
            *[0-9]g) workload_swap_gib="${SANDBOX_SWAP%g}" ;;
        esac
        case "$workload_swap_gib" in '' | *[!0-9]* | 0) workload_swap_gib="" ;; esac
    fi
    if [ -z "$workload_swap_gib" ]; then
        workload_cap_gib=0
        if [ "$workload_cap" != "max" ]; then
            workload_cap_gib=$((workload_cap / 1073741824))
        elif [ -n "$engine_kib" ]; then
            workload_cap_gib=$((engine_kib / 1048576))
        fi
        [ "$workload_cap_gib" -lt 1 ] && workload_cap_gib=1
        workload_swap_gib=$(((workload_cap_gib + 3) / 4))
        [ "$workload_swap_gib" -gt 4 ] && workload_swap_gib=4
    fi
    workload_swap_bytes=$((workload_swap_gib * 1073741824))
    cgroup_set "$cgroup_root/workload/memory.swap.max" "$workload_swap_bytes"
    cgroup_set "$cgroup_root/workload/memory.oom.group" 0
    # The helpers' own wall: the same, so that one that runs away is ended for it alone.
    for file in memory.max memory.swap.max; do
        cgroup_get "$cgroup_root/workload/$file" max
        cgroup_set "$cgroup_root/helpers/$file" "$value"
    done
    # The one bound worth a word when it did not take: without it a runaway pages the whole machine to a standstill.
    cgroup_get "$cgroup_root/workload/memory.swap.max"
    if [ "$value" != "$workload_swap_bytes" ]; then
        echo "intentic: the workload cgroup's swap is not yet bounded (${workload_swap_gib} GiB asked); the daemon tries again once it starts" >&2
    fi

    # HOW MANY PROCESSES THE WORKLOAD MAY RUN (2026-12-31). Nothing limited it: an agent's fork loop took every process the
    # container was allowed, and the daemon could not start so much as a tmux. The kernel counts threads, each as one. The
    # numbers and what they were measured against are process-limits.ts's (src/system/resources/limits); this is its
    # formula again, as with the bounds above, and docker-entrypoint.integration.test.ts holds the two together.
    if [ "$workload_home" != "$cgroup_root/workload" ]; then
        cgroup_set "$cgroup_root/workload/cgroup.subtree_control" "+pids"
        cgroup_set "$cgroup_root/workload/cgroup.subtree_control" "+memory"
        # The least of what the container, the machine's pids and its threads allow.
        process_ceiling=""
        for file in "$cgroup_root/pids.max" /proc/sys/kernel/pid_max /proc/sys/kernel/threads-max; do
            cgroup_get "$file"
            case "$value" in '' | *[!0-9]*) continue ;; esac
            if [ -z "$process_ceiling" ] || [ "$value" -lt "$process_ceiling" ]; then process_ceiling="$value"; fi
        done
        process_room=$(($(grep -c '^processor' /proc/cpuinfo 2>/dev/null || true) * 2048))
        [ "$process_room" -lt 8192 ] && process_room=8192
        workload_processes="$process_room"
        engine_processes="$process_room"
        if [ -n "$process_ceiling" ]; then
            [ "$workload_processes" -gt $((process_ceiling / 2)) ] && workload_processes=$((process_ceiling / 2))
            [ "$engine_processes" -gt $((process_ceiling / 4)) ] && engine_processes=$((process_ceiling / 4))
        fi
        cgroup_set "$cgroup_root/workload/pids.max" "$workload_processes"
        cgroup_set "$cgroup_root/workload/agents/pids.max" $((workload_processes * 3 / 4))
        # Containers started in here (the Docker capability) are the engine's own, in a cgroup of its naming beside these.
        mkdir -p "$cgroup_root/docker" 2>/dev/null && cgroup_set "$cgroup_root/docker/pids.max" "$engine_processes"
        # The memory bounds again on each half: a runtime that sizes its heap from its own cgroup (a JVM, .NET) reads the
        # half it runs in, where `max` would tell it the machine's memory. The bound that decides is still the parent's.
        for half in own agents; do
            for file in memory.max memory.swap.max; do
                cgroup_get "$cgroup_root/workload/$file" max
                cgroup_set "$cgroup_root/workload/$half/$file" "$value"
            done
        done
        cgroup_get "$cgroup_root/workload/agents/pids.max"
        if [ "$value" != $((workload_processes * 3 / 4)) ]; then
            echo "intentic: the number of processes agents may run is not yet limited; the daemon tries again once it starts" >&2
        fi
    fi
fi

# SSHD, BESIDE THE REST OF THE START (2026-12-24): nothing the daemon serves waits for it, and only local sync rides it, so
# one that will not start costs that and nothing else. After the leaves are made, and in `workload` from its first step (0
# is the process that writes it): started before them, it was one more process to move, and the one whose forks held the
# root back. Forked twice, so the container's init reaps it: netd takes this shell's place and does not know it.
# /run/sshd may be a fresh tmpfs at runtime, so it is made here rather than relied on from the build layer.
( (
    cgroup_set "$workload_home/cgroup.procs" 0
    { mkdir -p /run/sshd && /usr/sbin/sshd; } || echo "intentic: sshd did not start; local sync stays down until the next start" >&2
) & )

# A DEV SANDBOX'S MANIFESTS, from its checkout. dev-sandbox.sh mounts the checkout's compiled dists over the packages
# baked here, and the checkout itself read-only at /opt/sandbox/dev-checkout (dev-mounts.mjs). A dist built against a
# manifest newer than the image's (a new export subpath, a new workspace package) would crash the daemon on every start,
# and after a sleep every wake is one, so the checkout's own script lays its manifests over the baked ones first. Run
# from the checkout, not baked, so what it heals follows the checkout without a rebuild. Never in the way of a start: a
# failure says so and the daemon starts as it would have.
dev_heal=/opt/sandbox/dev-checkout/_sandbox/sandbox/scripts/dev-heal-manifests.mjs
if [ -f "$dev_heal" ]; then
    node "$dev_heal" || echo "intentic: the dev checkout's manifests could not be laid over the image's (above); starting as built" >&2
fi

# UV_THREADPOOL_SIZE: every fs, dns and zlib call the daemon makes shares libuv's pool, four threads by default, so a
# workspace walk's thousands of stats queue the file a person just opened behind them (measured: a small read's p99
# went from 268 ms at 4 threads to 112 ms at 64). Children inherit it, which costs them idle threads and nothing else.
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-32}"

# MALLOC_ARENA_MAX: glibc gives each thread that mallocs an arena of its own, up to eight per core, and what is freed
# inside one seldom goes back to the system, so the pool above multiplies it. Measured with seven sessions running
# (2026-10-08): the daemon held 17 arenas, 341 MB resident, and the iq engine 50, 218 MB, most of it pushed to swap.
# The JavaScript heap is V8's and untouched by this; what shares the arenas is native work on the pool threads (zlib,
# sqlite, onnxruntime). A Node process gzipping on 32 pool threads held 415 MB at two arenas against 450 MB at the
# default, in the same time within noise. Children inherit it, the same as the pool.
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"

# THE DAEMON'S ALLOCATOR (2026-11-18): jemalloc, preloaded for netd and the daemon alone. glibc gives memory back to
# the system only from the top of its heap, so a peak of native work (zlib, sqlite, sharp, a child's whole output, a
# heap snapshot) stays resident long after it is freed. Measured on rog, a daemon 35 minutes up held 940 MB of glibc
# arena with 84 MB of it in use, and one malloc_trim took it from 1,543 MB resident to 735 MB in 31 ms. The daemon's
# kind of native work on this sandbox's own data (1,500 transcripts unzstd'd and parsed, 24 large `git log -p`, 12,000
# files read and hashed, 150 screenshots through sharp, on 32 pool threads) settled at 243 MB anonymous resident under
# glibc at two arenas, 202 MB with fixed mmap and trim thresholds, and 138 MB under jemalloc with a background purging
# thread and four arenas, in the same time (6.06 s against 6.07 s, medians of three); with a heap snapshot on top,
# 1,743 MB against 481 MB. Without the background thread jemalloc purges only when it next allocates, and an idle
# process kept 308 MB. The daemon takes all three variables off its own environment before it starts anything
# (bootstrap/daemon-env.ts), so no agent's command, runtime or build runs on it. SANDBOX_MALLOC=glibc, an LD_PRELOAD or
# MALLOC_CONF already set, or an image without the library leaves glibc in place.
daemon_allocator=""
for jemalloc in /usr/lib/x86_64-linux-gnu/libjemalloc.so.2 /usr/lib/aarch64-linux-gnu/libjemalloc.so.2; do
    if [ -f "$jemalloc" ]; then
        daemon_allocator="$jemalloc"
        break
    fi
done
if [ -n "$daemon_allocator" ] && [ "${SANDBOX_MALLOC:-jemalloc}" = jemalloc ] && [ -z "${LD_PRELOAD:-}" ] && [ -z "${MALLOC_CONF:-}" ]; then
    export LD_PRELOAD="$daemon_allocator"
    export MALLOC_CONF="background_thread:true,narenas:4"
    export INTENTIC_DAEMON_ALLOCATOR="$daemon_allocator"
fi

# --max-semi-space-size: Node 24 let each isolate's young generation grow to 128 MiB here (two 64 MiB halves), and a
# V8 flag is process-wide, so the daemon's worker threads each get one too. 2026-11-17, the shinobi-society audit,
# measured on a daemon 4 hours up: its own young generation sat at 109-128 MiB resident with about 36 MiB of it live,
# of about 960 MiB in all, and the workspace watcher's thread, listing /work in isolation, held 162 MiB at 64 against
# 113 MiB at 16, in the same time. At 16 scavenges come more often, and each still copies only what survives.
semi_space_mb=16

# A sandbox whose only way out is an HTTP proxy (a company network, the Harbor bench's tasks without internet) is handed
# HTTPS_PROXY, and Claude Code honours it, but Claude Code's model requests go through the daemon's privacy gateway on
# loopback, and Node's own fetch ignores the proxy variables unless NODE_USE_ENV_PROXY says otherwise. 2026-12-02,
# Long-Horizon TB behind an allowlisting proxy: every model request came back 502 "The model provider could not be
# reached (fetch failed)" while Claude Code alone, on the same network, worked. So the daemon is told, and loopback is
# kept off the proxy: the CLI, the gateway and the daemon's own services talk over 127.0.0.1. An explicit
# NODE_USE_ENV_PROXY (0 included) is left as it is.
if [ -n "${HTTPS_PROXY:-}${https_proxy:-}${HTTP_PROXY:-}${http_proxy:-}" ] && [ -z "${NODE_USE_ENV_PROXY:-}" ]; then
    export NODE_USE_ENV_PROXY=1
    no_proxy_list="${NO_PROXY:-${no_proxy:-}}"
    export NO_PROXY="${no_proxy_list:+$no_proxy_list,}localhost,127.0.0.1,::1"
    export no_proxy="$NO_PROXY"
fi

# netd owns every port and the tunnel, and supervises the daemon behind it: a daemon crash is restarted while the
# browser's sockets stay open, and the daemon's own exit 0 (a stop, an idle machine) or 78 still ends the container.
# exec, so netd takes this shell's place and the container's stop signal reaches it, which hands Node its graceful
# shutdown. It is PID 1 itself only where nothing else is (the hosted runner's `init: false`); a local container's
# PID 1 is docker's tini (`--init`), and a Fly machine's is Fly's own init, each forwarding the signal to netd.
#
# Diagnostic reports, in the history volume's logs/: one on a fatal error (the heap run out), and one when netd, about to
# kill a daemon it found stuck, sends SIGUSR2 (netd's evidence.blood; nothing in the daemon handles SIGUSR2 itself). Node
# answers that signal on the event loop, so a loop truly stuck writes nothing, and netd's capture of its threads is the
# evidence then. The boot after reads both (system/boot/restarts) and keeps only the newest reports
# (diagnostic-reports.ts). Without the environment: a report lies on the volume for days, and the daemon's environment
# holds its credentials.
exec /opt/sandbox/netd/intentic-netd -- node --max-old-space-size="$heap_mb" --max-semi-space-size="$semi_space_mb" --report-on-fatalerror --report-on-signal --report-signal=SIGUSR2 --report-exclude-env --report-directory="$HISTORY_ROOT/logs" /opt/sandbox/dist/main.js
