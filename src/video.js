import { execFile, spawn } from 'node:child_process';
import { UserError } from './api.js';
import { join, nals } from './h264.js';
import { blocks } from './picture.js';

const AUD = Buffer.from([0, 0, 1, 9]);
const END = Buffer.from([0, 0, 0, 1, 9, 0xf0]);
const REPLAY = 12_000_000;
const BEHIND = 6_000_000;
const SETTLE = 150;
export const SHARE = { width: 1280, height: 720, fps: 30, rate: 2_000_000 };

const HOW = { win32: 'winget install ffmpeg', darwin: 'brew install ffmpeg', linux: 'sudo apt install ffmpeg' };
export const noFfmpeg = () => new UserError(`Video needs ffmpeg. Install it with: ${HOW[process.platform] ?? 'your package manager'}, then open a new terminal window.`);
const run = (cmd, args) => new Promise((done) => execFile(cmd, args, { windowsHide: true, timeout: 15_000, maxBuffer: 4e6 }, (e, out, err) => done({ missing: e?.code === 'ENOENT', text: `${out}${err}` })));

export async function checkFfmpeg() {
	if ((await run('ffmpeg', ['-version'])).missing) throw noFfmpeg();
}

export async function screens() {
	const { platform } = process;
	if (platform === 'win32') {
		const { text } = await run('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens.Count']);
		const count = Math.max(1, Number(text.trim()) || 1);
		return Array.from({ length: count }, (_, i) => ({
			label: count > 1 ? `Screen ${i + 1}` : 'Your whole screen',
			inputs: [['-f', 'lavfi', '-i', `ddagrab=output_idx=${i}:framerate=${SHARE.fps},hwdownload,format=bgra`], ...(i ? [] : [['-f', 'gdigrab', '-framerate', String(SHARE.fps), '-i', 'desktop']])]
		}));
	}
	if (platform === 'darwin') {
		const { text } = await run('ffmpeg', ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']);
		return [...text.matchAll(/Capture screen (\d+)/g)].map(([name, i]) => ({
			label: `Screen ${Number(i) + 1}`,
			inputs: [['-f', 'avfoundation', '-capture_cursor', '1', '-framerate', String(SHARE.fps), '-i', `${name}:none`]]
		}));
	}
	if (process.env.XDG_SESSION_TYPE === 'wayland') throw new UserError('Screen sharing works on X11 only. Your desktop uses Wayland.');
	if (!process.env.DISPLAY) throw new UserError('No screen found to share.');
	return [{ label: 'Your whole screen', inputs: [['-f', 'x11grab', '-framerate', String(SHARE.fps), '-i', process.env.DISPLAY]] }];
}

export class Capture {
	constructor({ inputs, frame, failed }) {
		Object.assign(this, { inputs: [...inputs], frame, failed, rest: Buffer.alloc(0) });
	}
	start() {
		const { width, height, fps, rate } = SHARE;
		const kbit = (n) => `${Math.round(n / 1000)}k`;
		const args = [
			'-hide_banner', '-loglevel', 'error', ...this.inputs.shift(), '-an',
			'-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:out_range=tv,pad=${width}:${height}:-1:-1,format=yuv420p,setsar=1,setparams=range=unspecified:color_primaries=unknown:color_trc=unknown:colorspace=unknown`,
			'-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'baseline',
			'-b:v', kbit(rate), '-maxrate', kbit(rate), '-bufsize', kbit(rate / 4), '-g', String(fps), '-sc_threshold', '0', '-x264-params', 'sliced-threads=0:slices=1:threads=1',
			'-bsf:v', 'h264_metadata=aud=insert', '-flush_packets', '1', '-f', 'h264', 'pipe:1'
		];
		const p = (this.process = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
		let said = '';
		let worked = false;
		p.on('error', () => this.stop(noFfmpeg().message));
		p.stderr.on('data', (d) => (said = (said + d).slice(-500)));
		p.stdout.on('data', (d) => {
			worked = true;
			this.read(d);
		});
		p.on('close', () => {
			if (this.stopped || p !== this.process) return;
			if (!worked && this.inputs.length) return this.start();
			this.stop(`The screen can't be recorded${said ? `: ${said.trim().split('\n').at(-1).slice(0, 160)}` : '.'}`);
		});
	}
	read(data) {
		this.rest = Buffer.concat([this.rest, data]);
		for (let next; (next = this.rest.indexOf(AUD, 4)) > 0; this.rest = this.rest.subarray(next)) {
			const list = nals(this.rest.subarray(0, next)).filter((n) => ![6, 9].includes(n[0] & 31));
			if (list.length) this.frame(join(list));
		}
	}
	stop(why) {
		if (this.stopped) return;
		this.stopped = true;
		this.process?.kill('SIGKILL');
		if (why) this.failed(why);
	}
}

export class Screen {
	constructor({ picture, need, failed }) {
		Object.assign(this, { picture, need, failed, recent: null, size: null, zoom: 1, x: 0.5, y: 0.5, last: null });
	}
	fit(cols, rows) {
		if (this.size?.cols === cols && this.size.rows === rows) return;
		const first = !this.size;
		this.size = { cols, rows };
		this.again(first ? 0 : SETTLE);
	}
	move(zoom, x = 0, y = 0) {
		const old = [this.zoom, this.x, this.y].join();
		const into = (v) => Math.max(0, Math.min(1, v));
		this.zoom = Math.max(1, Math.min(8, zoom));
		if (this.zoom > 1) [this.x, this.y] = [into(this.x + x / this.zoom), into(this.y + y / this.zoom)];
		else [this.x, this.y] = [0.5, 0.5];
		if (old !== [this.zoom, this.x, this.y].join()) this.again(SETTLE);
	}
	again(after) {
		clearTimeout(this.soon);
		this.soon = setTimeout(() => this.open(), after);
	}
	open() {
		if (this.stopped) return;
		this.close();
		const { cols, rows } = this.size;
		const [w, h] = [cols, rows * 2];
		const { zoom, x, y } = this;
		const cut = zoom > 1 ? `crop=iw/${zoom}:ih/${zoom}:(iw-ow)*${x}:(ih-oh)*${y},` : '';
		const args = [
			'-hide_banner', '-loglevel', 'quiet', '-probesize', '32', '-analyzeduration', '0', '-fflags', 'nobuffer', '-flags', 'low_delay', '-threads', '1',
			'-f', 'h264', '-i', 'pipe:0', '-an', '-vf', `${cut}scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=area,pad=${w}:${h}:-1:-1`,
			'-fps_mode', 'passthrough', '-flush_packets', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
		];
		const p = (this.process = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
		p.on('error', () => this.stop(noFfmpeg().message));
		p.stdin.on('error', () => {});
		p.on('close', () => p === this.process && (this.process = null));
		const data = Buffer.alloc(w * h * 3);
		let have = 0;
		p.stdout.on('data', (d) => {
			if (p !== this.process) return;
			let done = false;
			for (let at = 0; at < d.length; ) {
				const n = d.copy(data, have, at);
				at += n;
				have += n;
				if (have < data.length) break;
				have = 0;
				done = true;
				this.last = { w, h, cols, rows, data: Buffer.from(data) };
			}
			if (done) this.picture();
		});
		if (this.recent) for (const f of this.recent) this.feed(f);
		else this.need();
	}
	write(data, key) {
		if (key) Object.assign(this, { recent: [], held: 0 });
		if (this.recent) {
			this.recent.push(data);
			this.held += data.length;
			if (this.held > REPLAY) this.recent = null;
		}
		if (!this.process) {
			if (key && this.size) this.again(0);
			return;
		}
		if (this.process.stdin.writableLength > BEHIND) {
			this.recent = null;
			return this.open();
		}
		this.feed(data);
	}
	feed(data) {
		this.process.stdin.write(Buffer.concat([data, END]));
	}
	lines(deep) {
		const { last } = this;
		if (!last) return null;
		if (last.lines) return last.lines;
		const at = (x, y) => {
			const i = (y * last.w + x) * 3;
			return [last.data[i] & 0xf8, last.data[i + 1] & 0xf8, last.data[i + 2] & 0xf8];
		};
		return (last.lines = blocks({ w: last.w, h: last.h, at }, last, deep));
	}
	close() {
		const p = this.process;
		this.process = null;
		p?.kill('SIGKILL');
	}
	stop(why) {
		if (this.stopped) return;
		this.stopped = true;
		clearTimeout(this.soon);
		this.close();
		if (why) this.failed(why);
	}
}
