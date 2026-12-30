// 纯 JS PBKDF2-HMAC-SHA256（Workers 的 WebCrypto / node:crypto 限制迭代 ≤ 100000，存量哈希是 310000）。
const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const W = new Uint32Array(64);
function compress(st, w16) { // st: Uint32Array(8) in/out, w16: 16 words
  for (let i = 0; i < 16; i++) W[i] = w16[i];
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let a = st[0], b = st[1], c = st[2], d = st[3], e = st[4], f = st[5], g = st[6], h = st[7];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  st[0] = (st[0] + a) | 0; st[1] = (st[1] + b) | 0; st[2] = (st[2] + c) | 0; st[3] = (st[3] + d) | 0;
  st[4] = (st[4] + e) | 0; st[5] = (st[5] + f) | 0; st[6] = (st[6] + g) | 0; st[7] = (st[7] + h) | 0;
}
const IV = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
function sha256Bytes(bytes) {
  const st = new Uint32Array(IV); const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6; const buf = new Uint8Array(total); buf.set(bytes); buf[len] = 0x80;
  const bits = len * 8; const dv = new DataView(buf.buffer);
  dv.setUint32(total - 4, bits >>> 0); dv.setUint32(total - 8, Math.floor(bits / 2 ** 32));
  const w = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) { for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4); compress(st, w); }
  const out = new Uint8Array(32); const o = new DataView(out.buffer); for (let i = 0; i < 8; i++) o.setUint32(i * 4, st[i]); return out;
}
function padState(key, pad) {
  const block = new Uint8Array(64); block.set(key);
  for (let i = 0; i < 64; i++) block[i] ^= pad;
  const st = new Uint32Array(IV); const dv = new DataView(block.buffer); const w = new Uint32Array(16);
  for (let i = 0; i < 16; i++) w[i] = dv.getUint32(i * 4); compress(st, w); return st;
}
export function pbkdf2Sha256(password, salt, iterations, keylen) {
  let key = typeof password === 'string' ? new TextEncoder().encode(password) : new Uint8Array(password);
  if (key.length > 64) key = sha256Bytes(key);
  const saltB = new Uint8Array(salt);
  const ist = padState(key, 0x36), ost = padState(key, 0x5c);
  const hmacFull = (msg) => { // general HMAC for first round
    const inner = new Uint8Array(64 + msg.length); const ib = new Uint8Array(64); ib.set(key); for (let i = 0; i < 64; i++) ib[i] ^= 0x36; inner.set(ib); inner.set(msg, 64);
    const ih = sha256Bytes(inner); const ob = new Uint8Array(96); const okb = new Uint8Array(64); okb.set(key); for (let i = 0; i < 64; i++) okb[i] ^= 0x5c; ob.set(okb); ob.set(ih, 64); return sha256Bytes(ob);
  };
  const out = new Uint8Array(Math.ceil(keylen / 32) * 32);
  const w = new Uint32Array(16); const st = new Uint32Array(8);
  for (let block = 1; block * 32 - 32 < keylen; block++) {
    const msg = new Uint8Array(saltB.length + 4); msg.set(saltB); new DataView(msg.buffer).setUint32(saltB.length, block);
    const u1 = hmacFull(msg); const uw = new Uint32Array(8); const dv = new DataView(u1.buffer);
    for (let i = 0; i < 8; i++) uw[i] = dv.getUint32(i * 4);
    const acc = new Uint32Array(uw);
    for (let it = 1; it < iterations; it++) {
      // inner: ist + (U as 32 bytes + padding for 96-byte msg)
      for (let i = 0; i < 8; i++) w[i] = uw[i];
      w[8] = 0x80000000; for (let i = 9; i < 15; i++) w[i] = 0; w[15] = (64 + 32) * 8;
      st.set(ist); compress(st, w);
      for (let i = 0; i < 8; i++) w[i] = st[i];
      st.set(ost); compress(st, w);
      for (let i = 0; i < 8; i++) { uw[i] = st[i]; acc[i] ^= st[i]; }
    }
    const odv = new DataView(out.buffer); for (let i = 0; i < 8; i++) odv.setUint32((block - 1) * 32 + i * 4, acc[i]);
  }
  return out.slice(0, keylen);
}
