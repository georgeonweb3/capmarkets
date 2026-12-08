// pow-mine.c — ed25519 keypair grinder for the Solana devnet
// proof-of-work faucet (program PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL).
// Prints "<seed-hex> <pubkey> <prefix-len>" per keypair whose base58
// pubkey starts with at least <difficulty> 'A' characters.
// Usage: pow-mine <difficulty> <count|0=infinite>
// Build: gcc -O3 -o pow-mine pow-mine.c /usr/lib/x86_64-linux-gnu/libsodium.so.23
// Mined seeds are throwaway claim signers; they hold no funds.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <fcntl.h>
int crypto_sign_seed_keypair(unsigned char *pk, unsigned char *sk, const unsigned char *seed);
static const char B58[] = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
static int b58enc(const unsigned char *in, char *out) {
  int zeros = 0; while (zeros < 32 && in[zeros] == 0) zeros++;
  unsigned char buf[64]; int buflen = 0;
  for (int i = zeros; i < 32; i++) {
    int carry = in[i];
    for (int j = 0; j < buflen; j++) { carry += buf[j] << 8; buf[j] = carry % 58; carry /= 58; }
    while (carry) { buf[buflen++] = carry % 58; carry /= 58; }
  }
  int o = 0; for (int i = 0; i < zeros; i++) out[o++] = '1';
  for (int i = buflen - 1; i >= 0; i--) out[o++] = B58[buf[i]];
  out[o] = 0; return o;
}
int main(int argc, char **argv) {
  int difficulty = argc > 1 ? atoi(argv[1]) : 3;
  long want = argc > 2 ? atol(argv[2]) : 0;
  int fd = open("/dev/urandom", O_RDONLY);
  if (fd < 0) { perror("urandom"); return 1; }
  unsigned char seed[32], pk[32], sk[64];
  char enc[64]; long found = 0;
  unsigned char rbuf[32 * 4096]; int rpos = (int)sizeof(rbuf);
  while (want == 0 || found < want) {
    if (rpos + 32 > (int)sizeof(rbuf)) {
      if (read(fd, rbuf, sizeof(rbuf)) != (ssize_t)sizeof(rbuf)) { perror("read"); return 1; }
      rpos = 0;
    }
    memcpy(seed, rbuf + rpos, 32); rpos += 32;
    crypto_sign_seed_keypair(pk, sk, seed);
    unsigned char b0 = pk[0];
    // First base58 char 'A' only occurs for these first-byte ranges.
    if (!((b0 >= 130 && b0 <= 155) || b0 == 2 || b0 == 3)) continue;
    b58enc(pk, enc);
    int pre = 0; while (enc[pre] == 'A') pre++;
    if (pre >= difficulty) {
      for (int i = 0; i < 32; i++) printf("%02x", seed[i]);
      printf(" %s %d\n", enc, pre); fflush(stdout); found++;
    }
  }
  return 0;
}
