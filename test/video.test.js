import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Call } from '../src/call.js';
import { Frames, join, nals, pack } from '../src/h264.js';
import { native } from '../src/native.js';
import { Sound } from '../src/sound.js';
import { Capture, Screen } from '../src/video.js';
import { Voice } from '../src/voice.js';
import { FakeVoice, shot, tone } from './fake-voice.js';

process.env.DISCORD_GATEWAY_URL = 'ws://127.0.0.1:1/';
const lib = native();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what, ms = 4000) => {
	for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (ok()) return;
	assert.fail(what);
};
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

async function inCall({ screen, capture, dave = 1 } = {}) {
	const [main, side] = [new FakeVoice({ channel: '500', dave }), new FakeVoice({ channel: '900', dave })];
	await Promise.all([main.start(), side.start()]);
	const sent = [], events = [], written = [];
	const gateway = { session: 'abc', voice() {}, send: (op, d) => sent.push({ op, d }) };
	const call = new Call({
		item: { id: '500', label: 'Room', guild: '77' }, me: '1', gateway, lib, on: (type, data) => events.push([type, data]),
		makeSound: (...a) => Object.assign(new Sound(...a), { start: () => [] }),
		...(screen ? {} : { makeScreen: (o) => ({ ...o, write: (data, key) => written.push({ data, key }), stop() {} }) }),
		...(capture ? {} : { makeCapture: (o) => ({ ...o, start() {}, stop() {} }) })
	});
	call.start();
	call.event('VOICE_STATE_UPDATE', { user_id: '1', channel_id: '500', session_id: 'abc' });
	call.event('VOICE_SERVER_UPDATE', { guild_id: '77', endpoint: main.endpoint, token: 'T' });
	await until(() => call.state === 'on', 'in the call');
	const open = async (key, stream) => {
		call.event('STREAM_CREATE', { stream_key: key, rtc_server_id: '901', viewer_ids: [] });
		call.event('STREAM_SERVER_UPDATE', { stream_key: key, endpoint: side.endpoint, token: 'S' });
		await until(() => stream().voice?.ready, 'stream connected');
	};
	const secure = async (server, voice) => {
		server.join();
		if (dave) await until(() => server.secure && voice.mls.ready && !voice.steps.size, 'secured');
		await until(() => voice.screens.size, 'the friend has video');
		await wait(30);
	};
	return { main, side, call, sent, events, written, open, secure, stop: () => (call.end(), main.stop(), side.stop()) };
}

test('cuts video into packets and puts it back together', () => {
	const frame = shot(5000, true);
	assert.equal(nals(frame).length, 3);
	const parts = pack(frame);
	assert.ok(parts.length > 5 && parts.every((p) => p.length <= 1100));
	const got = [], lost = [];
	let needs = 0;
	const f = new Frames({ frame: (data, key) => got.push({ data, key }), lost: (s) => lost.push(...s), need: () => needs++ });
	f.add(65530, 1, true, shot(50, false).subarray(4));
	assert.equal(got.length, 0);
	assert.equal(needs, 1, 'asks for a whole picture first');
	const order = parts.map((data, i) => [(65531 + i) & 0xffff, 2, i === parts.length - 1, data]);
	[order[1], order[3]] = [order[3], order[1]];
	for (const p of order) f.add(...p);
	assert.deepEqual(got[0].data, frame);
	assert.equal(got[0].key, true);
	assert.ok(lost.length);
	const pair = [Buffer.from([0x67, 1]), Buffer.from([0x65, 2])];
	f.add(f.next, 3, true, Buffer.concat([Buffer.from([24]), ...pair.flatMap((n) => [Buffer.from([0, n.length]), n])]));
	assert.deepEqual(got[1].data, join(pair));
});

for (const dave of [1, 0])
	test(`watches a friend's screen and repairs lost packets (${dave ? 'encrypted' : 'old rooms'})`, async () => {
		const { side, call, sent, events, written, open, secure, stop } = await inCall({ dave });
		call.watchUser('2', 'screen');
		const key = 'guild:77:500:2';
		assert.deepEqual(sent.at(-1), { op: 20, d: { stream_key: key } });
		await open(key, () => call.watch.stream);
		const who = side.seen.find((x) => x.op === 0).d;
		assert.deepEqual([who.server_id, who.video, who.streams[0].type], ['901', true, 'screen']);
		assert.ok(side.seen.find((x) => x.op === 1).d.codecs.some((c) => c.name === 'H264' && c.decode));
		await secure(side, call.watch.stream.voice);
		await until(() => side.seen.some((x) => x.op === 15 && x.d[20] === 100), 'asks for the video');
		await until(() => side.controls.some((c) => c.type === 206), 'asks for a whole picture');
		const pictures = [shot(6000, true), shot(3000, false), shot(900, false)];
		side.film(pictures[0]);
		side.film(pictures[1], 1);
		side.film(pictures[2]);
		await until(() => written.length === 3, 'three pictures');
		assert.deepEqual(written.map((w) => w.data), pictures);
		assert.ok(side.controls.some((c) => c.type === 205), 'asked again for the lost packet');
		for (let i = 0; i < 6; i++) side.speak(tone(500, 2, i));
		await until(() => call.sound.mixer.people.get('stream:2')?.size, 'sound of the stream');
		call.event('STREAM_DELETE', { stream_key: key, reason: 'stream_ended' });
		assert.equal(call.watch, null);
		assert.match(events.at(-1)[1], /ended/);
		assert.equal(call.state, 'on', 'the call goes on');
		stop();
	});

test('shares the screen, repeats lost packets, and stops with the call', async () => {
	const { side, call, sent, events, open, secure, stop } = await inCall();
	call.shareScreen({ inputs: [[]] });
	assert.deepEqual(sent.at(-2), { op: 18, d: { type: 'guild', guild_id: '77', channel_id: '500', preferred_region: null } });
	const key = 'guild:77:500:1';
	const { capture } = call.share;
	await open(key, () => call.share.stream);
	await until(() => side.seen.some((x) => x.op === 12), 'tells about the video');
	const video = side.seen.find((x) => x.op === 12).d;
	assert.deepEqual([video.video_ssrc, video.rtx_ssrc, video.streams[0].max_resolution.width], [8, 10, 1280]);
	capture.frame(shot(2000, true));
	await wait(40);
	assert.equal(side.films.length, 0, 'nothing leaves before it can be encrypted');
	await secure(side, call.share.stream.voice);
	const pictures = [shot(40000, true), shot(5000, false), shot(700, false)];
	side.drop = 3;
	for (const p of pictures) capture.frame(p);
	await until(() => side.films.length === 3, 'the friend sees three pictures');
	assert.deepEqual(side.films.map((f) => f.data), pictures);
	assert.ok(side.repaired);
	const report = call.share.stream.voice.report();
	assert.deepEqual([report.sent, report.waiting, report.secured, report.repeated], [3, 1, true, 1]);
	const sender = call.share.stream.voice;
	const [seq] = [...sender.sent.keys()].slice(-1);
	for (let i = 0; i < 500; i++) sender.repeat(seq);
	assert.equal(sender.report().repeated, 2, 'the same packet is not sent again and again');
	call.event('STREAM_UPDATE', { stream_key: key, viewer_ids: ['2', '1'] });
	assert.equal(call.share.stream.viewers, 1);
	call.end();
	assert.ok(sent.some((x) => x.op === 19 && x.d.stream_key === key));
	assert.equal(call.share, null);
	assert.ok(events.some(([t]) => t === 'unshared'));
	stop();
});

test("watches a friend's camera in the call itself", async () => {
	const { main, call, written, secure, stop } = await inCall();
	await secure(main, call.voice);
	main.film(shot(800, true));
	await wait(50);
	assert.equal(written.length, 0, 'no video until you ask for it');
	assert.ok(main.seen.some((x) => x.op === 15 && x.d[20] === 0 && x.d.any === 100));
	call.watchUser('2', 'camera');
	main.film(shot(2500, true));
	await until(() => written.length === 1, 'picture');
	assert.deepEqual(written[0].data, shot(2500, true));
	call.unwatch();
	await until(() => main.seen.filter((x) => x.op === 15).at(-1).d[20] === 0, 'stops the video');
	stop();
});

test('tries again when the connection does not open the first time', async () => {
	const { side, call, open, stop } = await inCall();
	side.web.once('connection', (socket) => socket.destroy());
	call.watchUser('2', 'screen');
	await open('guild:77:500:2', () => call.watch.stream);
	assert.equal(call.watch.stream.voice.tries, 0);
	stop();
});

test('says why a screen does not open', async () => {
	const { call, events, stop } = await inCall();
	call.watchUser('2', 'screen');
	call.event('STREAM_DELETE', { stream_key: 'guild:77:500:2', reason: 'stream_full' });
	assert.match(events.at(-1)[1], /Too many/);
	stop();
});

test('a shared picture arrives as blocks in the terminal, also zoomed', { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
	const { side, call, open, secure, stop } = await inCall({ screen: true });
	call.watchUser('2', 'screen');
	const { screen } = call.watch;
	screen.fit(40, 10);
	await open('guild:77:500:2', () => call.watch.stream);
	await secure(side, call.watch.stream.voice);
	const capture = new Capture({ inputs: [['-re', '-f', 'lavfi', '-i', 'color=red:size=640x360:rate=30,drawbox=x=320:w=320:h=360:color=blue:t=fill']], frame: (f) => side.film(f), failed: assert.fail });
	capture.start();
	await until(() => screen.last, 'a picture', 10000);
	const colours = () => {
		const { data, w, h } = screen.last;
		const at = (x) => [...data.subarray((Math.floor(h / 2) * w + x) * 3).subarray(0, 3)];
		return [at(4), at(w - 5)];
	};
	const [left, right] = colours();
	assert.ok(left[0] > 180 && left[2] < 70, `red on the left: ${left}`);
	assert.ok(right[2] > 180 && right[0] < 70, `blue on the right: ${right}`);
	assert.equal(screen.lines(true).length, 10);
	screen.move(2, 2, 0);
	await until(() => colours()[0][2] > 180, 'zoomed to the right side', 8000);
	capture.stop();
	stop();
});

test("the video header has nothing a viewer's app would change", { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
	const first = (input) =>
		new Promise((done, fail) => {
			const c = new Capture({ inputs: [['-f', 'lavfi', '-i', input]], failed: fail, frame: (f) => (c.stop(), done(nals(f))) });
			c.start();
		});
	const [plain, tagged] = await Promise.all([first('color=red:size=1920x1080:rate=30'), first('color=red:size=1920x1080:rate=30,format=bgra,setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr,setsar=1')]);
	const header = (list) => list.find((n) => (n[0] & 31) === 7).toString('hex');
	assert.equal(header(tagged), header(plain));
	assert.equal(tagged.filter((n) => (n[0] & 31) === 5).length, 1, 'one slice per picture');
});

test('video packets carry a rising counter, and another form is tried when the server refuses them', () => {
	const make = () => {
		const v = new Voice({ endpoint: 'x.discord.media:443', token: 't', server: '1', channel: '1', user: '1', session: 's', lib: {}, on() {} });
		Object.assign(v, { ready: true, from: Date.now(), mine: { ssrc: 8, rtx: 9 }, out: [] });
		v.seal = (h, d) => Buffer.concat([h, d]);
		v.toServer = (b) => v.out.push(b);
		return v;
	};
	const picture = Buffer.concat([Buffer.from([0, 0, 0, 1, 0x65]), Buffer.alloc(5000, 7)]);
	const flush = (v) => {
		clearTimeout(v.pacing);
		while (v.line.length || v.repeats.length) {
			v.paced = 0;
			v.credit = v.spare = 24;
			v.pace();
			clearTimeout(v.pacing);
		}
		v.pacing = null;
	};
	const v = make();
	v.film(picture);
	flush(v);
	v.repeat([...v.sent.keys()][0]);
	flush(v);
	const tags = (b) => {
		const out = {};
		const end = 16 + b.readUInt16BE(14) * 4;
		for (let i = 16; i < end && b[i]; i += (b[i] & 15) + 2) out[b[i] >> 4] = b.subarray(i + 1, i + 2 + (b[i] & 15));
		return out;
	};
	assert.ok(v.out.length > 5);
	assert.deepEqual(v.out.map((b) => tags(b)[5].readUInt16BE()), v.out.map((_, i) => i + 1));
	assert.equal(tags(v.out[0])[11].toString(), '100');
	assert.equal(tags(v.out.at(-1))[12].toString(), '100');
	const seen = [];
	for (let round = 0; round < 8; round++) {
		seen.push(v.report().way);
		for (let i = 0; i < 20; i++) v.film(picture);
		flush(v);
		const bare = !(v.out.at(-1)[0] & 16);
		if (!bare) for (const seq of [...v.sent.keys()].slice(-90)) v.repeat(seq);
		v.judge();
	}
	assert.deepEqual(seen.slice(0, 6), ['full', 'order and delay', 'small', 'delay', 'bare', 'bare']);
	v.stop();
});

test('sound: volume per person, hold to talk, noise removal', () => {
	const out = [];
	const sound = new Sound(lib, (opus) => out.push(!!opus), { volumes: { 2: 50 }, clean: false });
	const words = (b) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
	const loud = (pcm) => Math.sqrt(pcm.reduce((n, v) => n + v * v, 0) / pcm.length);
	const encoder = new lib.OpusEncoder(48000, 2, 2048);
	const play = () => {
		sound.mixer.clear();
		for (let i = 0; i < 8; i++) sound.hear({ user: '2', opus: encoder.encode(tone(440, 2, i), 960), seq: i });
		return loud(sound.mixer.take(960 * 7));
	};
	const half = play();
	sound.tune({ volumes: {}, clean: false }, false);
	const full = play();
	assert.ok(Math.abs(full / half - 2) < 0.2, `${full} / ${half}`);

	sound.tune({ hold: true, clean: false }, false);
	sound.voice(words(tone(300, 1)));
	assert.equal(out.at(-1), false);
	sound.press();
	sound.voice(words(tone(300, 1)));
	assert.equal(out.at(-1), true);
	sound.mute = true;
	sound.voice(words(tone(300, 1)));
	assert.equal(out.at(-1), false);

	sound.tune({ clean: true }, false);
	let level = 0;
	const noise = () => Int16Array.from({ length: 960 }, () => (level = level * 0.97 + (Math.random() - 0.5) * 400));
	let before = 0, after = 0;
	for (let i = 0; i < 100; i++) {
		const n = noise();
		const c = sound.denoiser.clean(n);
		if (i >= 50) [before, after] = [before + loud(n), after + loud(c)];
	}
	assert.ok(after < before / 20, `noise ${before} became ${after}`);
});
