import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Call } from '../src/call.js';
import { hchacha, MODES } from '../src/cipher.js';
import { native } from '../src/native.js';
import { Gate, Mixer, Sound, stretch } from '../src/sound.js';
import { voiceUrl } from '../src/voice.js';
import { FakeVoice, pitch, tone } from './fake-voice.js';

process.env.DISCORD_GATEWAY_URL = 'ws://127.0.0.1:1/';
const lib = native();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => {
	for (let i = 0; i < 400; i++) {
		if (ok()) return;
		await wait(10);
	}
	assert.fail(what);
};
const words = (b) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));

async function talk(options) {
	const server = new FakeVoice({ channel: '500', ...options });
	await server.start();
	const sent = [], events = [];
	const gateway = { session: 'abc', voice: (...a) => sent.push(a) };
	const call = new Call({
		item: { id: '500', label: 'Sam' }, me: '1', gateway, lib, on: (type, data) => events.push([type, data]),
		makeSound: (...a) => Object.assign(new Sound(...a), { start: () => [] })
	});
	call.start();
	assert.deepEqual(sent[0], [null, '500', false, false]);
	call.event('VOICE_STATE_UPDATE', { user_id: '1', channel_id: '500', session_id: 'abc' });
	call.event('VOICE_SERVER_UPDATE', { channel_id: '500', endpoint: server.endpoint, token: 'T' });
	await until(() => call.state === 'on', 'connected');
	return { server, call, sent, events };
}

for (const mode of MODES)
	for (const dave of [1, 0])
		test(`two people hear each other (${mode}, ${dave ? 'end-to-end encrypted' : 'old rooms'})`, async () => {
			const { server, call, events } = await talk({ mode, dave });
			assert.equal(server.url, '/1543348873626652804?v=8');
			const who = server.seen.find((x) => x.op === 0).d;
			assert.deepEqual([who.server_id, who.user_id, who.session_id, who.token, who.max_dave_protocol_version], ['500', '1', 'abc', 'T', 1]);
			if (dave) {
				call.sound.voice(words(tone(440, 1)));
				await wait(50);
				assert.equal(server.heard.length + server.plain, 0, 'nothing is sent before it can be encrypted');
			}
			server.join();
			if (dave) await until(() => server.secure && call.voice.mls.ready && !call.voice.steps.size, 'secured');
			await wait(50);
			for (let i = 0; i < 12; i++) {
				call.sound.voice(words(tone(440, 1, i)));
				server.speak(tone(880, 2, i));
			}
			await until(() => server.heard.length >= 11, 'the friend hears me');
			assert.equal(server.plain, 0);
			assert.ok(Math.abs(pitch(server.heard.at(-1)) - 440) < 30, `440 was ${pitch(server.heard.at(-1))}`);
			await until(() => call.sound.mixer.people.get('2')?.size >= 960 * 10, 'I hear the friend');
			assert.ok(call.isSpeaking('2') && call.isSpeaking('1'));
			const out = Buffer.from(call.sound.mixer.take(960 * 9).buffer).subarray(960 * 4 * 5);
			assert.ok(Math.abs(pitch(out) - 880) < 30, `880 was ${pitch(out)}`);
			assert.equal(server.seen.filter((x) => x.op === 5 && x.d.speaking).length, 1);
			const before = server.heard.length;
			call.set({ mute: true });
			for (let i = 0; i < 5; i++) call.sound.voice(words(tone(440, 1)));
			await until(() => server.silence, 'silence after mute');
			assert.equal(server.heard.length, before, 'nothing is sent while muted');
			call.end();
			assert.ok(events.some(([t]) => t === 'ended'));
			server.stop();
		});

test('comes back after a lost connection, and ends when Discord ends the call', async () => {
	const { server, call, events } = await talk({});
	server.socket.destroy();
	await until(() => server.seen.some((x) => x.op === 7), 'resumed');
	assert.equal(server.seen.find((x) => x.op === 7).d.session_id, 'abc');
	assert.equal(call.state, 'on');
	await until(() => server.seen.filter((x) => x.op === 3).length > 2, 'heartbeats');
	call.event('VOICE_STATE_UPDATE', { user_id: '1', channel_id: null, session_id: 'abc' });
	assert.equal(call.state, 'ended');
	assert.match(events.at(-1)[1], /disconnected/);
	server.stop();
});
test('leaves alone calls on other devices, and stops when one takes over', async () => {
	const { server, call, sent } = await talk({});
	call.event('VOICE_STATE_UPDATE', { user_id: '1', channel_id: null, session_id: 'phone' });
	assert.equal(call.state, 'on');
	const count = sent.length;
	call.event('VOICE_STATE_UPDATE', { user_id: '1', channel_id: '7', session_id: 'phone' });
	assert.equal(call.state, 'ended');
	assert.equal(sent.length, count);
	server.stop();
});
test('reads voice server addresses, and a bad one ends the call without a crash', async () => {
	assert.equal(voiceUrl('c-fra1.discord.media:443'), 'wss://c-fra1.discord.media:443/?v=8');
	assert.equal(voiceUrl('weu.discord.media:443/1543348873626652804'), 'wss://weu.discord.media:443/1543348873626652804?v=8');
	assert.equal(voiceUrl('wss://voice-1.example.net:2053/'), 'wss://voice-1.example.net:2053/?v=8');
	for (const bad of ['a@b.example', 'a.example?x', '', 'ws://a.example']) assert.throws(() => voiceUrl(bad));
	const { server, call, events } = await talk({});
	call.event('VOICE_SERVER_UPDATE', { channel_id: '500', endpoint: 'a b', token: 'T' });
	assert.equal(call.state, 'ended');
	assert.match(events.at(-1)[1], /The call failed: .*: a b$/);
	server.stop();
});
test('matches the published xchacha20 test value', () => {
	assert.equal(hchacha(Buffer.from([...Array(32).keys()]), Buffer.from('000000090000004a0000000031415927', 'hex')).toString('hex'), '82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc');
});
test('mixes people, skips old packets and keeps the delay short', () => {
	const mixer = new Mixer(lib);
	const encoder = new lib.OpusEncoder(48000, 2, 2048);
	const loud = Buffer.alloc(3840);
	for (let i = 0; i < 1920; i++) loud.writeInt16LE(i % 200 < 100 ? 30000 : -30000, i * 2);
	for (const user of ['a', 'b']) for (let i = 0; i < 30; i++) mixer.add({ user, opus: encoder.encode(loud, 960), seq: (65530 + i) & 0xffff });
	assert.ok(mixer.people.get('a').size <= 960 * 12);
	const size = mixer.people.get('a').size;
	mixer.add({ user: 'a', opus: encoder.encode(loud, 960), seq: 65529 });
	assert.equal(mixer.people.get('a').size, size);
	const out = mixer.take(960);
	assert.equal(out.length, 1920);
	assert.ok(Math.max(...out) <= 32767 && Math.min(...out) >= -32768);
	assert.equal(stretch(new Int16Array(882), 1, 960).length, 960);
	assert.deepEqual([...stretch(Int16Array.from([0, 100]), 1, 3)], [0, 50, 100]);
});
test('the microphone opens for a voice and not for quiet noise', () => {
	const gate = new Gate();
	const noise = () => Int16Array.from({ length: 960 }, () => Math.random() * 120 - 60);
	for (let i = 0; i < 50; i++) assert.equal(gate.open(noise()), false);
	assert.equal(gate.open(words(tone(300, 1))), true);
	assert.equal(gate.open(noise()), true);
	for (let i = 0; i < 25; i++) gate.open(noise());
	assert.equal(gate.open(noise()), false);
});
