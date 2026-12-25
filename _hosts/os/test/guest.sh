#!/usr/bin/busybox sh
# The far end of vm.py, in an image made with OS_HARNESS=1 and in no other: a root shell on a virtio port.
b=/usr/bin/busybox
$b mkdir -p /tmp/bin && $b --install -s /tmp/bin
export PATH=/usr/bin:/tmp/bin HOME=/tmp TERM=dumb
# The same on a real PC, by way of a stick.
[ ! -e /usr/lib/os/harness/on-a-pc.sh ] || bash /usr/lib/os/harness/on-a-pc.sh &
while :; do
    for p in /sys/class/virtio-ports/*; do
        [ "$(cat "$p/name" 2> /dev/null)" = harness ] || continue
        # Opened once: the port refuses a second time. It speaks first, since firmware reads what comes before.
        (echo '<<here>>'; exec sh) <> "/dev/${p##*/}" >&0 2>&1
    done
    sleep 0.05
done
