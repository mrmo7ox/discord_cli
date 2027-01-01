import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { bumpNow, check } from '../src/bump.js';
import { awake, parseHours, parseWait, pickWait } from '../src/schedule.js';
import { getToken, load, loadEnv, takeLock, update } from '../src/store.js';

const G = '111111111111111111', C = '222222222222222222', DISBOARD = '302050872383242240';
const home = mkdtempSync(join(tmpdir(), 'discord-cli-'));
const fast = { tries: 3, every: 10 };
let server, messages, sent, confirm, status;
const message = (at, author = DISBOARD) => ({ id: String((BigInt(at) - 1420070400000n) << 22n), author: { id: author }, embeds: [{ description: 'Bump done!' }], interaction_metadata: { user: { username: 'sam' } } });

before(async () => {
	server = http.createServer(async (req, res) => {
		let body = '';
		for await (const part of req) body += part;
		const reply = (code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(data && JSON.stringify(data));
		if (status) return reply(status, { retry_after: 1 });
		if (req.url === '/interactions') {
			sent.push(JSON.parse(body));
			if (confirm) messages.unshift(message(Date.now()));
			return res.writeHead(204).end();
		}
		if (req.url === '/users/@me/guilds') return reply(200, [{ id: G, name: 'My Server' }]);
		if (req.url.endsWith('/channels')) return reply(200, [{ id: C, name: 'bump', type: 0, position: 0 }]);
		reply(200, messages);
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	process.env.DISCORD_API_URL = `http://127.0.0.1:${server.address().port}`;
	process.env.DISCORD_CLI_HOME = home;
	process.env.DISCORD_TOKEN = '';
});
after(() => (server.close(), rmSync(home, { recursive: true, force: true })));
beforeEach(() => {
	[messages, sent, confirm, status] = [[], [], true, 0];
	update((c) => Object.assign(c, { token: 't', servers: [{ guild: G, channel: C, name: 'My Server', channelName: 'bump', waitMin: 120, waitMax: 150, from: 0, to: 24, nextAt: 0, lastId: '', bumps: 0 }] }));
});
const s = () => load().servers[0];
const mins = () => (s().nextAt - Date.now()) / 60000;
const cli = (...args) =>
	new Promise((done) => {
		const p = spawn(process.execPath, ['bin/discord-cli.js', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
		let out = '';
		p.stdout.on('data', (d) => (out += d));
		p.stderr.on('data', (d) => (out += d));
		p.on('close', (code) => done({ code, out }));
	});

test('reads waits and hours', () => {
	assert.deepEqual(parseWait('2:00-2:30'), { waitMin: 120, waitMax: 150 });
	assert.deepEqual(parseWait('130'), { waitMin: 130, waitMax: 130 });
	for (const bad of ['119', '150-120', '1441', 'x', '', '120-', '120-130-140']) assert.throws(() => parseWait(bad), { name: 'UserError' }, bad);
	assert.deepEqual(parseHours('all'), { from: 0, to: 24 });
	for (const bad of ['9', '24-3', '9-25', '5-5', '']) assert.throws(() => parseHours(bad), { name: 'UserError' }, bad);
	assert.ok(awake({ from: 22, to: 6 }, 23) && awake({ from: 22, to: 6 }, 5) && !awake({ from: 22, to: 6 }, 12) && !awake({ from: 9, to: 17 }, 17));
	const all = Array.from({ length: 2000 }, () => pickWait({ waitMin: 120, waitMax: 150 }) / 60000);
	assert.ok(Math.min(...all) >= 120 && Math.max(...all) <= 150 && Math.max(...all) - Math.min(...all) > 25);
});
test('bumps once, only through DISBOARD, and counts it once', async () => {
	await check('t', s(), () => {}, fast);
	await check('t', s(), () => {}, fast);
	assert.equal(sent.length, 1);
	assert.deepEqual([sent[0].application_id, sent[0].guild_id, sent[0].channel_id, sent[0].data.name], [DISBOARD, G, C, 'bump']);
	assert.equal(s().bumps, 1);
	assert.ok(mins() > 119 && mins() <= 150);
});
test("doesn't bump when someone already did, or when paused or asleep", async () => {
	messages = [message(Date.now() - 30 * 60000)];
	await check('t', s(), () => {}, fast);
	assert.ok(mins() > 89 && mins() <= 120);
	messages = [];
	const hour = new Date().getHours();
	await check('t', { ...s(), nextAt: 0, from: (hour + 2) % 24, to: ((hour + 3) % 24) || 24 }, () => {}, fast);
	await check('t', { ...s(), nextAt: 0, paused: true }, () => {}, fast);
	assert.equal(sent.length, 0);
});
test('reports a bump that is not confirmed and tries again later', async () => {
	confirm = false;
	messages = [message(Date.now(), '999')];
	const said = [];
	await check('t', s(), (_, text) => said.push(text), fast);
	assert.match(said[0], /didn't confirm/);
	assert.equal(s().bumps, 0);
	assert.ok(s().problem && mins() > 14 && mins() <= 15);
	await assert.rejects(bumpNow('t', s(), fast), /didn't confirm/);
});
test('stops on a refused token, waits on other errors', async () => {
	status = 401;
	await assert.rejects(check('t', s(), () => {}, fast), { status: 401 });
	status = 429;
	await check('t', s(), () => {}, fast);
	assert.ok(mins() > 14);
});
test('uses the token from .env first, and never saves it', async () => {
	const file = join(home, 'test.env');
	writeFileSync(file, '# note\nDISCORD_TOKEN="from-env"\n');
	delete process.env.DISCORD_TOKEN;
	try {
		loadEnv(join(home, 'missing.env'));
		assert.equal(getToken(), 't');
		loadEnv(file);
		assert.equal(getToken(), 'from-env');
		update((c) => c);
		assert.equal(load().token, 't');
		assert.match((await cli('login')).out, /\.env file is used/);
		assert.match((await cli('logout')).out, /still has a token/);
		assert.equal((await cli('bump')).code, 0);
	} finally {
		process.env.DISCORD_TOKEN = '';
	}
	assert.equal(getToken(), '');
});
test('only one can run', () => {
	const release = takeLock();
	assert.throws(takeLock, /already running/);
	release();
	takeLock()();
});
test('commands work from the terminal', async () => {
	update((c) => (c.servers = []));
	const add = await cli('add', '--server', G, '--channel', C, '--wait', '2:00-3:00', '--hours', 'all');
	assert.equal(add.code, 0, add.out);
	assert.deepEqual([s().waitMin, s().waitMax, s().from, s().to], [120, 180, 0, 24]);
	const bump = await cli('bump', 'my');
	assert.equal(bump.code, 0, bump.out);
	assert.match(bump.out, /confirmed/);
	await cli('pause');
	assert.equal(s().paused, true);
	const list = await cli('list');
	assert.match(list.out, /My Server[\s\S]*2:00 to 3:00 \(random\), all day[\s\S]*paused, 1 bumps/);
	assert.equal((await cli('nope')).code, 1);
	await cli('logout');
	assert.equal(load().token, '');
	assert.match((await cli('start')).out, /Log in first/);
});
