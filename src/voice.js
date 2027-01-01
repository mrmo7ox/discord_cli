import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { MODES, seal, unseal } from './cipher.js';
import { Frames, pack } from './h264.js';

const OPUS = 120;
const H264 = 101;
const AGAIN = 102;
const CODECS = [
	{ name: 'opus', type: 'audio', priority: 1000, payload_type: OPUS },
	{ name: 'H264', type: 'video', priority: 1000, payload_type: H264, rtx_payload_type: AGAIN, encode: true, decode: true }
];
const VIDEO = 1;
const DAVE_H264 = 4;
const RID = Buffer.from('100');
const WAYS = [
	{ name: 'full', tags: ['time', 'order', 'delay', 'rid'] },
	{ name: 'order and delay', tags: ['order', 'delay'] },
	{ name: 'small', tags: ['time', 'order', 'delay', 'rid'], max: 500 },
	{ name: 'delay', tags: ['delay'] },
	{ name: 'bare', tags: [] },
	{ name: 'small and bare', tags: [], max: 500 }
];
const JUDGE = 2000;
const ENOUGH = 60;
const TOO_MANY = 0.3;
let goodWay = 0;
const AT_ONCE = 24;
const REMEMBER = 1024;
const PER_MS = 0.7;
const REPEATS_PER_MS = 0.2;
const REPEAT_GAP = 60;
const REPEAT_TRIES = 8;
const REPEATS_WAITING = 100;
const REPORT = 5000;
const BEG = 500;
const FRAME = 960;
const KEEP_ALIVE = 5000;
const TRIES = 5;
const KEEP_OLD_KEYS = 10;
const BAD_PACKETS = 36;
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);

const withPath = (endpoint) => (endpoint.includes('/') ? endpoint : `${endpoint}/`);
export function voiceUrl(address) {
	const endpoint = String(address).trim().replace(/^wss:\/\//, '').replace(/\/$/, '');
	if (process.env.DISCORD_GATEWAY_URL && /^(127\.0\.0\.1|localhost):\d+(\/|$)/.test(endpoint)) return `ws://${withPath(endpoint)}?v=8`;
	if (!/^[a-z\d]([\w.-]*[a-z\d])?(:\d{1,5})?(\/[\w.~%/-]*)?$/i.test(endpoint)) throw new Error(`Discord gave a voice server address this app can't read: ${endpoint.slice(0, 100)}`);
	return `wss://${withPath(endpoint)}?v=8`;
}

export class Voice {
	constructor({ endpoint, token, server, channel, user, session, lib, on, video = null }) {
		Object.assign(this, { url: voiceUrl(endpoint), token, server, channel, user, session, lib, on, video });
		Object.assign(this, { seq: -1, tries: 0, count: 0, rtp: randomInt(65536), time: randomInt(2 ** 32 - 1), version: 0, bad: 0 });
		this.speakers = new Map();
		this.screens = new Map();
		this.sent = new Map();
		this.line = [];
		this.repeats = [];
		Object.assign(this, { way: goodWay, order: 0, tried: new Map(), round: { sent: 0, missed: 0 }, credit: 0, spare: 0, paced: 0 });
		Object.assign(this, { eye: null, stats: { sent: 0, waiting: 0, repeated: 0, asked: 0, keys: 0, got: 0, unreadable: 0, trouble: '' }, picture: randomInt(65536), again: randomInt(65536), clock: randomInt(2 ** 32 - 1), packets: 0, octets: 0 });
		this.clients = new Set();
		this.steps = new Map();
	}

	connect(resume = false) {
		const ws = (this.ws = new WebSocket(this.url));
		ws.binaryType = 'arraybuffer';
		ws.addEventListener('open', () => {
			this.opened = true;
			const who = { server_id: this.server, session_id: this.session, token: this.token };
			this.send(...(resume ? [7, { ...who, seq_ack: this.seq }] : [0, { ...who, user_id: this.user, max_dave_protocol_version: this.lib.DAVE_PROTOCOL_VERSION, ...(this.video ? { video: true, streams: [{ type: this.video, rid: '100', quality: 100 }] } : {}) }]));
		});
		ws.addEventListener('message', (e) => {
			if (ws !== this.ws) return;
			try {
				if (typeof e.data === 'string') this.receive(JSON.parse(e.data));
				else this.binary(Buffer.from(e.data));
			} catch {
				this.fail(0);
			}
		});
		ws.addEventListener('error', () => {});
		ws.addEventListener('close', (e) => ws === this.ws && this.lost(e.code));
	}

	send(op, d) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }));
	}
	sendBinary(op, data) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(Buffer.concat([Buffer.from([op]), data]));
	}

	receive({ op, d, seq }) {
		if (seq != null) this.seq = seq;
		if (op === 8) this.beat(d.heartbeat_interval);
		else if (op === 6) this.answered = true;
		else if (op === 2) {
			const s = d.streams?.[0];
			this.mine = { ssrc: s?.ssrc || d.ssrc + 1, rtx: s?.rtx_ssrc || (s?.ssrc || d.ssrc + 1) + 1 };
			this.discover(d);
		}
		else if (op === 4) {
			this.mode = d.mode;
			this.codec = d.video_codec;
			this.key = Buffer.from(d.secret_key);
			this.startPrivacy(d.dave_protocol_version ?? 0);
			this.ready = this.worked = true;
			this.tries = 0;
			this.on('ready');
		} else if (op === 9) {
			this.tries = 0;
			this.talking = false;
		} else if (op === 5 || op === 12) {
			const ssrc = op === 5 ? d.ssrc : d.audio_ssrc;
			if (ssrc && d.user_id) this.speakers.set(ssrc, d.user_id);
			if (op === 12 && d.user_id) this.camera(d);
		} else if (op === 11) for (const id of d.user_ids ?? []) this.clients.add(id);
		else if (op === 13) {
			this.clients.delete(d.user_id);
			for (const [ssrc, id] of this.speakers) if (id === d.user_id) this.speakers.delete(ssrc);
			for (const [ssrc, v] of this.screens) if (v.user === d.user_id) this.screens.delete(ssrc);
			this.on('left', d.user_id);
		} else if (op === 21) this.prepare(d.transition_id, d.protocol_version);
		else if (op === 15) this.stats.wanted = d;
		else if (op === 22) this.execute(d.transition_id);
		else if (op === 24 && d.epoch === 1) this.startPrivacy(d.protocol_version);
	}

	binary(data) {
		this.seq = data.readUInt16BE(0);
		const op = data[2];
		const body = data.subarray(3);
		if (!this.mls) return;
		if (op === 25 || op === 27) {
			try {
				if (op === 25) return this.mls.setExternalSender(body);
				const { commit, welcome } = this.mls.processProposals(body[0], body.subarray(1), this.known);
				if (commit) this.sendBinary(28, welcome ? Buffer.concat([commit, welcome]) : commit);
			} catch (e) {
				this.stats.trouble = `${op}: ${e.message}`;
			}
		} else if (op === 29 || op === 30) {
			const step = body.readUInt16BE(0);
			try {
				if (op === 30) this.mls.processWelcome(body.subarray(2), this.known);
				else if (!this.mls.processCommit(body.subarray(2), this.known)) return;
				this.mls.prepareTransition(step, this.mls.protocolVersion);
			} catch (e) {
				this.stats.trouble = `${op}: ${e.message}`;
				return this.repair(step);
			}
			if (!step) return void ((this.repairing = false), (this.last = 0));
			this.steps.set(step, this.version);
			this.send(23, { transition_id: step });
		}
	}

	get known() {
		return [...this.clients, this.user];
	}
	startPrivacy(version) {
		this.version = version;
		if (!version) this.lowered = true;
		if (version > 0) {
			if (this.mls) this.mls.reinit(version, this.user, this.channel);
			else this.mls = new this.lib.DAVESession(version, this.user, this.channel);
			if (this.lowered) this.mls.setPassthroughMode(true);
			this.sendBinary(26, this.mls.getSerializedKeyPackage());
		} else if (this.mls) {
			this.mls.reset();
			this.mls.setPassthroughMode(true);
		}
	}
	prepare(step, version) {
		this.steps.set(step, version);
		try {
			this.mls?.prepareTransition(step, version);
		} catch {}
		if (!step) return this.execute(step);
		if (!version) this.mls?.setPassthroughMode(true);
		this.send(23, { transition_id: step });
	}
	execute(step) {
		if (!this.steps.has(step)) return;
		try {
			if (step) this.mls?.executeTransition(step);
		} catch {}
		const old = this.version;
		this.version = this.steps.get(step);
		this.steps.delete(step);
		if (old && !this.version) this.lowered = true;
		else if (step && this.lowered) {
			this.lowered = false;
			this.mls?.setPassthroughMode(false, KEEP_OLD_KEYS);
		}
		this.repairing = false;
		this.last = step;
	}
	repair(step) {
		if (this.repairing) return;
		this.repairing = true;
		this.bad = 0;
		this.send(31, { transition_id: step });
		this.startPrivacy(this.version);
	}

	beat(every) {
		clearInterval(this.timer);
		this.answered = true;
		this.timer = setInterval(() => {
			if (!this.answered) {
				const old = this.ws;
				this.ws = null;
				old?.close();
				return this.lost(0);
			}
			this.answered = false;
			this.send(3, { t: Date.now(), seq_ack: this.seq });
		}, every);
	}

	discover({ ip, port, ssrc, modes }) {
		this.ssrc = ssrc;
		const mode = MODES.find((m) => modes.includes(m));
		if (!mode) return this.fail(4016);
		this.closeUdp();
		const udp = (this.udp = createSocket('udp4'));
		const ask = Buffer.alloc(74);
		ask.writeUInt16BE(1, 0);
		ask.writeUInt16BE(70, 2);
		ask.writeUInt32BE(ssrc, 4);
		let left = 10;
		let found = false;
		udp.on('error', () => {});
		udp.on('message', (m) => {
			if (udp !== this.udp) return;
			if (found) return this.heard(m);
			if (m.length < 74 || m.readUInt16BE(0) !== 2) return;
			found = true;
			clearInterval(this.asking);
			this.send(1, { protocol: 'udp', ...(this.video ? { codecs: CODECS } : {}), data: { address: m.toString('utf8', 8, m.indexOf(0, 8)), port: m.readUInt16BE(72), mode } });
			this.alive = setInterval(() => this.toServer(Buffer.alloc(8)), KEEP_ALIVE);
		});
		udp.connect(port, ip, () => {
			if (udp !== this.udp) return;
			this.toServer(ask);
			this.asking = setInterval(() => (left-- ? this.toServer(ask) : this.fail(-1)), 500);
		});
	}
	toServer(data) {
		try {
			this.udp?.send(data, () => {});
		} catch {}
	}

	talk(on) {
		if (!this.ready || this.talking === on) return;
		this.talking = on;
		this.send(5, { speaking: on ? 1 : 0, delay: 0, ssrc: this.ssrc });
	}
	play(opus) {
		this.time = (this.time + FRAME) % 2 ** 32;
		if (!this.ready || !opus) return false;
		const quiet = opus.equals(SILENCE);
		if (this.version && !quiet) {
			if (!this.mls?.ready || !this.mls.canEncrypt) return false;
			opus = this.mls.encryptOpus(opus);
		}
		if (!quiet) this.talk(true);
		const header = Buffer.alloc(12);
		header[0] = 0x80;
		header[1] = OPUS;
		this.rtp = (this.rtp + 1) % 65536;
		header.writeUInt16BE(this.rtp, 2);
		header.writeUInt32BE(this.time, 4);
		header.writeUInt32BE(this.ssrc, 8);
		this.toServer(this.seal(header, opus));
		return true;
	}
	hush() {
		for (let i = 0; i < 5; i++) this.play(SILENCE);
		this.talk(false);
	}

	open(m) {
		const more = m[0] & 16;
		const size = 12 + (m[0] & 15) * 4 + (more ? 4 : 0);
		let data;
		try {
			data = unseal(this.mode, this.key, m, size);
		} catch {
			return null;
		}
		if (m[0] & 32) data = data.subarray(0, Math.max(0, data.length - data.at(-1)));
		if (more) data = data.subarray(m.readUInt16BE(size - 2) * 4);
		return data;
	}
	heard(m) {
		if (!this.key || m.length < 12 || m[0] >> 6 !== 2) return;
		if (m[1] >= 200 && m[1] <= 207) return this.control(m);
		const type = m[1] & 127;
		if (type === H264 || type === AGAIN) return this.see(m, type);
		if (type !== OPUS) return;
		const user = this.speakers.get(m.readUInt32BE(8));
		if (!user) return;
		let opus = this.open(m);
		if (!opus?.length) return;
		const quiet = opus.equals(SILENCE);
		if (!quiet && !(opus = this.decrypt(user, 0, opus))) return;
		this.on('audio', { user, opus, seq: m.readUInt16BE(2), quiet });
	}
	decrypt(user, kind, data) {
		if (!this.mls?.ready || !(this.version || this.mls.canPassthrough(user))) return this.version ? null : data;
		try {
			const out = this.mls.decrypt(user, kind, data);
			this.bad = 0;
			return out;
		} catch {
			if (!this.repairing && !this.steps.size && ++this.bad > BAD_PACKETS && this.last) this.repair(this.last);
			return null;
		}
	}

	camera(d) {
		const list = (d.streams ?? []).filter((s) => s.ssrc && s.active !== false).sort((a, b) => (b.quality ?? 0) - (a.quality ?? 0));
		const best = list[0] ?? (d.video_ssrc ? { ssrc: d.video_ssrc } : null);
		const old = this.screens.get(best?.ssrc);
		if (old?.user === d.user_id) return;
		for (const [ssrc, v] of this.screens) if (v.user === d.user_id) this.screens.delete(ssrc);
		if (best) {
			const v = { user: d.user_id, ssrc: best.ssrc, top: 0 };
			this.screens.set(v.ssrc, v);
			this.screens.set(best.rtx_ssrc ?? v.ssrc + 1, v);
		}
		this.look(this.eye);
	}
	look(user) {
		this.eye = user;
		const all = [...new Set(this.screens.values())];
		for (const v of all) {
			if (v.user !== user) v.frames = null;
			else
				v.frames ??= new Frames({
					frame: (data, key) => {
						const open = this.decrypt(user, VIDEO, data);
						this.stats[open ? 'got' : 'unreadable']++;
						if (open) this.on('picture', { user, data: open, key });
						else this.beg();
					},
					lost: (seqs) => this.missed(v, seqs),
					need: () => this.beg()
				});
		}
		if (all.length) this.send(15, { any: 100, ...Object.fromEntries(all.map((v) => [v.ssrc, v.user === user ? 100 : 0])) });
		clearInterval(this.looking);
		if (!user) return;
		this.beg();
		this.looking = setInterval(() => this.receipt(), 1000);
	}
	get seen() {
		return [...this.screens.values()].find((v) => v.frames);
	}
	see(m, type) {
		const v = this.screens.get(m.readUInt32BE(8));
		if (!v?.frames) return;
		let data = this.open(m);
		let seq = m.readUInt16BE(2);
		if (!data) return;
		if (type === AGAIN) {
			if (data.length < 3) return;
			seq = data.readUInt16BE(0);
			data = data.subarray(2);
		} else v.top = seq;
		v.frames.add(seq, m.readUInt32BE(4), !!(m[1] & 128), data);
	}
	sendControl(count, type, body) {
		if (!this.ready) return;
		const header = Buffer.alloc(8);
		header[0] = 0x80 | count;
		header[1] = type;
		header.writeUInt16BE((body.length + 4) / 4, 2);
		header.writeUInt32BE(type === 200 ? this.mine.ssrc : this.ssrc, 4);
		this.toServer(this.seal(header, body));
	}
	beg() {
		const v = this.seen;
		if (!v || Date.now() - (this.begged ?? 0) < BEG) return;
		this.begged = Date.now();
		const body = Buffer.alloc(4);
		body.writeUInt32BE(v.ssrc);
		this.sendControl(1, 206, body);
	}
	missed(v, seqs) {
		const body = Buffer.alloc(4 + seqs.length * 4);
		body.writeUInt32BE(v.ssrc);
		seqs.forEach((s, i) => body.writeUInt16BE(s, 4 + i * 4));
		if (seqs.length) this.sendControl(1, 205, body);
	}
	receipt() {
		const v = this.seen;
		if (!v) return;
		const body = Buffer.alloc(24);
		body.writeUInt32BE(v.ssrc);
		body.writeUInt16BE(v.top, 10);
		this.sendControl(1, 201, body);
	}
	control(m) {
		let data;
		try {
			data = Buffer.concat([m.subarray(0, 8), unseal(this.mode, this.key, m, 8)]);
		} catch {
			return;
		}
		for (let at = 0; at + 12 <= data.length; ) {
			const size = (data.readUInt16BE(at + 2) + 1) * 4;
			const [kind, type] = [data[at] & 31, data[at + 1]];
			const name = `${type}/${kind}`;
			if (type >= 205) this.stats.control = { ...this.stats.control, [name]: (this.stats.control?.[name] ?? 0) + 1 };
			if (type === 206 && (kind === 1 || kind === 4)) this.stats.keys++;
			if (type === 201 || type === 200)
				for (let i = at + (type === 200 ? 28 : 8), n = 0; n < kind && i + 12 <= data.length; i += 24, n++)
					if (data.readUInt32BE(i) === this.mine.ssrc) this.stats.arrived = { part: Math.round(data[i + 4] / 2.56), lost: data.readUIntBE(i + 5, 3), last: data.readUInt16BE(i + 10) };
			if (type === 205 && kind === 1)
				for (let i = at + 12; i + 4 <= Math.min(data.length, at + size); i += 4) {
					const first = data.readUInt16BE(i);
					const rest = data.readUInt16BE(i + 2);
					this.repeat(first);
					for (let b = 0; b < 16; b++) if (rest & (1 << b)) this.repeat((first + b + 1) & 0xffff);
				}
			at += size;
		}
	}

	seal(header, data) {
		this.count = (this.count + 1) % 2 ** 32;
		return seal(this.mode, this.key, this.count, header, data);
	}
	show({ width, height, fps, rate }) {
		const { ssrc, rtx } = this.mine;
		const stream = { type: 'video', rid: '100', quality: 100, active: true, ssrc, rtx_ssrc: rtx, max_bitrate: rate, max_framerate: fps, max_resolution: { type: 'fixed', width, height } };
		this.send(5, { speaking: 2, delay: 0, ssrc: this.ssrc });
		this.send(12, { audio_ssrc: this.ssrc, video_ssrc: ssrc, rtx_ssrc: rtx, streams: [stream] });
		clearInterval(this.reporting);
		this.from = Date.now();
		this.reporting = setInterval(() => this.tell(), REPORT);
		clearInterval(this.judging);
		this.judging = setInterval(() => this.judge(), JUDGE);
	}
	get moment() {
		return (this.clock + Math.round((Date.now() - this.from) * 90)) % 2 ** 32;
	}
	tell() {
		if (!this.packets) return;
		const now = Date.now();
		const body = Buffer.alloc(20);
		body.writeUInt32BE(Math.floor(now / 1000) + 2208988800);
		body.writeUInt32BE(Math.floor(((now % 1000) / 1000) * 2 ** 32), 4);
		body.writeUInt32BE(this.moment, 8);
		body.writeUInt32BE(this.packets, 12);
		body.writeUInt32BE(this.octets % 2 ** 32, 16);
		this.sendControl(0, 200, body);
	}
	film(frame) {
		if (!this.ready || !this.from) return false;
		if (this.version) {
			if (!this.mls?.ready || !this.mls.canEncrypt) return void this.stats.waiting++;
			try {
				frame = this.mls.encrypt(VIDEO, DAVE_H264, frame);
			} catch (e) {
				this.stats.trouble = `picture: ${e.message}`;
				return false;
			}
		}
		this.stats.sent++;
		const time = this.moment;
		const all = pack(frame, WAYS[this.way].max);
		all.forEach((data, i) => {
			this.picture = (this.picture + 1) & 0xffff;
			const p = { time, last: i === all.length - 1, data, way: this.way };
			this.round.sent++;
			this.sent.delete(this.picture);
			this.sent.set(this.picture, p);
			if (this.sent.size > REMEMBER) this.sent.delete(this.sent.keys().next().value);
			this.packets++;
			this.octets += data.length;
			this.post(H264, this.picture, this.mine.ssrc, p, data);
		});
		return true;
	}
	post(type, seq, ssrc, { time, last }, data, line = this.line) {
		const header = Buffer.alloc(12);
		header[0] = 0x80;
		header[1] = type | (last ? 128 : 0);
		header.writeUInt16BE(seq, 2);
		header.writeUInt32BE(time, 4);
		header.writeUInt32BE(ssrc, 8);
		line.push([header, data]);
		if (!this.pacing) this.pace();
	}
	tagged(header, data) {
		const { tags } = WAYS[this.way];
		if (!tags.length) return [header, data];
		this.order = (this.order + 1) & 0xffff;
		const make = {
			time: () => [3, Math.floor(((Date.now() % 64_000) / 1000) * 2 ** 18), 3],
			order: () => [5, this.order, 2],
			delay: () => [6, 10, 3],
			rid: () => [(header[1] & 127) === AGAIN ? 12 : 11, RID.readUIntBE(0, 3), 3]
		};
		const list = tags.map((t) => {
			const [id, value, size] = make[t]();
			const b = Buffer.alloc(size + 1);
			b[0] = (id << 4) | (size - 1);
			b.writeUIntBE(value, 1, size);
			return b;
		});
		const size = list.reduce((n, b) => n + b.length, 0);
		const words = Math.ceil(size / 4);
		const start = Buffer.alloc(4);
		start.writeUInt16BE(0xbede);
		start.writeUInt16BE(words, 2);
		header[0] |= 0x10;
		return [Buffer.concat([header, start]), Buffer.concat([...list, Buffer.alloc(words * 4 - size), data])];
	}
	judge() {
		const { sent, missed } = this.round;
		if (sent < ENOUGH) return;
		const part = missed / sent;
		this.round = { sent: 0, missed: 0 };
		this.stats.missing = Math.round(part * 100);
		if (this.tried.size >= WAYS.length) return;
		if (part <= TOO_MANY) return void (missed && (goodWay = this.way));
		this.tried.set(this.way, part);
		const next = WAYS.findIndex((_, i) => !this.tried.has(i));
		this.way = next < 0 ? [...this.tried].sort((a, b) => a[1] - b[1])[0][0] : next;
	}
	pace() {
		const now = performance.now();
		const gone = now - this.paced;
		this.paced = now;
		this.credit = Math.min(AT_ONCE, this.credit + gone * PER_MS);
		this.spare = Math.min(AT_ONCE, this.spare + gone * REPEATS_PER_MS);
		for (; this.credit >= 1; this.credit--) {
			const again = !this.line.length && this.spare >= 1;
			const p = again ? this.repeats.shift() : this.line.shift();
			if (!p) break;
			if (again) this.spare--;
			this.toServer(this.seal(...this.tagged(...p)));
		}
		this.pacing = this.line.length || this.repeats.length ? setTimeout(() => this.pace(), 4) : null;
	}
	repeat(seq) {
		const p = this.sent.get(seq);
		this.stats.asked++;
		const now = performance.now();
		if (p && !p.missed) {
			p.missed = true;
			if (p.way === this.way) this.round.missed++;
			this.stats[p.last ? 'missedLast' : 'missedOther'] = (this.stats[p.last ? 'missedLast' : 'missedOther'] ?? 0) + 1;
		}
		if (!p || p.tries >= REPEAT_TRIES || now - p.at < REPEAT_GAP || this.repeats.length >= REPEATS_WAITING) return;
		p.at = now;
		p.tries = (p.tries ?? 0) + 1;
		this.stats.repeated++;
		this.again = (this.again + 1) & 0xffff;
		const data = Buffer.concat([Buffer.from([seq >> 8, seq & 255]), p.data]);
		this.post(AGAIN, this.again, this.mine.rtx, p, data, this.repeats);
	}

	report() {
		return { on: !!this.ready, way: WAYS[this.way].name, tried: [...this.tried].map(([i, n]) => `${WAYS[i].name}: ${Math.round(n * 100)}% lost`), mode: this.mode, codec: this.codec, private: this.version, secured: !!this.mls?.ready && !!this.mls.canEncrypt, others: this.clients.size, packets: this.packets, last: this.picture, ...this.stats };
	}

	lost(code) {
		clearInterval(this.timer);
		if (this.stopped) return;
		if (!this.opened && this.tries < TRIES) {
			this.retry = setTimeout(() => this.connect(), 200 * 2 ** this.tries++);
			return;
		}
		if (!this.ready || (code >= 4000 && code !== 4015) || this.tries >= TRIES) return this.fail(code);
		this.retry = setTimeout(() => this.connect(true), 500 * 2 ** this.tries++);
	}
	fail(code) {
		if (this.stopped) return;
		this.stop();
		this.on('closed', code);
	}
	closeUdp() {
		clearInterval(this.asking);
		clearInterval(this.alive);
		try {
			this.udp?.close();
		} catch {}
		this.udp = null;
	}
	stop() {
		this.stopped = true;
		this.ready = false;
		clearInterval(this.timer);
		clearTimeout(this.retry);
		clearInterval(this.looking);
		clearInterval(this.judging);
		clearInterval(this.reporting);
		clearTimeout(this.pacing);
		this.closeUdp();
		const { ws } = this;
		this.ws = null;
		ws?.close(1000);
	}
}
