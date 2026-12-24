// The ciphers SRTP packets are sealed with, and the HMAC of STUN: AES-GCM (RFC 7714), AES in counter mode and HMAC-SHA1
// (RFC 3711). Each keeps its key schedule, since every packet of a stream has the same key. The layout of a packet, its
// nonce and the derivation of the keys are the caller's.
//
// A handle is a pointer in a uint64_t; 0 is a key of a wrong length, or no memory. A cipher works in the buffer it is given.
#ifndef INTENTIC_AWSLC_SRTP_H
#define INTENTIC_AWSLC_SRTP_H

#include <stddef.h>
#include <stdint.h>

// A key of 16 or 32 bytes.
uint64_t itc_gcm_new(const uint8_t *key, size_t key_len);
void itc_gcm_free(uint64_t gcm);
// `buffer` ends in 16 bytes for the tag; the nonce has 12.
int32_t itc_gcm_seal(uint64_t gcm, const uint8_t *nonce, size_t nonce_len, const uint8_t *aad, size_t aad_len,
                     uint8_t *buffer, size_t buffer_len);
// 0 leaves nothing readable in `buffer`.
int32_t itc_gcm_open(uint64_t gcm, const uint8_t *nonce, size_t nonce_len, const uint8_t *aad, size_t aad_len,
                     uint8_t *buffer, size_t buffer_len);

// A key of 16 or 32 bytes.
uint64_t itc_ctr_new(const uint8_t *key, size_t key_len);
void itc_ctr_free(uint64_t ctr);
// `counter` is the first block of 16 bytes. The same call encrypts and decrypts.
int32_t itc_ctr_apply(uint64_t ctr, const uint8_t *counter, size_t counter_len, uint8_t *buffer, size_t buffer_len);

uint64_t itc_hmac_sha1_new(const uint8_t *key, size_t key_len);
void itc_hmac_sha1_free(uint64_t hmac);
// The HMAC of `head` and `tail` together, 20 bytes.
int32_t itc_hmac_sha1_of(uint64_t hmac, const uint8_t *head, size_t head_len, const uint8_t *tail, size_t tail_len,
                         uint8_t *out, size_t out_len);

#endif
