const MARK = Buffer.from([0, 0, 1]);
const START = Buffer.from([0, 0, 0, 1]);
const KEY = [5, 7];
const PATIENCE = 250;
const MOST = 400;

export function nals(data) {
	const out = [];
	let at = data.indexOf(MARK);
	while (at >= 0) {
		const from = at + 3;
		const next = data.indexOf(MARK, from);
		const end = next < 0 ? data.length : data[next - 1] === 0 ? next - 1 : next;
		if (end > from) out.push(data.subarray(from, end));
		at = next;
	}
	return out;
}
export const join = (list) => Buffer.concat(list.flatMap((n) => [START, n]));

export function pack(frame, max = 1100) {
	const out = [];
	for (const n of nals(frame)) {
		if (n.length <= max) {
			out.push(n);
			continue;
		}
		for (let at = 1; at < n.length; at += max - 2) {
			const end = Math.min(n.length, at + max - 2);
			const edge = (at === 1 ? 0x80 : 0) | (end === n.length ? 0x40 : 0);
			out.push(Buffer.concat([Buffer.from([(n[0] & 0xe0) | 28, edge | (n[0] & 31)]), n.subarray(at, end)]));
		}
	}
	return out;
}

const ahead = (a, b) => ((a - b + 0x8000) & 0xffff) - 0x8000;

export class Frames {
	constructor({ frame, lost, need }) {
		Object.assign(this, { frame, lost, need, waiting: new Map(), next: null, parts: [], time: null, bad: false, hold: true, key: false });
	}
	add(seq, time, last, data) {
		this.next ??= seq;
		if (ahead(seq, this.next) < 0 || this.waiting.has(seq)) return;
		this.waiting.set(seq, { time, last, data });
		this.drain();
		if (!this.waiting.size) return void (this.since = 0);
		const now = Date.now();
		if (!this.since) {
			this.since = now;
			this.lost(this.missing());
		} else if (now - this.since > PATIENCE || this.waiting.size > MOST) {
			this.next = [...this.waiting.keys()].reduce((a, b) => (ahead(a, b) < 0 ? a : b));
			this.since = 0;
			this.parts = [];
			this.bad = this.hold = true;
			this.time = this.waiting.get(this.next).time;
			this.need();
			this.drain();
		}
	}
	missing() {
		const end = [...this.waiting.keys()].reduce((a, b) => (ahead(a, b) > 0 ? a : b));
		const out = [];
		for (let s = this.next; s !== end && out.length < 64; s = (s + 1) & 0xffff) if (!this.waiting.has(s)) out.push(s);
		return out;
	}
	drain() {
		for (let p; (p = this.waiting.get(this.next)); this.next = (this.next + 1) & 0xffff) {
			this.waiting.delete(this.next);
			this.take(p);
		}
	}
	take({ time, last, data }) {
		if (!data.length) return;
		if (time !== this.time) Object.assign(this, { time, parts: [], bad: false, key: false });
		const type = data[0] & 31;
		if (type === 24) {
			for (let at = 1; at + 2 < data.length; ) {
				const size = data.readUInt16BE(at);
				this.nal(data.subarray(at + 2, at + 2 + size));
				at += 2 + size;
			}
		} else if (type === 28) {
			if (data.length < 3) return;
			if (data[1] & 0x80) {
				this.nal(Buffer.from([(data[0] & 0xe0) | (data[1] & 31)]));
			} else if (!this.parts.length) this.bad = true;
			this.parts.push(data.subarray(2));
		} else if (type < 24) this.nal(data);
		if (!last) return;
		const { bad, key, parts } = this;
		Object.assign(this, { parts: [], bad: false, key: false, time: null });
		if (bad || !parts.length) return;
		if (key) this.hold = false;
		if (this.hold) return this.need();
		this.frame(Buffer.concat(parts), key);
	}
	nal(data) {
		if (!data.length) return;
		if (KEY.includes(data[0] & 31)) this.key = true;
		this.parts.push(START, data);
	}
}
