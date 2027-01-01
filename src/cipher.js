import { createCipheriv, createDecipheriv } from 'node:crypto';

const TAG = 16;
const AES = 'aead_aes256_gcm_rtpsize';
const XCHACHA = 'aead_xchacha20_poly1305_rtpsize';
export const MODES = [AES, XCHACHA];

export function hchacha(key, nonce) {
	const s = new Uint32Array(16);
	s.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
	for (let i = 0; i < 8; i++) s[4 + i] = key.readUInt32LE(i * 4);
	for (let i = 0; i < 4; i++) s[12 + i] = nonce.readUInt32LE(i * 4);
	const turn = (n, by) => (n << by) | (n >>> (32 - by));
	const quarter = (a, b, c, d) => {
		for (const [x, y] of [[16, 12], [8, 7]]) {
			s[a] += s[b];
			s[d] = turn(s[d] ^ s[a], x);
			s[c] += s[d];
			s[b] = turn(s[b] ^ s[c], y);
		}
	};
	for (let i = 0; i < 10; i++) {
		for (let j = 0; j < 4; j++) quarter(j, 4 + j, 8 + j, 12 + j);
		for (let j = 0; j < 4; j++) quarter(j, 4 + ((j + 1) % 4), 8 + ((j + 2) % 4), 12 + ((j + 3) % 4));
	}
	const out = Buffer.alloc(32);
	[0, 1, 2, 3, 12, 13, 14, 15].forEach((n, i) => out.writeUInt32LE(s[n], i * 4));
	return out;
}

function setup(mode, key, counter) {
	if (mode === AES) {
		const nonce = Buffer.alloc(12);
		counter.copy(nonce);
		return ['aes-256-gcm', key, nonce];
	}
	const nonce = Buffer.alloc(24);
	counter.copy(nonce);
	return ['chacha20-poly1305', hchacha(key, nonce), Buffer.concat([Buffer.alloc(4), nonce.subarray(16)])];
}

export function seal(mode, key, count, header, data) {
	const counter = Buffer.alloc(4);
	counter.writeUInt32BE(count);
	const c = createCipheriv(...setup(mode, key, counter), { authTagLength: TAG });
	c.setAAD(header);
	const body = Buffer.concat([c.update(data), c.final()]);
	return Buffer.concat([header, body, c.getAuthTag(), counter]);
}

export function unseal(mode, key, packet, headerSize) {
	const end = packet.length - 4;
	if (end - TAG < headerSize) throw new Error('short packet');
	const d = createDecipheriv(...setup(mode, key, packet.subarray(end)), { authTagLength: TAG });
	d.setAAD(packet.subarray(0, headerSize));
	d.setAuthTag(packet.subarray(end - TAG, end));
	return Buffer.concat([d.update(packet.subarray(headerSize, end - TAG)), d.final()]);
}
