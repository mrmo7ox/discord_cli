import { Denoiser } from './denoise.js';

const RATE = 48000;
const FRAME = 960;
const LONGEST = 5760;
const AHEAD = 3;
const START = FRAME * 3;
const MOST = FRAME * 12;
const HOLD = 20;
const CHECK = 2000;
const FIRST_PRESS = 700;
const NEXT_PRESS = 250;
const VOIP = 2048;
const S16 = 2;
const APIS = { win32: [7], darwin: [1], linux: [4, 2] };

export function stretch(pcm, channels, count) {
	const have = pcm.length / channels;
	if (have === count) return pcm;
	const out = new Int16Array(count * channels);
	for (let i = 0; i < count; i++) {
		const at = (i * (have - 1)) / Math.max(1, count - 1);
		const a = Math.floor(at);
		const b = Math.min(have - 1, a + 1);
		for (let c = 0; c < channels; c++) out[i * channels + c] = pcm[a * channels + c] * (1 - at + a) + pcm[b * channels + c] * (at - a);
	}
	return out;
}
const samples = (buf) => new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 2)));
const bytes = (pcm) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);

export class Mixer {
	constructor(lib) {
		Object.assign(this, { lib, people: new Map(), gains: {} });
	}
	add({ user, opus, seq }) {
		let p = this.people.get(user);
		if (!p) this.people.set(user, (p = { decoder: new this.lib.OpusDecoder(RATE, 2), parts: [], size: 0, seq: null, on: false, waited: 0 }));
		if (p.seq !== null && ((seq - p.seq) & 0xffff) > 0x7fff) return;
		if (p.seq === seq) return;
		p.seq = seq;
		let pcm;
		try {
			pcm = samples(p.decoder.decode(opus, LONGEST));
		} catch {
			return;
		}
		p.parts.push(pcm);
		p.size += pcm.length / 2;
		if (p.size > MOST) this.pull(p, p.size - START);
		if (p.size >= START) p.on = true;
	}
	pull(p, count) {
		const out = new Int16Array(count * 2);
		let at = 0;
		while (at < out.length && p.parts.length) {
			const part = p.parts[0];
			const take = Math.min(part.length, out.length - at);
			out.set(part.subarray(0, take), at);
			at += take;
			if (take === part.length) p.parts.shift();
			else p.parts[0] = part.subarray(take);
		}
		p.size -= at / 2;
		return out;
	}
	take(count) {
		const sum = new Int32Array(count * 2);
		for (const [user, p] of this.people) {
			if (!p.on) {
				if (!p.size || ++p.waited < 5) continue;
				p.on = true;
			}
			const pcm = this.pull(p, count);
			const gain = (this.gains[user.replace('stream:', '')] ?? 100) / 100;
			for (let i = 0; i < pcm.length; i++) sum[i] += pcm[i] * gain;
			if (!p.size) Object.assign(p, { on: false, waited: 0 });
		}
		return Int16Array.from(sum, (v) => Math.max(-32768, Math.min(32767, v)));
	}
	drop(user) {
		this.people.delete(user);
	}
	clear() {
		this.people.clear();
	}
}

export class Gate {
	constructor() {
		Object.assign(this, { floor: 100, left: 0 });
	}
	open(pcm) {
		let sum = 0;
		for (const v of pcm) sum += v * v;
		const loud = Math.sqrt(sum / pcm.length);
		this.floor = loud < this.floor ? this.floor * 0.9 + loud * 0.1 : Math.min(500, this.floor * 1.002 + 0.01);
		if (loud > Math.max(150, this.floor * 3)) this.left = HOLD;
		else if (this.left) this.left--;
		return this.left > 0;
	}
}

export class Sound {
	constructor(lib, onVoice, settings = {}) {
		Object.assign(this, { lib, onVoice, mixer: new Mixer(lib), gate: new Gate(), rest: new Int16Array(0), written: 0, played: 0, captured: 0 });
		this.encoder = new lib.OpusEncoder(RATE, 1, VOIP);
		this.encoder.bitrate = 64000;
		this.held = 0;
		this.tune(settings, false);
	}
	tune({ mic = '', speakers = '', clean = true, hold = false, volumes = {} }, live = true) {
		const old = this.wish;
		this.wish = { in: mic, out: speakers };
		this.hold = hold;
		this.mixer.gains = volumes;
		if (!clean) this.denoiser = null;
		else if (!this.denoiser && this.lib.rnnoise) {
			try {
				this.denoiser = new Denoiser(this.lib.rnnoise);
			} catch {}
		}
		const problems = [];
		for (const [kind, open, text] of [['in', 'startIn', 'the microphone'], ['out', 'startOut', 'the speakers']]) {
			if (!live || old[kind] === this.wish[kind]) continue;
			this.close(kind);
			try {
				this[open]();
			} catch {
				problems.push(text);
			}
		}
		return problems;
	}
	press() {
		const now = Date.now();
		this.held = now < this.held ? Math.max(this.held, now + NEXT_PRESS) : now + FIRST_PRESS;
	}
	devices(kind) {
		for (const api of APIS[process.platform] ?? [0]) {
			const list = new this.lib.RtAudio(api).getDevices().filter((d) => d[kind === 'in' ? 'inputChannels' : 'outputChannels'] > 0);
			if (list.length) return list.map((d) => d.name);
		}
		return [];
	}
	device(kind) {
		for (const api of APIS[process.platform] ?? [0]) {
			const io = new this.lib.RtAudio(api);
			const id = kind === 'in' ? io.getDefaultInputDevice() : io.getDefaultOutputDevice();
			const list = io.getDevices().filter((d) => d[kind === 'in' ? 'inputChannels' : 'outputChannels'] > 0);
			const d = list.find((x) => x.name === this.wish[kind]) ?? list.find((x) => x.id === id) ?? list[0];
			if (d) return { io, id: d.id, name: d.name, channels: kind === 'in' ? 1 : Math.min(2, d.outputChannels), rate: d.sampleRates.includes(RATE) ? RATE : d.preferredSampleRate };
		}
		throw new Error('no device');
	}
	start() {
		const problems = [];
		try {
			this.startOut();
		} catch {
			problems.push('no speakers found');
		}
		try {
			this.startIn();
		} catch {
			problems.push('no microphone found');
		}
		this.watch = setInterval(() => this.check(), CHECK);
		return problems;
	}
	check() {
		for (const [kind, count, open] of [['out', 'played', 'startOut'], ['in', 'captured', 'startIn']]) {
			const was = `${kind}Was`;
			if (this[was] === this[count]) {
				this.close(kind);
				try {
					this[open]();
				} catch {}
			}
			this[was] = this[count];
		}
	}
	close(kind) {
		if (kind === 'out') clearInterval(this.timer);
		try {
			this[kind]?.closeStream();
		} catch {}
		this[kind] = null;
	}
	startOut() {
		const d = this.device('out');
		const size = d.io.openStream({ deviceId: d.id, nChannels: d.channels }, null, S16, d.rate, d.rate / 50, 'discord-cli', null, () => this.played++, 0, () => {}) || d.rate / 50;
		this.written = this.played;
		const need = Math.round((size * RATE) / d.rate);
		const fill = () => {
			if (this.played > this.written) this.played = this.written;
			while (this.written - this.played < AHEAD) {
				let pcm = stretch(this.mixer.take(need), 2, size);
				if (d.channels === 1) pcm = Int16Array.from({ length: size }, (_, i) => (pcm[i * 2] + pcm[i * 2 + 1]) / 2);
				d.io.write(bytes(pcm));
				this.written++;
			}
		};
		d.io.start();
		this.out = d.io;
		fill();
		this.timer = setInterval(fill, 5);
	}
	startIn() {
		const d = this.device('in');
		const step = d.rate / 50;
		d.io.openStream(null, { deviceId: d.id, nChannels: 1 }, S16, d.rate, step, 'discord-cli', (data) => this.capture(samples(data), step), null, 0, () => {});
		d.io.start();
		this.in = d.io;
	}
	capture(pcm, step) {
		if (this.stopped) return;
		this.captured++;
		const all = new Int16Array(this.rest.length + pcm.length);
		all.set(this.rest);
		all.set(pcm, this.rest.length);
		let at = 0;
		for (; at + step <= all.length; at += step) this.voice(stretch(all.subarray(at, at + step), 1, FRAME));
		this.rest = all.slice(at);
	}
	voice(pcm) {
		if (this.denoiser && !this.mute) pcm = this.denoiser.clean(pcm);
		const loud = this.gate.open(pcm);
		const open = (this.hold ? Date.now() < this.held : loud) && !this.mute;
		this.onVoice(open ? this.encoder.encode(bytes(pcm), FRAME) : null);
	}
	hear(packet) {
		if (!this.deaf) this.mixer.add(packet);
	}
	stop() {
		this.stopped = true;
		clearInterval(this.watch);
		this.close('in');
		this.close('out');
		this.mixer.clear();
	}
}
