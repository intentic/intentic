# The Harbor bench's egress proxy (harbor-bench.ts): the only way out of the `harbor-egress` network, an internal docker
# network the bridged arms' agent containers join for a task whose environment has no internet. Harbor's own Claude Code
# in such a task reaches the model's API and nothing else (its network policy allowlists the inference host), so the
# bridged agents get the same: CONNECT to api.anthropic.com:443, every other destination refused and logged (squid runs
# as its own user, which cannot write the container's stdout, so the log is /var/log/squid/access.log).
FROM debian:trixie@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends squid && rm -rf /var/lib/apt/lists/*
RUN printf '%s\n' \
    'http_port 3128' \
    'acl inference dstdomain api.anthropic.com' \
    'acl tls port 443' \
    'acl CONNECT method CONNECT' \
    'http_access deny CONNECT !tls' \
    'http_access allow inference' \
    'http_access deny all' \
    'cache deny all' \
    'access_log /var/log/squid/access.log' \
    'cache_log /var/log/squid/cache.log' \
    'max_filedescriptors 1024' \
    'pid_filename none' \
    'shutdown_lifetime 1 seconds' \
    > /etc/squid/squid.conf
EXPOSE 3128
CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
