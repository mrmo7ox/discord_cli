import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { canView } from '../src/api.js';
import { Chat, openUrl } from '../src/chat.js';
import { blocks, decodePng, download, fit, gifFrames } from '../src/picture.js';
import { clean, media, paint, width, wrap } from '../src/text.js';

const ME = { id: '1', username: 'me' }, SAM = { id: '2', username: 'sam', global_name: 'Sam' };
const G = '11', T = '21', V = '22', HIDDEN = '23', DM = '31';
const id = (at) => String((BigInt(at) - 1420070400000n) << 22n);
const calls = [], opened = [], sockets = [], identified = [];
let server, chat, input, output, done, next = Date.now() - 1000;
const store = { [T]: [], [DM]: [] };
const make = (channel_id, author, content, more = {}) => ({ id: id((next += 1)), channel_id, author, content, type: 0, mentions: [], ...more });
for (let i = 0; i < 70; i++) store[T].push(make(T, SAM, `old ${i}`));

const loads = [];
const click = (x, y) => input.write(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
const chunk = (name, data) => {
	const b = Buffer.alloc(data.length + 12);
	b.writeUInt32BE(data.length);
	b.write(name, 4, 'latin1');
	data.copy(b, 8);
	return b;
};
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0])), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 0, 255, 0, 2, 1, 1, 1, 0, 0, 5]))), chunk('IEND', Buffer.alloc(0))]);
const packed = (a, b) => {
	const bits = 4 | (a << 3) | (b << 6) | (5 << 9);
	return [2, 2, bits & 255, bits >> 8, 0];
};
const picture = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0];
const GIF = Buffer.from([...Buffer.from('GIF89a'), 2, 0, 1, 0, 0x81, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9, 0x21, 0xf9, 4, 4, 10, 0, 0, 0, ...picture, ...packed(0, 1), 0x21, 0xf9, 4, 5, 20, 0, 3, 0, ...picture, ...packed(3, 2), 0x3b]);

function frame(o) {
	const data = Buffer.from(JSON.stringify(o));
	const head = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
	return Buffer.concat([head, data]);
}
function unframe(buf, each) {
	while (buf.length >= 6) {
		let size = buf[1] & 127, at = 2;
		if (size === 126) (size = buf.readUInt16BE(2)), (at = 4);
		if (buf.length < at + 4 + size) break;
		const mask = buf.subarray(at, at + 4);
		const data = Buffer.from(buf.subarray(at + 4, at + 4 + size).map((b, i) => b ^ mask[i % 4]));
		if ((buf[0] & 15) === 1) each(JSON.parse(data.toString()));
		buf = buf.subarray(at + 4 + size);
	}
	return buf;
}
const emit = (t, d) => sockets.at(-1).write(frame({ op: 0, s: 5, t, d }));
const until = async (ok, what) => {
	for (let i = 0; i < 300; i++) {
		if (ok()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	assert.fail(`${what}\n${screen()}`);
};
const screen = () => chat.frame().lines.map((l) => l.replace(/\x1b\[[\d;]*m/g, '')).join('\n');
const sees = (text) => until(() => screen().includes(text), `not on screen: ${text}`);
const press = (keys) => input.write(keys);
const settle = () => new Promise((r) => setTimeout(r, 40));
const UP = '\x1b[A', DOWN = '\x1b[B';
const people = [{ id: '2', type: 1, user: SAM }, { id: '3', type: 1, user: { id: '3', username: 'zoe' } }, { id: '9', type: 2, user: { id: '9', username: 'blocked' } }];
const right = (x, y) => input.write(`\x1b[<2;${x};${y}M`);
const rowOf = (text) => screen().split('\n').findIndex((l) => l.includes(text)) + 1;
const did = (method, path) => calls.some((c) => c.method === method && c.path === path);

before(async () => {
	server = http.createServer(async (req, res) => {
		const parts = [];
		for await (const p of req) parts.push(p);
		const body = Buffer.concat(parts).toString('latin1');
		const url = new URL(req.url, 'http://x');
		calls.push({ method: req.method, path: url.pathname, body, type: req.headers['content-type'] });
		const reply = (o) => res.writeHead(o ? 200 : 204, { 'content-type': 'application/json' }).end(o && JSON.stringify(o));
		const p = url.pathname;
		if (p === '/users/@me') return reply(ME);
		if (p === '/users/@me/guilds') return reply([{ id: G, name: 'My Server' }, { id: '12', name: 'Owned', owner: true }]);
		if (p === '/users/@me/relationships' && req.method === 'GET') return reply(people);
		if (p.startsWith('/channels/') && p.endsWith('/invites')) return reply({ code: 'xyz' });
		if (p === '/users/@me/channels') return reply([{ id: DM, type: 1, recipients: [SAM], last_message_id: '5' }]);
		if (p === `/guilds/${G}`) return reply({ id: G, owner_id: '9', roles: [{ id: G, permissions: '1024' }] });
		if (p === `/guilds/${G}/members/1`) return reply({ roles: [] });
		if (p === `/guilds/${G}/channels`)
			return reply([{ id: '20', type: 4, name: 'talk', position: 0 }, { id: T, type: 0, name: 'general', position: 1, parent_id: '20' }, { id: V, type: 2, name: 'room', position: 0, parent_id: '20' }, { id: HIDDEN, type: 0, name: 'secret', position: 2, permission_overwrites: [{ id: G, allow: '0', deny: '1024' }] }]);
		if (p === '/users/@me/mentions') return reply([{ ...make('77', { id: '5', username: 'lina' }, 'look <@1>', { mentions: [ME], guild_id: G }), id: id(Date.now() - 3 * 86400000) }]);
		if (p === '/gifs/search') return reply([{ title: 'Happy cat', url: 'https://tenor.com/view/cat-1' }]);
		const m = /^\/channels\/(\d+)\/messages(?:\/(\d+))?/.exec(p);
		if (m && req.method === 'GET') {
			const [b, a] = [url.searchParams.get('before'), url.searchParams.get('after')];
			return reply((store[m[1]] ?? []).filter((x) => (!b || BigInt(x.id) < BigInt(b)) && (!a || BigInt(x.id) > BigInt(a))).slice(a ? 0 : -50).reverse());
		}
		if (m && !m[2] && req.method === 'POST') {
			const data = req.headers['content-type'].startsWith('multipart') ? { content: '', attachments: [{ filename: 'clip.mp4', content_type: 'video/mp4', url: 'https://cdn.discordapp.com/clip.mp4' }] } : JSON.parse(body);
			if (data.content === 'FAIL') return res.writeHead(403, { 'content-type': 'application/json' }).end('{}');
			const made = make(m[1], ME, data.content, { attachments: data.attachments });
			store[m[1]].push(made);
			return reply(made);
		}
		if (m && req.method === 'PATCH') return reply({ ...store[m[1]].find((x) => x.id === m[2]), content: JSON.parse(body).content, edited_timestamp: 'x' });
		reply(null);
	});
	server.on('upgrade', (req, socket) => {
		const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
		sockets.push(socket);
		socket.on('error', () => {});
		let rest = Buffer.alloc(0);
		socket.on('data', (d) => {
			rest = unframe(Buffer.concat([rest, d]), (o) => {
				identified.push(o);
				if (o.op === 2) socket.write(frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'abc', resume_gateway_url: process.env.DISCORD_GATEWAY_URL } }));
				if (o.op === 6) socket.write(frame({ op: 0, s: 6, t: 'RESUMED', d: {} }));
			});
		});
		socket.write(frame({ op: 10, d: { heartbeat_interval: 30000 } }));
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	process.env.DISCORD_API_URL = `http://127.0.0.1:${server.address().port}`;
	process.env.DISCORD_GATEWAY_URL = `ws://127.0.0.1:${server.address().port}/`;
	input = new PassThrough();
	output = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
	output.resume();
	chat = new Chat({ token: 'SECRET', input, output, open: (u) => opened.push(u), gateway: { firstWait: 20 }, pictures: { get: async (url) => (loads.push(url), url.includes('bad') ? Buffer.from('no') : url.includes('AAAAM') ? GIF : PNG) } });
	done = chat.run();
	await sees('My Server');
});
after(() => {
	chat.quit();
	for (const s of sockets) s.destroy();
	server.close();
	server.closeAllConnections();
});

test('opens a server: categories, no hidden channels, messages', async () => {
	assert.match(screen(), /Servers  Direct  Channels/);
	press('\r');
	await sees('# general');
	assert.match(screen(), /TALK/);
	assert.match(screen(), /~ room/);
	assert.doesNotMatch(screen(), /secret/);
	press('\r');
	await sees('old 69');
	assert.ok(identified.some((o) => o.op === 14 && o.d.guild_id === G));
});
test('shows live messages, edits, deletes, reactions and typing', async () => {
	await until(() => chat.live === 'live', 'live');
	const m = make(T, SAM, 'hello \x1b[2Jthere <@1>', { mentions: [ME] });
	emit('MESSAGE_CREATE', m);
	await sees('hello [2Jthere @me');
	emit('MESSAGE_UPDATE', { id: m.id, channel_id: T, content: 'changed', edited_timestamp: 'x' });
	await sees('changed');
	emit('MESSAGE_REACTION_ADD', { message_id: m.id, channel_id: T, user_id: '2', emoji: { name: 'ok' } });
	await sees('ok 1');
	emit('TYPING_START', { channel_id: T, user_id: '2', member: { user: SAM } });
	await sees('Sam is typing');
	emit('MESSAGE_DELETE', { id: m.id, channel_id: T });
	await until(() => !screen().includes('changed'), 'deleted');
	emit('MESSAGE_CREATE', make(DM, SAM, 'psst'));
	await sees('Sam: psst');
});
test('writes, mentions, replies, edits and deletes', async () => {
	press('hi @sam //x\r');
	await sees('hi <@2> //x'.replace('<@2>', '@someone'));
	assert.equal(JSON.parse(calls.findLast((c) => c.method === 'POST' && c.path.endsWith('/messages')).body).content, 'hi <@2> //x');
	press('\t\t');
	await until(() => chat.focus === 'messages', 'messages');
	press(UP);
	await settle();
	const target = chat.picked;
	press('r');
	await sees('Reply to Sam');
	press('sure\r');
	await until(() => chat.messages.at(-1).content === 'sure', 'reply sent');
	assert.equal(JSON.parse(calls.findLast((c) => c.path.endsWith('/messages') && c.method === 'POST').body).message_reference.message_id, target);
	press('\t\te');
	await sees('Edit');
	press(' yes\r');
	await until(() => chat.messages.at(-1).content === 'sure yes', 'edited');
	press('\t\td');
	await sees('Press it again');
	assert.ok(!calls.some((c) => c.method === 'DELETE'));
	press('d');
	await until(() => calls.some((c) => c.method === 'DELETE') && !screen().includes('sure yes'), 'deleted');
	press('\x1b');
	await until(() => chat.focus === 'write', 'back to writing');
});
test('keeps text typed while sending, keeps the order, and gives failed text back', async () => {
	press('first\rsecond\rthird');
	await until(() => chat.messages.at(-1).content === 'second', 'both sent');
	assert.equal(chat.messages.at(-2).content, 'first');
	assert.equal(chat.text.join(''), 'third');
	press('\x15FAIL\r');
	await sees("isn't allowed");
	assert.equal(chat.text.join(''), 'FAIL');
	press('\x15');
});
test('pastes several lines without sending, and a wrong command sends nothing', async () => {
	const count = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/messages')).length;
	const was = count();
	press('\x1b[200~one\rtwo\x1b[201~');
	await sees('one\u21b5two');
	press('\x15/nope\r');
	await sees('not a command');
	assert.equal(count(), was);
	press('\x15');
});
test('sends files and GIFs, opens voice rooms and invites', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'dc-'));
	writeFileSync(join(dir, 'clip.mp4'), 'VIDEODATA');
	press(`/file "${join(dir, 'clip.mp4')}"\r`);
	await sees('[video] clip.mp4');
	const up = calls.findLast((c) => c.type?.startsWith('multipart'));
	assert.match(up.body, /VIDEODATA/);
	assert.match(up.body, /filename="clip.mp4"/);
	rmSync(dir, { recursive: true });
	press('/gif happy\r');
	await sees('Happy cat');
	press('\r');
	await sees('https://tenor.com/view/cat-1');
	press('/voice\r');
	await until(() => opened.at(-1) === `https://discord.com/channels/${G}/${T}`, 'voice');
	press('/join discord.gg/abc\r');
	await until(() => opened.at(-1) === 'https://discord.gg/abc', 'invite');
	press('/join https://evil.example/x\r');
	await sees('Write it like /join');
});
test('loads older messages', async () => {
	assert.ok(!chat.messages.some((m) => m.content === 'old 0'));
	for (let i = 0; i < 8; i++) press('\x1b[5~'), await settle();
	await sees('old 0');
	press('\x1b[6~'.repeat(12));
	await settle();
});
test('opens a friend chat, and resumes after a lost connection', async () => {
	press('\t');
	await until(() => chat.focus === 'list', 'list');
	press('\x1b[D');
	await sees('@ Sam');
	assert.match(screen(), /FRIENDS[\s\S]*@ zoe/);
	assert.doesNotMatch(screen(), /blocked/);
	press('sam\r');
	await until(() => chat.channel.id === DM, 'dm');
	const n = sockets.length;
	sockets.at(-1).destroy();
	await until(() => sockets.length > n && chat.live === 'live', 'reconnect');
	assert.ok(identified.some((o) => o.op === 6 && o.d.session_id === 'abc'));
	emit('MESSAGE_CREATE', make(DM, SAM, 'back again'));
	await sees('back again');
});
test('every line fits the window, also a small one', () => {
	for (const [columns, rows] of [[140, 30], [120, 20], [100, 30], [50, 12], [30, 8]]) {
		Object.assign(output, { columns, rows });
		const { lines } = chat.frame();
		assert.equal(lines.length, rows);
		for (const l of lines) assert.ok(width(l.replace(/\x1b\[[\d;]*m/g, '')) <= columns);
	}
	Object.assign(output, { columns: 100, rows: 30 });
});
test('text and links are safe', () => {
	assert.equal(clean('a\x1b]0;x\x07\u202eb\r\nc'), 'a]0;xb\nc');
	assert.equal(width('\u{1f600}a\u4e2de\u0301'), 6);
	assert.deepEqual(wrap('aaa bbb cccccc', 5), ['aaa', 'bbb', 'ccccc', 'c']);
	assert.equal(paint([['', '\u4e2d\u4e2d']], 3), '\u4e2d ');
	for (const bad of ['file:///c:/x.exe', 'ms-settings:x']) assert.throws(() => openUrl(bad), /Only web links/);
});
test('knows which channels are visible', () => {
	const guild = { id: 'g', owner_id: 'o', roles: [{ id: 'g', permissions: '1024' }, { id: 'r', permissions: '0' }, { id: 'a', permissions: '8' }] };
	const hidden = { permission_overwrites: [{ id: 'g', allow: '0', deny: '1024' }, { id: 'r', allow: '1024', deny: '0' }] };
	const as = (...roles) => canView(guild, { user: { id: 'u' }, roles }, hidden);
	assert.deepEqual([as(), as('r'), as('a')], [false, true, true]);
});
test('reads PNG pictures and sizes them', () => {
	const p = decodePng(PNG);
	assert.deepEqual([p.at(0, 0), p.at(1, 0), p.at(0, 1), p.at(1, 1)], [[255, 0, 0], [0, 255, 0], [0, 1, 1], [0, 255, 5]]);
	assert.deepEqual(blocks(p, { cols: 2, rows: 1 }), ['\x1b[38;2;255;0;0;48;2;0;1;1m\u2580\x1b[38;2;0;255;0;48;2;0;255;5m\u2580\x1b[0m']);
	assert.match(blocks(p, { cols: 2, rows: 1 }, false)[0], /38;5;196;/);
	assert.deepEqual(fit(1920, 1080, 48, 14), { cols: 48, rows: 14 });
	assert.deepEqual(fit(100, 2000, 48, 14), { cols: 1, rows: 14 });
	assert.equal(fit(undefined, 5, 48, 14), null);
});
test('reads GIF frames, with see-through parts', () => {
	const got = [...gifFrames(GIF)].length;
	assert.equal(got, 2);
	const seen = [];
	for (const f of gifFrames(GIF)) seen.push([[...f.at(0, 0)], [...f.at(1, 0)], f.delay]);
	assert.deepEqual(seen, [[[255, 0, 0], [0, 255, 0], 100], [[255, 0, 0], [0, 0, 255], 200]]);
	assert.deepEqual([...gifFrames(GIF.subarray(0, 30))].length, 0);
});
test('pictures come only from Discord and Tenor', async () => {
	for (const bad of ['https://evil.example/a.png', 'http://media.discordapp.net/a.png', 'https://media.tenor.com.evil.example/a.gif']) await assert.rejects(download(bad, {}), /No preview/);
	const gif = { type: 'gifv', url: 'https://tenor.com/view/x-1', thumbnail: { url: 'https://media.tenor.com/abcAAAAe/x.png', proxy_url: 'https://images-ext-1.discordapp.net/x', width: 10, height: 10 } };
	assert.equal(media({ content: '', embeds: [gif] })[0].moving, 'https://media.tenor.com/abcAAAAM/x.gif');
});
test('shows pictures and moving GIFs in the chat, and a click enlarges or opens', async () => {
	const embed = { type: 'gifv', url: 'https://tenor.com/view/x-1', title: 'cat gif', thumbnail: { url: 'https://media.tenor.com/abcAAAAe/x.png', proxy_url: 'https://images-ext-1.discordapp.net/x', width: 40, height: 20 } };
	emit('MESSAGE_CREATE', make(DM, SAM, embed.url, { embeds: [embed] }));
	await sees('[GIF] cat gif');
	await until(() => screen().includes('\u2580'.repeat(40)), 'picture');
	assert.ok(!screen().includes('tenor.com/view/x-1'));
	const raw = () => chat.frame().lines.join('');
	await until(() => raw().includes('48;2;0;255;0'), 'first frame');
	await until(() => raw().includes('48;2;0;0;255'), 'second frame');
	emit('MESSAGE_CREATE', make(DM, SAM, '', { attachments: [{ filename: 'bad.png', content_type: 'image/png', url: 'https://cdn.discordapp.com/bad.png', proxy_url: 'https://media.discordapp.net/bad.png', width: 40, height: 20 }] }));
	await sees('no preview');
	const row = (text) => screen().split('\n').findIndex((l) => l.includes(text)) + 1;
	click(50, row('[GIF] cat gif'));
	await until(() => chat.overlay?.pic, 'enlarged');
	click(50, 5);
	await until(() => !chat.overlay, 'closed');
	emit('MESSAGE_CREATE', make(DM, SAM, '', { attachments: [{ filename: 'clip.mp4', content_type: 'video/mp4', url: 'https://cdn.discordapp.com/v.mp4', proxy_url: 'https://media.discordapp.net/v.mp4', width: 40, height: 20 }] }));
	await sees('[video] clip.mp4');
	click(50, row('[video] clip.mp4'));
	await until(() => opened.at(-1) === 'https://cdn.discordapp.com/v.mp4', 'video');
});
test('works with the mouse, also when its code arrives in two parts', async () => {
	click(3, 1);
	await until(() => chat.tab === 'servers', 'servers tab');
	input.write('\x1b[<0;5');
	await settle();
	input.write(';3M');
	await until(() => chat.tab === 'channels', 'server clicked');
	await sees('# general');
	click(5, screen().split('\n').findIndex((l) => l.includes('# general')) + 1);
	await until(() => chat.channel.id === T && chat.messages.length, 'channel clicked');
	assert.equal(chat.text.length, 0);
	await settle();
	input.write('\x1b[<64;60;10M');
	await until(() => chat.scroll === 3, 'wheel');
	emit('MESSAGE_CREATE', make('99', SAM, 'elsewhere', { guild_id: '12' }));
	await until(() => chat.frame() && chat.newServers.has('12'), 'unread server');
	click(12, 1);
	await until(() => chat.tab === 'direct', 'direct tab');
});
test('Esc leaves the writing line, and unfinished text stays with its chat', async () => {
	const open = async (c) => {
		await chat.openChannel(c);
		await settle();
	};
	const [general, dm] = [chat.rooms.get(G).items.find((x) => x.id === T), chat.tabs.direct.items.find((x) => x.id === DM)];
	await open(general);
	press('not finished');
	await settle();
	press('\x1b');
	await until(() => chat.focus === 'list', 'list');
	await open(dm);
	assert.equal(chat.text.join(''), '');
	await open(general);
	assert.equal(chat.text.join(''), 'not finished');
	press('\x15');
	await settle();
});
test('shows shortcuts and news at the right end', async () => {
	Object.assign(output, { columns: 140, rows: 30 });
	assert.match(screen().split('\n')[0], /\*?News $/);
	assert.match(screen(), /EVERYWHERE[\s\S]*Shift\+drag +select text/);
	input.write('\x1b[<65;130;10M'.repeat(8));
	await until(() => screen().includes('/logout') && screen().includes('something new'), 'keys scrolled');
	click(138, 1);
	await until(() => chat.sideTab === 'news' && chat.focus === 'side', 'news');
	await sees('lina');
	assert.match(screen(), /in My Server: look @me/);
	chat.awake = true;
	emit('MESSAGE_REACTION_ADD', { message_id: '1', message_author_id: '1', channel_id: DM, user_id: '2', emoji: { name: 'ok' } });
	people.push({ id: '8', type: 3, user: { id: '8', username: 'omar' } });
	emit('RELATIONSHIP_ADD', { id: '8', type: 3, user: { id: '8', username: 'omar' } });
	emit('CALL_CREATE', { channel_id: DM });
	await sees('sent you a friend request');
	await sees('reacted ok to your message');
	await sees('is calling');
	const at = (text) => screen().split('\n').findIndex((l) => l.includes(text)) + 1;
	click(120, at('friend request'));
	await sees('Accept friend request');
	press(DOWN + '\r');
	await until(() => calls.some((c) => c.method === 'DELETE' && c.path === '/users/@me/relationships/8'), 'refused');
	await until(() => !chat.news.some((n) => n.request), 'request gone from news');
	click(120, at('reacted ok'));
	await until(() => chat.channel.id === DM, 'news opens the chat');
	click(138, 1);
	await until(() => chat.sideTab === null, 'closed');
	const count = chat.news.length;
	emit('MESSAGE_CREATE', make(DM, SAM, 'seen already'));
	await sees('seen already');
	assert.equal(chat.news.length, count);
	emit('MESSAGE_CREATE', make(T, SAM, 'hey <@1>', { mentions: [ME], guild_id: G }));
	await until(() => screen().split('\n')[0].endsWith('*News '), 'new mark');
	Object.assign(output, { columns: 90, rows: 24 });
	press('\x1b[15~');
	await sees('hey @me');
	assert.ok(!screen().includes('seen already'));
	press('\x1b');
	await sees('seen already');
	Object.assign(output, { columns: 100, rows: 30 });
});
test('stays fast with a long chat', () => {
	for (let i = 0; i < 430; i++) chat.put(make(T, SAM, `some words in a message ${i} `.repeat(6)));
	chat.frame();
	const start = performance.now();
	for (let i = 0; i < 100; i++) chat.frame();
	const each = (performance.now() - start) / 100;
	console.log(`one draw: ${each.toFixed(2)} ms`);
	assert.ok(each < 15);
});
test('right-click actions on messages: nothing is deleted without a yes', async () => {
	await chat.openChannel(chat.rooms.get(G).items.find((x) => x.id === T));
	press('mine to delete\r');
	await until(() => chat.messages.at(-1).content === 'mine to delete', 'sent');
	const { id: gone } = chat.messages.at(-1);
	const path = `/channels/${T}/messages/${gone}`;
	await settle();
	right(60, rowOf('mine to delete'));
	await sees('Copy text');
	assert.ok(!screen().includes('Block'));
	click(60, rowOf(' Delete '));
	await sees('Delete this message for everyone?');
	press('\r');
	await until(() => !chat.overlay, 'said no');
	assert.ok(!did('DELETE', path));
	press('\x1b[17~');
	await sees('Copy text');
	click(60, rowOf(' Delete '));
	await sees('Yes, delete');
	click(60, rowOf('Yes, delete'));
	await until(() => did('DELETE', path) && !screen().includes('mine to delete'), 'deleted');
	right(60, rowOf('old 60'));
	await sees('Block: Sam');
	press('\x1b');
	await until(() => !chat.overlay, 'closed');
});
test('people: remove, add and close a chat', async () => {
	chat.show('direct');
	await sees('@ Sam');
	right(5, rowOf('@ zoe'));
	await sees('Remove friend');
	press(DOWN + '\r');
	await sees('Remove zoe from your friends?');
	assert.ok(!did('DELETE', '/users/@me/relationships/3'));
	people.splice(people.findIndex((r) => r.id === '3'), 1);
	press(DOWN + '\r');
	await until(() => did('DELETE', '/users/@me/relationships/3') && !screen().includes('@ zoe'), 'removed');
	right(5, rowOf('@ Sam'));
	await sees('Close chat (keeps the messages)');
	press('\x1b');
	await until(() => !chat.overlay, 'closed');
	chat.focus = 'write';
	press('/friend @Zoe\r');
	await until(() => calls.some((c) => c.method === 'POST' && c.path === '/users/@me/relationships' && c.body.includes('"zoe"')), 'asked');
});
test('leaves a server only after yes, and never offers it to the owner', async () => {
	chat.show('servers');
	await sees('Owned');
	right(5, rowOf('Owned'));
	await sees('Mark as read');
	assert.ok(!screen().includes('Leave server'));
	press('\x1b');
	await until(() => !chat.overlay, 'closed');
	right(5, rowOf('My Server'));
	await sees('Leave server');
	click(60, rowOf('Leave server'));
	await sees('Leave My Server?');
	press('\x1b');
	await until(() => !chat.overlay, 'not left');
	assert.ok(!did('DELETE', `/users/@me/guilds/${G}`));
	chat.focus = 'list';
	press('\x1b[3~');
	await sees('Leave My Server?');
	press(DOWN + '\r');
	await until(() => did('DELETE', `/users/@me/guilds/${G}`) && screen().includes('You left My Server.') && !chat.tabs.servers.items.some((x) => x.id === G), 'left');
	assert.equal(chat.channel, null);
	emit('GUILD_CREATE', { id: '13', name: 'New Place' });
	await sees('New Place');
});
test('quits and gives the terminal back', async () => {
	press('\x03');
	await done;
	assert.equal(chat.gateway.stopped, true);
});
