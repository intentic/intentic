# The Harbor bench's apt cache (harbor-bench.ts): Ubuntu's archive and security hosts refuse connections from some
# networks for minutes at a time, which fails a verifier's `apt-get install curl` for any agent. Every arm's task
# commands and every verifier get http_proxy pointing here, so plain-HTTP apt traffic is served from kernel.org's mirror
# (Canonical's own as the fallback) and cached. Most tools send https direct; the few that send it through http_proxy
# too (Claude Code's installer) are tunnelled through untouched (PassThroughPattern).
#
# Debian 11's security updates left deb.debian.org for archive.debian.org when its LTS ended, but its indexes stayed: an
# image on bullseye still lists those packages, and each answered 404, so a verifier's `apt-get install curl` failed
# and its tests never ran, for every agent (TB 2.1's qemu-startup, 2026-12-15). apt-cacher-ng tries its next backend
# only when one cannot be reached, never on a 404, so Debian's security suites go through nginx on the container's own
# loopback (apt-cache-nginx.conf), which asks deb.debian.org and, where it has no such file, archive.debian.org.
FROM debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends apt-cacher-ng nginx && rm -rf /var/lib/apt/lists/*
COPY apt-cache-nginx.conf /etc/nginx/nginx.conf
RUN printf 'http://mirrors.edge.kernel.org/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n' > /etc/apt-cacher-ng/backends_ubuntu \
 && printf 'http://127.0.0.1:8080/debian-security/\n' > /etc/apt-cacher-ng/backends_debian_security \
 && printf 'NetworkTimeout: 30\nConnectProto: v4\nRemap-ubusec: security.ubuntu.com/ubuntu ; file:backends_ubuntu\nPassThroughPattern: .*\n' >> /etc/apt-cacher-ng/acng.conf \
 && sed -i -E 's|^(Remap-secdeb:[^;]*;).*$|\1 file:backends_debian_security|' /etc/apt-cacher-ng/acng.conf \
 && grep -q '^Remap-secdeb:.*; file:backends_debian_security$' /etc/apt-cacher-ng/acng.conf \
 && nginx -t
EXPOSE 3142
CMD ["sh", "-c", "nginx && exec /usr/sbin/apt-cacher-ng -c /etc/apt-cacher-ng ForeGround=1"]
