import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { MODES, seal, unseal } from './cipher.js';

const OPUS = 0x78;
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
	constructor({ endpoint, token, server, channel, user, session, lib, on }) {
		Object.assign(this, { url: voiceUrl(endpoint), token, server, channel, user, session, lib, on });
		Object.assign(this, { seq: -1, tries: 0, count: 0, rtp: randomInt(65536), time: randomInt(2 ** 32 - 1), version: 0, bad: 0 });
		this.speakers = new Map();
		this.clients = new Set();
		this.steps = new Map();
	}

	connect(resume = false) {
		const ws = (this.ws = new WebSocket(this.url));
		ws.binaryType = 'arraybuffer';
		ws.addEventListener('open', () => {
			const who = { server_id: this.server, session_id: this.session, token: this.token };
			this.send(...(resume ? [7, { ...who, seq_ack: this.seq }] : [0, { ...who, user_id: this.user, max_dave_protocol_version: this.lib.DAVE_PROTOCOL_VERSION }]));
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
		else if (op === 2) this.discover(d);
		else if (op === 4) {
			this.mode = d.mode;
			this.key = Buffer.from(d.secret_key);
			this.startPrivacy(d.dave_protocol_version ?? 0);
			this.ready = true;
			this.tries = 0;
			this.on('ready');
		} else if (op === 9) {
			this.tries = 0;
			this.talking = false;
		} else if (op === 5 || op === 12) {
			const ssrc = op === 5 ? d.ssrc : d.audio_ssrc;
			if (ssrc && d.user_id) this.speakers.set(ssrc, d.user_id);
		} else if (op === 11) for (const id of d.user_ids ?? []) this.clients.add(id);
		else if (op === 13) {
			this.clients.delete(d.user_id);
			for (const [ssrc, id] of this.speakers) if (id === d.user_id) this.speakers.delete(ssrc);
			this.on('left', d.user_id);
		} else if (op === 21) this.prepare(d.transition_id, d.protocol_version);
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
			} catch {}
		} else if (op === 29 || op === 30) {
			const step = body.readUInt16BE(0);
			try {
				if (op === 30) this.mls.processWelcome(body.subarray(2), this.known);
				else if (!this.mls.processCommit(body.subarray(2), this.known)) return;
				this.mls.prepareTransition(step, this.mls.protocolVersion);
			} catch {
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
			this.send(1, { protocol: 'udp', data: { address: m.toString('utf8', 8, m.indexOf(0, 8)), port: m.readUInt16BE(72), mode } });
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
		this.count = (this.count + 1) % 2 ** 32;
		this.toServer(seal(this.mode, this.key, this.count, header, opus));
		return true;
	}
	hush() {
		for (let i = 0; i < 5; i++) this.play(SILENCE);
		this.talk(false);
	}

	heard(m) {
		if (!this.key || m.length < 12 || m[0] >> 6 !== 2 || (m[1] & 127) !== OPUS) return;
		const user = this.speakers.get(m.readUInt32BE(8));
		if (!user) return;
		const more = m[0] & 16;
		const size = 12 + (m[0] & 15) * 4 + (more ? 4 : 0);
		let opus;
		try {
			opus = unseal(this.mode, this.key, m, size);
		} catch {
			return;
		}
		if (m[0] & 32) opus = opus.subarray(0, Math.max(0, opus.length - opus.at(-1)));
		if (more) opus = opus.subarray(m.readUInt16BE(size - 2) * 4);
		if (!opus.length) return;
		if (!opus.equals(SILENCE) && this.mls?.ready && (this.version || this.mls.canPassthrough(user))) {
			try {
				opus = this.mls.decrypt(user, 0, opus);
				this.bad = 0;
			} catch {
				if (!this.repairing && !this.steps.size && ++this.bad > BAD_PACKETS && this.last) this.repair(this.last);
				return;
			}
		} else if (this.version && !opus.equals(SILENCE)) return;
		this.on('audio', { user, opus, seq: m.readUInt16BE(2), quiet: opus.equals(SILENCE) });
	}

	lost(code) {
		clearInterval(this.timer);
		if (this.stopped) return;
		if (!this.ready || (code >= 4000 && code !== 4015) || this.tries >= TRIES) return this.fail(code);
		this.again = setTimeout(() => this.connect(true), 500 * 2 ** this.tries++);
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
		clearTimeout(this.again);
		this.closeUdp();
		const { ws } = this;
		this.ws = null;
		ws?.close(1000);
	}
}
