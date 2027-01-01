const PART = 480;

export class Denoiser {
	constructor(code) {
		let memory;
		const grow = (size) => {
			try {
				memory.grow(Math.ceil((size - memory.buffer.byteLength) / 65536));
				return 1;
			} catch {
				return 0;
			}
		};
		const copy = (to, from, size) => void new Uint8Array(memory.buffer).copyWithin(to, from, from + size);
		const { exports: x } = new WebAssembly.Instance(new WebAssembly.Module(code), { a: { a: grow, b: copy } });
		memory = x.c;
		x.d();
		Object.assign(this, { memory, state: x.f(0), at: x.g(PART * 4), work: x.j });
	}
	clean(pcm) {
		const out = new Int16Array(pcm.length);
		for (let from = 0; from + PART <= pcm.length; from += PART) {
			new Float32Array(this.memory.buffer, this.at, PART).set(pcm.subarray(from, from + PART));
			this.work(this.state, this.at, this.at);
			const done = new Float32Array(this.memory.buffer, this.at, PART);
			for (let i = 0; i < PART; i++) out[from + i] = Math.max(-32768, Math.min(32767, Math.round(done[i])));
		}
		return out;
	}
}
