import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import http from 'node:http';
import { createRequire } from 'node:module';
import { seal, unseal } from '../src/cipher.js';
import { Frames, join, pack } from '../src/h264.js';

const { DAVESession, OpusEncoder, OpusDecoder } = { ...createRequire(import.meta.url)('audify'), ...createRequire(import.meta.url)('@snazzah/davey') };
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) => Buffer.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
const u64 = (n) => {
	const b = Buffer.alloc(8);
	b.writeBigUInt64BE(BigInt(n));
	return b;
};
const vec = (b) => Buffer.concat([b.length < 64 ? Buffer.from([b.length]) : u16(b.length | 0x4000), b]);

function commitLength(b) {
	let at = 4;
	const skip = () => {
		const kind = b[at] >> 6;
		const size = kind === 0 ? b[at] : kind === 1 ? b.readUInt16BE(at) & 0x3fff : b.readUInt32BE(at) & 0x3fffffff;
		at += [1, 2, 4][kind] + size;
	};
	skip();
	at += 8 + 1 + 4;
	skip();
	at += 1;
	skip();
	if (b[at++]) {
		skip();
		skip();
		at += 2;
		for (let i = 0; i < 6; i++) skip();
		at += 1;
		for (let i = 0; i < 4; i++) skip();
	}
	skip();
	skip();
	skip();
	return at;
}

export class FakeVoice {
	constructor({ dave = 1, mode = 'aead_aes256_gcm_rtpsize', channel, friend = '2' }) {
		Object.assign(this, { dave, mode, channel, friend, seen: [], heard: [], plain: 0, key: randomBytes(32), seq: 0, rtp: 100, count: 0, step: 0, epoch: 0 });
		Object.assign(this, { films: [], controls: [], shot: 500, drop: 0, orders: new Set(), kept: new Map() });
		this.frames = new Frames({ frame: (data, key) => this.films.push({ data: this.dave ? this.mls.decrypt('1', 1, data) : data, key }), lost: (seqs) => this.ask(205, seqs.flatMap((s) => [u16(s), u16(0)])), need() {} });
		this.encoder = new OpusEncoder(48000, 2, 2048);
		this.decoder = new OpusDecoder(48000, 2);
		const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		this.signer = privateKey;
		this.sender = Buffer.concat([vec(publicKey.export({ type: 'spki', format: 'der' }).subarray(-65)), u16(1), vec(Buffer.from('voice'))]);
	}
	async start() {
		this.udp = createSocket('udp4');
		this.udp.on('message', (m, from) => this.packet(m, from));
		await new Promise((r) => this.udp.bind(0, '127.0.0.1', r));
		this.web = http.createServer();
		this.web.on('upgrade', (req, socket) => {
			const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
			socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
			this.socket = socket;
			this.url = req.url;
			socket.on('error', () => {});
			let buf = Buffer.alloc(0);
			socket.on('data', (d) => {
				buf = Buffer.concat([buf, d]);
				while (buf.length >= 6) {
					let size = buf[1] & 127;
					let at = 2;
					if (size === 126) [size, at] = [buf.readUInt16BE(2), 4];
					if (buf.length < at + 4 + size) break;
					const body = Buffer.from(buf.subarray(at + 4, at + 4 + size).map((x, i) => x ^ buf[at + (i & 3)]));
					const kind = buf[0] & 15;
					buf = buf.subarray(at + 4 + size);
					if (kind === 1) this.text(JSON.parse(body.toString()));
					else if (kind === 2) this.binary(body[0], body.subarray(1));
				}
			});
			this.json(8, { heartbeat_interval: 100 });
		});
		await new Promise((r) => this.web.listen(0, '127.0.0.1', r));
		this.endpoint = `127.0.0.1:${this.web.address().port}/1543348873626652804`;
	}
	frame(kind, data) {
		const head = data.length < 126 ? [0x80 | kind, data.length] : [0x80 | kind, 126, data.length >> 8, data.length & 255];
		this.socket.write(Buffer.concat([Buffer.from(head), data]));
	}
	json(op, d) {
		this.frame(1, Buffer.from(JSON.stringify({ op, d, seq: ++this.seq })));
	}
	raw(op, body) {
		this.frame(2, Buffer.concat([u16(++this.seq), Buffer.from([op]), body]));
	}
	text({ op, d }) {
		this.seen.push({ op, d });
		if (op === 0) this.json(2, { ssrc: 7, ip: '127.0.0.1', port: this.udp.address().port, modes: [this.mode], streams: [{ type: 'video', rid: '100', quality: 100, ssrc: 8, rtx_ssrc: 10 }] });
		else if (op === 1) {
			this.json(4, { mode: this.mode, secret_key: [...this.key], dave_protocol_version: this.dave });
			if (this.dave) this.raw(25, this.sender);
		} else if (op === 3) this.json(6, { t: d.t });
		else if (op === 7) this.json(9, null);
		else if (op === 23) {
			this.json(22, { transition_id: d.transition_id });
			this.secure = true;
		}
	}
	binary(op, body) {
		this.seen.push({ op });
		if (op !== 28) return;
		const size = commitLength(body);
		this.step++;
		this.mls.processWelcome(body.subarray(size), ['1', this.friend]);
		this.mls.prepareTransition(0, 1);
		this.raw(29, Buffer.concat([u16(this.step), body.subarray(0, size)]));
	}
	join() {
		this.json(11, { user_ids: [this.friend] });
		this.json(5, { user_id: this.friend, ssrc: 9, speaking: 1 });
		this.json(12, { user_id: this.friend, audio_ssrc: 9, video_ssrc: 20, streams: [{ ssrc: 20, rtx_ssrc: 21, rid: '100', quality: 100, active: true }] });
		if (!this.dave) return;
		this.mls = new DAVESession(1, this.friend, this.channel);
		this.mls.setExternalSender(this.sender);
		const made = this.mls.getSerializedKeyPackage();
		const add = Buffer.concat([u16(1), made.readUInt16BE(2) === 5 ? made.subarray(4) : made]);
		const content = Buffer.concat([vec(u64(this.channel)), u64(this.epoch), Buffer.from([2]), u32(0), vec(Buffer.alloc(0)), Buffer.from([2]), add]);
		const start = Buffer.concat([u16(1), u16(1)]);
		const signed = Buffer.concat([vec(Buffer.from('MLS 1.0 FramedContentTBS')), vec(Buffer.concat([start, content]))]);
		const signature = createSign('sha256').update(signed).sign(this.signer);
		this.raw(27, Buffer.concat([Buffer.from([0]), vec(Buffer.concat([start, content, vec(signature)]))]));
	}
	packet(m, from) {
		if (m.length === 74 && m.readUInt16BE(0) === 1) {
			this.peer = from;
			const back = Buffer.alloc(74);
			back.writeUInt16BE(2, 0);
			back.write(from.address, 8);
			back.writeUInt16BE(from.port, 72);
			return this.udp.send(back, from.port, from.address);
		}
		if (m.length < 20) return;
		if (m[1] >= 200 && m[1] <= 206) {
			const body = unseal(this.mode, this.key, m, 8);
			this.controls.push({ type: m[1], kind: m[0] & 31, body });
			if (m[1] === 205) for (let i = 4; i < body.length; i += 4) this.again(body.readUInt16BE(i));
			return;
		}
		const type = m[1] & 127;
		if (type === 101 || type === 102) {
			const tagged = m[0] & 16;
			let data = unseal(this.mode, this.key, m, tagged ? 16 : 12);
			if (tagged) {
				const size = m.readUInt16BE(14) * 4;
				for (let i = 0; i < size && data[i]; i += (data[i] & 15) + 2)
					if (data[i] >> 4 === 5) {
						const order = data.readUInt16BE(i + 1);
						if (this.orders.has(order)) return;
						this.orders.add(order);
					}
				data = data.subarray(size);
			}
			let seq = m.readUInt16BE(2);
			if (type === 101 && this.drop && !--this.drop) return;
			if (type === 102) [seq, data, this.repaired] = [data.readUInt16BE(0), data.subarray(2), true];
			return this.frames.add(seq, m.readUInt32BE(4), !!(m[1] & 128), data);
		}
		let opus = unseal(this.mode, this.key, m, 12);
		if (opus.length === 3) return void (this.silence = true);
		try {
			if (this.dave) opus = this.mls.decrypt('1', 0, opus);
			const pcm = this.decoder.decode(opus, 5760);
			this.heard.push(pcm);
		} catch {
			this.plain++;
		}
	}
	speak(pcm) {
		let opus = this.encoder.encode(pcm, 960);
		if (this.dave) opus = this.mls.encryptOpus(opus);
		const header = Buffer.concat([Buffer.from([0x90, 0x78]), u16(++this.rtp), u32(this.rtp * 960), u32(9), Buffer.from([0xbe, 0xde, 0, 1])]);
		this.udp.send(seal(this.mode, this.key, ++this.count, header, Buffer.concat([Buffer.alloc(4, 1), opus])), this.peer.port, this.peer.address);
	}
	ask(type, parts) {
		const body = Buffer.concat([u32(8), ...parts]);
		const header = Buffer.concat([Buffer.from([0x81, type]), u16((body.length + 4) / 4), u32(1)]);
		this.udp.send(seal(this.mode, this.key, ++this.count, header, body), this.peer.port, this.peer.address);
	}
	film(frame, lose = -1) {
		if (this.dave) frame = this.mls.encrypt(1, 4, frame);
		const time = this.shot * 3000;
		pack(frame).forEach((data, i, all) => {
			const p = { seq: ++this.shot & 0xffff, time, last: i === all.length - 1, data };
			this.kept.set(p.seq, p);
			if (i !== lose) this.put(101, 20, p.seq, p, data);
		});
	}
	again(seq) {
		const p = this.kept.get(seq);
		if (p) this.put(102, 21, (this.re = (this.re ?? 0) + 1), p, Buffer.concat([u16(seq), p.data]));
	}
	put(type, ssrc, seq, { time, last }, data) {
		const header = Buffer.concat([Buffer.from([0x90, type | (last ? 128 : 0)]), u16(seq), u32(time), u32(ssrc), Buffer.from([0xbe, 0xde, 0, 1])]);
		this.udp.send(seal(this.mode, this.key, ++this.count, header, Buffer.concat([Buffer.alloc(4, 1), data])), this.peer.port, this.peer.address);
	}
	stop() {
		this.socket?.destroy();
		this.web.close();
		this.udp.close();
	}
}
export function tone(hz, channels, at = 0) {
	const b = Buffer.alloc(960 * channels * 2);
	for (let i = 0; i < 960 * channels; i++) b.writeInt16LE(Math.round(Math.sin(((Math.floor(i / channels) + at * 960) * hz * 2 * Math.PI) / 48000) * 9000), i * 2);
	return b;
}
export function pitch(pcm) {
	const s = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length)).filter((_, i) => i % 2 === 0);
	let crossings = 0;
	for (let i = 1; i < s.length; i++) if (s[i - 1] < 0 !== s[i] < 0) crossings++;
	return (crossings * 48000) / (2 * s.length);
}
export function shot(size, key) {
	const slice = Buffer.from(Array.from({ length: size }, (_, i) => ((i * 7) % 255) | 1));
	slice[0] = key ? 0x65 : 0x41;
	return join([...(key ? [Buffer.from([0x67, 0x42, 0xc0, 0x1f, 0xd9]), Buffer.from([0x68, 0xcb, 0x83])] : []), slice]);
}
