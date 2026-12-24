// Batches of datagrams on a UDP socket the caller opened: many a call, equal ones joined by the kernel, each with the
// address it came to and its congestion mark.
#include <errno.h>
#include <netinet/in.h>
#include <netinet/ip.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>

#include "internal.h"

enum { BATCH = 32, SOL_UDP_LEVEL = 17, SEGMENT = 103, JOIN = 104 };  // UDP_SEGMENT and UDP_GRO, younger than some headers

static int set(int fd, int level, int name, int value) { return setsockopt(fd, level, name, &value, sizeof value) == 0; }

int32_t itq_udp_prepare(int32_t fd, uint32_t buffer_bytes) {
  struct sockaddr_storage own;
  socklen_t own_len = sizeof own;
  int features = 0, value = 0;
  socklen_t value_len = sizeof value;
  if (getsockname(fd, (struct sockaddr *)&own, &own_len) != 0) return ITQ_BAD_ARGUMENT;
  // Packets are never fragmented: the transport finds the path's size itself.
  if (own.ss_family == AF_INET6) {
    features |= ITQ_UDP_V6;
    set(fd, IPPROTO_IPV6, IPV6_RECVPKTINFO, 1);
    set(fd, IPPROTO_IPV6, IPV6_RECVTCLASS, 1);
    set(fd, IPPROTO_IPV6, IPV6_MTU_DISCOVER, IPV6_PMTUDISC_PROBE);
  }
  set(fd, IPPROTO_IP, IP_PKTINFO, 1);
  set(fd, IPPROTO_IP, IP_RECVTOS, 1);
  set(fd, IPPROTO_IP, IP_MTU_DISCOVER, IP_PMTUDISC_PROBE);
  if (buffer_bytes > 0 && buffer_bytes <= INT32_MAX) {
    set(fd, SOL_SOCKET, SO_RCVBUF, (int)buffer_bytes);
    set(fd, SOL_SOCKET, SO_SNDBUF, (int)buffer_bytes);
  }
  if (getsockopt(fd, SOL_UDP_LEVEL, SEGMENT, &value, &value_len) == 0) features |= ITQ_UDP_SEGMENTS;
  if (set(fd, SOL_UDP_LEVEL, JOIN, 1)) features |= ITQ_UDP_JOINS;
  return features;
}

int32_t itq_udp_receive(int32_t fd, uint8_t *buffer, size_t buffer_len, itq_batch *batch, size_t batch_len) {
  struct mmsghdr messages[BATCH];
  struct iovec pieces[BATCH];
  struct sockaddr_storage from[BATCH];
  _Alignas(struct cmsghdr) uint8_t control[BATCH][128];
  if (batch_len > BATCH) batch_len = BATCH;
  size_t each = batch_len == 0 ? 0 : buffer_len / batch_len;
  if (each > 65536) each = 65536;
  if (each < NGTCP2_MAX_UDP_PAYLOAD_SIZE) return ITQ_BAD_ARGUMENT;
  memset(messages, 0, sizeof messages[0] * batch_len);
  for (size_t i = 0; i < batch_len; i++) {
    pieces[i] = (struct iovec){.iov_base = buffer + i * each, .iov_len = each};
    messages[i].msg_hdr = (struct msghdr){.msg_name = &from[i],
                                          .msg_namelen = sizeof from[i],
                                          .msg_iov = &pieces[i],
                                          .msg_iovlen = 1,
                                          .msg_control = control[i],
                                          .msg_controllen = sizeof control[i]};
  }
  int got;
  do got = recvmmsg(fd, messages, (unsigned)batch_len, MSG_DONTWAIT, NULL);
  while (got < 0 && errno == EINTR);
  // Any other error is an earlier datagram's, told late.
  if (got < 0) return errno == EAGAIN || errno == EWOULDBLOCK ? ITQ_BLOCKED : 0;
  int kept = 0;
  for (int i = 0; i < got; i++) {
    struct msghdr *m = &messages[i].msg_hdr;
    if ((m->msg_flags & MSG_TRUNC) != 0 || messages[i].msg_len == 0) continue;
    itq_batch *b = &batch[kept];
    memset(b, 0, sizeof *b);
    b->offset = (uint32_t)((size_t)i * each);
    b->len = b->segment = messages[i].msg_len;
    itq_from_sockaddr((struct sockaddr *)&from[i], &b->remote);
    if (b->remote.family == 0 || b->remote.port == 0) continue;
    for (struct cmsghdr *c = CMSG_FIRSTHDR(m); c != NULL; c = CMSG_NXTHDR(m, c)) {
      if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_PKTINFO) {
        struct in_pktinfo info;
        memcpy(&info, CMSG_DATA(c), sizeof info);
        b->local.family = 4;
        memcpy(b->local.ip, &info.ipi_addr, 4);
      } else if (c->cmsg_level == IPPROTO_IPV6 && c->cmsg_type == IPV6_PKTINFO) {
        struct in6_pktinfo info;
        struct sockaddr_in6 to = {.sin6_family = AF_INET6};
        memcpy(&info, CMSG_DATA(c), sizeof info);
        to.sin6_addr = info.ipi6_addr;
        itq_from_sockaddr((struct sockaddr *)&to, &b->local);
      } else if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_TOS) {
        b->remote.ecn = *CMSG_DATA(c) & 3;
      } else if (c->cmsg_level == IPPROTO_IPV6 && c->cmsg_type == IPV6_TCLASS) {
        int class;
        memcpy(&class, CMSG_DATA(c), sizeof class);
        b->remote.ecn = (uint8_t)(class & 3);
      } else if (c->cmsg_level == SOL_UDP_LEVEL && c->cmsg_type == JOIN) {
        int size;
        memcpy(&size, CMSG_DATA(c), sizeof size);
        if (size > 0) b->segment = (uint32_t)size;
      }
    }
    kept++;
  }
  return kept;
}

static void add(struct msghdr *m, int level, int type, const void *data, size_t len) {
  struct cmsghdr *c = (struct cmsghdr *)(void *)((uint8_t *)m->msg_control + m->msg_controllen);
  memset(c, 0, CMSG_SPACE(len));
  c->cmsg_level = level;
  c->cmsg_type = type;
  c->cmsg_len = CMSG_LEN(len);
  memcpy(CMSG_DATA(c), data, len);
  m->msg_controllen += CMSG_SPACE(len);
}

// Fills one message; an IPv4 address on an IPv6 socket goes in its mapped form.
static int message(const itq_batch *b, int v6, int cut, struct msghdr *m, ngtcp2_sockaddr_union *to) {
  static const uint8_t MAPPED[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
  itq_addr remote = b->remote, local = b->local;
  ngtcp2_socklen len;
  if (v6 && remote.family == 4) {
    memcpy(remote.ip + 12, b->remote.ip, 4);
    memcpy(remote.ip, MAPPED, 12);
    remote.family = 6;
  }
  if (!itq_to_sockaddr(&remote, to, &len)) return 0;
  m->msg_name = to;
  m->msg_namelen = len;
  int ecn = b->remote.ecn & 3, mapped = v6 && b->remote.family == 4;
  if (ecn != 0 && remote.family == 6 && !mapped) add(m, IPPROTO_IPV6, IPV6_TCLASS, &ecn, sizeof ecn);
  else if (ecn != 0) add(m, IPPROTO_IP, IP_TOS, &ecn, sizeof ecn);
  static const uint8_t ANY[16] = {0};
  if (local.family == 4 && b->remote.family == 4 && memcmp(local.ip, ANY, 4) != 0) {
    struct in_pktinfo info = {0};
    memcpy(&info.ipi_spec_dst, local.ip, 4);
    add(m, IPPROTO_IP, IP_PKTINFO, &info, sizeof info);
  } else if (local.family == 6 && b->remote.family == 6 && memcmp(local.ip, ANY, 16) != 0) {
    struct in6_pktinfo info = {0};
    memcpy(&info.ipi6_addr, local.ip, 16);
    info.ipi6_ifindex = local.scope;
    add(m, IPPROTO_IPV6, IPV6_PKTINFO, &info, sizeof info);
  }
  if (cut) {
    uint16_t size = (uint16_t)b->segment;
    add(m, SOL_UDP_LEVEL, SEGMENT, &size, sizeof size);
  }
  return 1;
}

// One entry, a datagram at a time. 0 when the socket is full before all of it left: the transport sends the rest again.
static int one_by_one(int fd, const uint8_t *data, const itq_batch *b, int v6) {
  for (size_t at = 0; at < b->len; at += b->segment) {
    ngtcp2_sockaddr_union to;
    _Alignas(struct cmsghdr) uint8_t control[128];
    size_t len = b->len - at < b->segment ? b->len - at : b->segment;
    struct iovec piece = {.iov_base = (void *)(uintptr_t)(data + at), .iov_len = len};
    struct msghdr m = {.msg_iov = &piece, .msg_iovlen = 1, .msg_control = control};
    if (!message(b, v6, 0, &m, &to)) return 1;
    ssize_t sent;
    do sent = sendmsg(fd, &m, MSG_DONTWAIT);
    while (sent < 0 && errno == EINTR);
    if (sent < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return at > 0;
  }
  return 1;
}

int32_t itq_udp_send(int32_t fd, const uint8_t *buffer, size_t buffer_len, const itq_batch *batch, size_t batch_len,
                     uint32_t *features) {
  int v6 = (*features & ITQ_UDP_V6) != 0;
  size_t done = 0;
  for (size_t i = 0; i < batch_len; i++) {
    if (batch[i].segment == 0 || batch[i].offset > buffer_len || batch[i].len > buffer_len - batch[i].offset) {
      return ITQ_BAD_ARGUMENT;
    }
  }
  while (done < batch_len) {
    if ((*features & ITQ_UDP_SEGMENTS) == 0) {
      if (!one_by_one(fd, buffer + batch[done].offset, &batch[done], v6)) return (int32_t)done;
      done++;
      continue;
    }
    struct mmsghdr messages[BATCH];
    struct iovec pieces[BATCH];
    ngtcp2_sockaddr_union to[BATCH];
    _Alignas(struct cmsghdr) uint8_t control[BATCH][128];
    size_t count = batch_len - done < BATCH ? batch_len - done : BATCH;
    memset(messages, 0, sizeof messages[0] * count);
    for (size_t i = 0; i < count; i++) {
      const itq_batch *b = &batch[done + i];
      pieces[i] = (struct iovec){.iov_base = (void *)(uintptr_t)(buffer + b->offset), .iov_len = b->len};
      messages[i].msg_hdr = (struct msghdr){.msg_iov = &pieces[i], .msg_iovlen = 1, .msg_control = control[i]};
      if (!message(b, v6, b->len > b->segment, &messages[i].msg_hdr, &to[i])) return ITQ_BAD_ARGUMENT;
    }
    int sent;
    do sent = sendmmsg(fd, messages, (unsigned)count, MSG_DONTWAIT);
    while (sent < 0 && errno == EINTR);
    if (sent > 0) {
      done += (size_t)sent;
    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    } else {
      // Refused as a whole: by an interface that cannot cut it up, or by a network that cannot be reached.
      if (batch[done].len > batch[done].segment && (errno == EIO || errno == EINVAL)) *features &= ~1u;
      if (!one_by_one(fd, buffer + batch[done].offset, &batch[done], v6)) break;
      done++;
    }
  }
  return (int32_t)done;
}
