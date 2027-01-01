import { inflateSync } from 'node:zlib';
import { UserError } from './api.js';

const MAX_BYTES = 8_000_000;
const MAX_FRAMES = 80;
const MAX_PIXELS = 40_000_000;
const KEEP = 60;
const AT_ONCE = 4;
const BROKEN = "This picture can't be shown here. Press o to open it.";

export function decodePng(buf) {
	if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new UserError(BROKEN);
	let w, h, depth, type, lace, palette, clear;
	const data = [];
	for (let i = 8; i + 8 <= buf.length; ) {
		const size = buf.readUInt32BE(i);
		const name = buf.toString('latin1', i + 4, i + 8);
		const part = buf.subarray(i + 8, i + 8 + size);
		if (name === 'IHDR') [w, h, depth, type, lace] = [part.readUInt32BE(0), part.readUInt32BE(4), part[8], part[9], part[12]];
		else if (name === 'PLTE') palette = part;
		else if (name === 'tRNS') clear = part;
		else if (name === 'IDAT') data.push(part);
		i += size + 12;
	}
	const size = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
	if (!size || lace || !w || !h || w * h > 4_000_000 || (depth !== 8 && type !== 3 && type !== 0) || depth > 8)
		throw new UserError(BROKEN);
	const row = Math.ceil((w * size * depth) / 8);
	const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (row + 1) * h });
	const out = Buffer.alloc(row * h);
	for (let y = 0; y < h; y++) {
		const filter = raw[y * (row + 1)];
		for (let x = 0; x < row; x++) {
			const a = x >= size ? out[y * row + x - size] : 0;
			const b = y ? out[(y - 1) * row + x] : 0;
			const c = y && x >= size ? out[(y - 1) * row + x - size] : 0;
			const p = a + b - c;
			const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
			const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
			out[y * row + x] = raw[y * (row + 1) + 1 + x] + add;
		}
	}
	const at = (x, y) => {
		const i = y * row + x * size;
		let [r, g, b, alpha] = [out[i], out[i + 1], out[i + 2], 255];
		if (type === 6) alpha = out[i + 3];
		if (type === 4) [g, b, alpha] = [r, r, out[i + 1]];
		if (type === 0 || type === 3) {
			const v = (out[y * row + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
			if (type === 3) [r, g, b, alpha] = [palette[v * 3], palette[v * 3 + 1], palette[v * 3 + 2], clear?.[v] ?? 255];
			else r = g = b = Math.round((v * 255) / ((1 << depth) - 1));
		}
		return [r, g, b].map((v) => Math.round((v * alpha) / 255));
	};
	return { w, h, at };
}

function unpack(data, bits, count) {
	const out = new Uint8Array(count);
	const prefix = new Uint16Array(4096);
	const suffix = new Uint8Array(4096);
	const stack = new Uint8Array(4097);
	const clear = 1 << bits;
	let size = bits + 1, next = clear + 2, old = -1, first = 0, hold = 0, held = 0, n = 0;
	for (let i = 0; i < clear; i++) suffix[i] = i;
	for (const byte of data) {
		hold |= byte << held;
		held += 8;
		while (held >= size) {
			let code = hold & ((1 << size) - 1);
			hold >>= size;
			held -= size;
			if (code === clear) {
				[size, next, old] = [bits + 1, clear + 2, -1];
				continue;
			}
			if (code === clear + 1 || n >= count) return out;
			if (old < 0) {
				if (code > clear) return out;
				out[n++] = first = code;
				old = code;
				continue;
			}
			const now = code;
			let top = 0;
			if (code >= next) {
				if (code > next) return out;
				stack[top++] = first;
				code = old;
			}
			while (code > clear) {
				stack[top++] = suffix[code];
				code = prefix[code];
			}
			first = code;
			stack[top++] = first;
			while (top && n < count) out[n++] = stack[--top];
			if (next < 4096) {
				prefix[next] = old;
				suffix[next++] = first;
				if (next === 1 << size && size < 12) size++;
			}
			old = now;
		}
	}
	return out;
}

export function* gifFrames(buf) {
	const [w, h, flags] = [buf.readUInt16LE(6), buf.readUInt16LE(8), buf[10]];
	if (!w || !h || w * h > 4_000_000) throw new UserError(BROKEN);
	let i = 13;
	const colours = (f) => {
		const table = buf.subarray(i, i + 3 * (2 << (f & 7)));
		i += table.length;
		return table;
	};
	const parts = () => {
		const list = [];
		while (buf[i]) {
			list.push(buf.subarray(i + 1, i + 1 + buf[i]));
			i += buf[i] + 1;
		}
		i++;
		return Buffer.concat(list);
	};
	const common = flags & 128 ? colours(flags) : Buffer.alloc(768);
	const canvas = new Uint8Array(w * h * 3);
	const at = (x, y) => canvas.subarray((y * w + x) * 3, (y * w + x) * 3 + 3);
	let clear = -1, delay = 100, after = 0;
	while (i < buf.length) {
		const kind = buf[i++];
		if (kind === 0x21) {
			const label = buf[i++];
			const d = parts();
			if (label === 0xf9 && d.length >= 4) {
				clear = d[0] & 1 ? d[3] : -1;
				after = (d[0] >> 2) & 7;
				delay = d.readUInt16LE(1) * 10;
			}
		} else if (kind === 0x2c && i + 9 < buf.length) {
			const [left, top, fw, fh, f] = [buf.readUInt16LE(i), buf.readUInt16LE(i + 2), buf.readUInt16LE(i + 4), buf.readUInt16LE(i + 6), buf[i + 8]];
			i += 9;
			if (fw * fh > 4_000_000) return;
			const table = f & 128 ? colours(f) : common;
			const bits = buf[i++];
			if (bits < 1 || bits > 8) return;
			const pixels = unpack(parts(), bits, fw * fh);
			const before = after === 3 ? canvas.slice() : null;
			const order = f & 64 ? [[0, 8], [4, 8], [2, 4], [1, 2]].flatMap(([from, by]) => Array.from({ length: Math.max(0, Math.ceil((fh - from) / by)) }, (_, k) => from + k * by)) : null;
			const paintRows = (colour) => {
				for (let r = 0; r < fh; r++) {
					const y = top + (order && colour ? order[r] : r);
					if (y >= h) continue;
					for (let x = 0; x < fw && left + x < w; x++) {
						const c = colour ? pixels[r * fw + x] : 0;
						if (colour && c === clear) continue;
						const o = (y * w + left + x) * 3;
						for (let k = 0; k < 3; k++) canvas[o + k] = colour ? table[c * 3 + k] : 0;
					}
				}
			};
			paintRows(true);
			yield { w, h, at, delay: delay < 20 ? 100 : delay };
			if (after === 2) paintRows(false);
			else if (before) canvas.set(before);
			[clear, delay, after] = [-1, 100, 0];
		} else return;
	}
}

export function fit(w, h, cols, rows) {
	if (!(w > 0 && h > 0)) return null;
	const scale = Math.min(cols / w, (rows * 2) / h, 1);
	return { cols: Math.max(1, Math.round(w * scale)), rows: Math.max(1, Math.ceil(Math.round(h * scale) / 2)) };
}

export function blocks({ w, h, at }, { cols, rows }, deep = true) {
	const level = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
	const colour = (x, y) => {
		const [r, g, b] = at(Math.floor(((x + 0.5) * w) / cols), Math.floor(((y + 0.5) * h) / (rows * 2)));
		return deep ? `2;${r};${g};${b}` : `5;${16 + 36 * level(r) + 6 * level(g) + level(b)}`;
	};
	return Array.from({ length: rows }, (_, r) => {
		let out = '', was = '';
		for (let x = 0; x < cols; x++) {
			const code = `\x1b[38;${colour(x, r * 2)};48;${colour(x, r * 2 + 1)}m`;
			if (code !== was) out += was = code;
			out += '\u2580';
		}
		return `${out}\x1b[0m`;
	});
}

export async function download(address, size) {
	const url = new URL(address);
	const discord = /^(media\.discordapp\.net|cdn\.discordapp\.com|images-ext-\d+\.discordapp\.net)$/.test(url.hostname);
	if (url.protocol !== 'https:' || !(discord || url.hostname === 'media.tenor.com')) throw new UserError('No preview for this one. Press o to open it.');
	if (discord) for (const [k, v] of Object.entries(size)) url.searchParams.set(k, String(v));
	const r = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
	if (!r.ok) throw new UserError("The picture couldn't be loaded.");
	const parts = [];
	let total = 0;
	for await (const part of r.body) {
		total += part.length;
		if (total > MAX_BYTES) throw new UserError('The picture is too big to show here.');
		parts.push(part);
	}
	return Buffer.concat(parts);
}

export class Pictures {
	constructor(ready, { deep = true, get = download } = {}) {
		Object.assign(this, { ready, deep, get, all: new Map(), waiting: [], busy: 0 });
	}

	show({ media, cols, rows }, now = Date.now()) {
		const key = `${media.image} ${cols}x${rows}`;
		let p = this.all.get(key);
		if (p) this.all.delete(key);
		else {
			p = { frames: [], total: 0 };
			this.waiting.push(() => this.load(p, media, { cols, rows }));
			this.pump();
		}
		this.all.set(key, p);
		if (this.all.size > KEEP) this.all.delete(this.all.keys().next().value);
		if (!p.frames.length) return { lines: null, failed: p.failed };
		if (p.frames.length === 1) return { lines: p.frames[0].lines };
		let t = (now - p.start) % p.total;
		for (const f of p.frames) {
			if (t < f.delay) return { lines: f.lines, next: f.delay - t };
			t -= f.delay;
		}
		return { lines: p.frames[0].lines, next: 50 };
	}

	pump() {
		while (this.busy < AT_ONCE && this.waiting.length) {
			this.busy++;
			this.waiting.pop()().finally(() => {
				this.busy--;
				this.pump();
			});
		}
	}

	async load(p, media, size) {
		const px = { width: size.cols, height: size.rows * 2 };
		try {
			if (media.moving) await this.move(p, await this.get(media.moving, px), size).catch(() => {});
		} catch {
		}
		try {
			if (!p.frames.length) p.frames = [{ lines: blocks(decodePng(await this.get(media.image, { ...px, format: 'png' })), size, this.deep), delay: 0 }];
		} catch {
			p.failed = true;
		}
		this.ready();
	}

	async move(p, buf, size) {
		if (buf.toString('latin1', 0, 4) !== 'GIF8') return;
		const frames = [];
		let pixels = 0;
		let since = performance.now();
		for (const f of gifFrames(buf)) {
			frames.push({ lines: blocks(f, size, this.deep), delay: Math.max(f.delay, 60) });
			pixels += f.w * f.h;
			if (frames.length >= MAX_FRAMES || pixels > MAX_PIXELS) break;
			if (performance.now() - since > 8) {
				await new Promise(setImmediate);
				since = performance.now();
			}
		}
		Object.assign(p, { frames, total: frames.reduce((n, f) => n + f.delay, 0), start: Date.now() });
	}
}
