// DTLS 1.2 for WebRTC over AWS-LC's libssl: one session per peer, with a key and a certificate made for it, that shows
// who it is by the certificate's SHA-256 and gives SRTP its keys (RFC 5764).
//
// A session touches no socket and reads no clock. Datagrams go in with `feed` and come out with `next`, and times are
// nanoseconds of whatever clock the caller keeps. A handle is a pointer in a uint64_t and belongs to one thread at a time.
#ifndef INTENTIC_AWSLC_DTLS_H
#define INTENTIC_AWSLC_DTLS_H

#include <stddef.h>
#include <stdint.h>

// 0 without memory or randomness. Datagrams of the handshake are kept to `mtu` bytes.
uint64_t itc_dtls_new(uint32_t mtu);
void itc_dtls_free(uint64_t session);
// SHA-256 of our certificate, 32 bytes.
int32_t itc_dtls_fingerprint(uint64_t session, uint8_t *out, size_t out_len);
// Takes a side of the handshake, once. `expected` is the SHA-256 the peer's certificate must have.
int32_t itc_dtls_start(uint64_t session, int32_t client, const uint8_t *expected, size_t expected_len);
// Every call below reads the time from here.
void itc_dtls_clock(uint64_t session, uint64_t now);
// Takes one datagram; one it still held is dropped. 0 for one longer than any DTLS record.
int32_t itc_dtls_feed(uint64_t session, const uint8_t *datagram, size_t datagram_len);
// 1 once the handshake is done, 0 while it goes on, -1 when the session failed.
int32_t itc_dtls_step(uint64_t session);
// One record's plaintext. 0 with `got` 0 when there is no more, -1 when the session failed, -2 after the peer's goodbye.
int32_t itc_dtls_read(uint64_t session, uint8_t *out, size_t out_len, uint64_t *got);
// Seals one record into one datagram. 0 when it did not.
int32_t itc_dtls_write(uint64_t session, const uint8_t *plain, size_t plain_len);
// The next datagram to send: its length, and the datagram when `out_len` is enough. 0 is none.
uint64_t itc_dtls_next(uint64_t session, uint8_t *out, size_t out_len);
// How long until `expire` is due. 0 when nothing waits for a time.
int32_t itc_dtls_wait(uint64_t session, uint64_t *nanoseconds);
// Sends the last flight again when it is due. -1 when that was tried too often.
int32_t itc_dtls_expire(uint64_t session);
int32_t itc_dtls_goodbye(uint64_t session);
// The SRTP profile both ends chose (RFC 5764, 4.1.2; RFC 7714, 14.2), 0 for none.
uint16_t itc_dtls_srtp_profile(uint64_t session);
int32_t itc_dtls_srtp_keys(uint64_t session, uint8_t *out, size_t out_len);
// Why the session failed: the length of the text, cut to `out_len`.
uint64_t itc_dtls_fault(uint64_t session, uint8_t *out, size_t out_len);

#endif
