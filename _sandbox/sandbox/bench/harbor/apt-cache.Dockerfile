# The Harbor bench's apt cache (harbor-bench.ts): Ubuntu's archive and security hosts refuse connections from some
# networks for minutes at a time, which fails a verifier's `apt-get install curl` for any agent. Every arm's task
# commands and every verifier get http_proxy pointing here, so plain-HTTP apt traffic is served from kernel.org's mirror
# (Canonical's own as the fallback) and cached. Most tools send https direct; the few that send it through http_proxy
# too (Claude Code's installer) are tunnelled through untouched (PassThroughPattern).
FROM debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends apt-cacher-ng && rm -rf /var/lib/apt/lists/*
RUN printf 'http://mirrors.edge.kernel.org/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n' > /etc/apt-cacher-ng/backends_ubuntu \
 && printf 'NetworkTimeout: 30\nConnectProto: v4\nRemap-ubusec: security.ubuntu.com/ubuntu ; file:backends_ubuntu\nPassThroughPattern: .*\n' >> /etc/apt-cacher-ng/acng.conf
EXPOSE 3142
CMD ["/usr/sbin/apt-cacher-ng", "-c", "/etc/apt-cacher-ng", "ForeGround=1"]
