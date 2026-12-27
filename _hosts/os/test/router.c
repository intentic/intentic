/* A router that gets stuck, for system.py: router <device> <last number of its address> <folder>
 *
 * Answers for 192.168.77.<n> on the device, to ARP and to echo requests. While <folder>/bunched is there it lets its answers
 * to echoes go only once a second, and while <folder>/silent is there it keeps them. A machine that joins again asks for an
 * address, and that sets it right, as it did the real one: both files go. */
#include <arpa/inet.h>
#include <net/if.h>
#include <linux/if_ether.h>
#include <linux/if_packet.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { MOST = 256 };
static struct { unsigned char bytes[1600]; int size; struct sockaddr_ll to; } kept[MOST];

static long ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000L + t.tv_nsec / 1000000;
}

int main(int argc, char **argv) {
  if (argc != 4 || chdir(argv[3])) return 2;
  int s = socket(AF_PACKET, SOCK_DGRAM, htons(ETH_P_ALL));
  struct ifreq r = {0};
  strncpy(r.ifr_name, argv[1], IFNAMSIZ - 1);
  if (s < 0 || ioctl(s, SIOCGIFINDEX, &r)) return 1;
  struct sockaddr_ll on = {.sll_family = AF_PACKET, .sll_protocol = htons(ETH_P_ALL), .sll_ifindex = r.ifr_ifindex};
  if (ioctl(s, SIOCGIFHWADDR, &r) || bind(s, (void *)&on, sizeof on)) return 1;
  unsigned char me[4] = {192, 168, 77, atoi(argv[2])};
  int waiting = 0;
  for (long release = ms() + 1000;;) {
    struct pollfd p = {s, POLLIN, 0};
    poll(&p, 1, 10);
    int bunched = !access("bunched", F_OK), silent = !access("silent", F_OK);
    if (ms() >= release || !bunched) {
      for (int i = 0; i < waiting; i++) sendto(s, kept[i].bytes, kept[i].size, 0, (void *)&kept[i].to, sizeof kept[i].to);
      waiting = 0;
      while (ms() >= release) release += 1000;
    }
    if (!(p.revents & POLLIN)) continue;
    unsigned char b[1600];
    struct sockaddr_ll from;
    socklen_t length = sizeof from;
    int n = recvfrom(s, b, sizeof b, 0, (void *)&from, &length);
    if (from.sll_pkttype == PACKET_OUTGOING) continue;
    if (from.sll_protocol == htons(ETH_P_ARP) && n >= 28 && b[7] == 1 && !memcmp(b + 24, me, 4)) {
      b[7] = 2;
      memcpy(b + 18, b + 8, 10);
      memcpy(b + 8, r.ifr_hwaddr.sa_data, 6);
      memcpy(b + 14, me, 4);
      sendto(s, b, 28, 0, (void *)&from, sizeof from);
      continue;
    }
    int head = (b[0] & 15) * 4;
    if (from.sll_protocol != htons(ETH_P_IP) || n < head + 8) continue;
    if (b[9] == 17 && b[head + 3] == 67) {
      unlink("bunched");
      unlink("silent");
    }
    if (b[9] != 1 || b[head] != 8 || memcmp(b + 16, me, 4) || silent) continue;
    /* An answer is its question with the addresses the other way round; the sum over the packet stays, the echo's grows by 8. */
    memcpy(b + 16, b + 12, 4);
    memcpy(b + 12, me, 4);
    b[head] = 0;
    int sum = (b[head + 2] << 8 | b[head + 3]) + 0x800;
    sum = (sum & 0xffff) + (sum >> 16);
    b[head + 2] = sum >> 8;
    b[head + 3] = sum;
    if (bunched && waiting < MOST) {
      memcpy(kept[waiting].bytes, b, n);
      kept[waiting].size = n;
      kept[waiting++].to = from;
    } else if (!bunched) {
      sendto(s, b, n, 0, (void *)&from, sizeof from);
    }
  }
}
