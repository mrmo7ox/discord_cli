import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import * as api from './api.js';
import { bumpNow, run } from './bump.js';
import { Chat } from './chat.js';
import { native } from './native.js';
import { Sound } from './sound.js';
import { oneLine } from './text.js';
import { describe, parseHours, parseWait } from './schedule.js';
import { dir, envToken, getToken, load, loadEnv, note, takeLock, update, updateServer } from './store.js';

const { UserError } = api;
const HELP = `discord-cli: Discord in the terminal

  discord-cli                 open Discord: servers, friends, chats, pictures
  discord-cli login           connect your account

Bump servers on DISBOARD:
  discord-cli add             add a server
  discord-cli start           keep bumping until you press Ctrl+C
  discord-cli list            your servers and when they are next
  discord-cli bump [name]     bump now
  discord-cli pause [name]    stop bumping a server
  discord-cli resume [name]   start again
  discord-cli remove [name]   take a server off the list
  discord-cli logout          delete the saved token
  discord-cli sound           check the microphone and speakers

Without questions: discord-cli add --server ID --channel ID --wait 2:00-2:30 --hours all`;

async function ask(question, fallback = '') {
	if (!process.stdin.isTTY) throw new UserError(`An answer is needed: ${question}. Open this in a normal terminal.`);
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	rl.on('SIGINT', () => process.exit(130));
	try {
		return (await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim() || fallback;
	} finally {
		rl.close();
	}
}

function askHidden(question) {
	const input = process.stdin;
	if (!input.isTTY) throw new UserError('Open this in a normal terminal to log in.');
	process.stdout.write(`${question}: `);
	return new Promise((done) => {
		let text = '';
		const finish = () => {
			input.off('data', read);
			input.setRawMode(false);
			input.pause();
			process.stdout.write('\n');
		};
		const read = (data) => {
			for (const ch of data.toString('utf8')) {
				if (ch === '\u0003') return finish(), process.exit(130);
				if (ch === '\r' || ch === '\n') return finish(), done(text.trim());
				if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
				else if (ch >= ' ') text += ch;
			}
		};
		input.setRawMode(true);
		input.resume();
		input.on('data', read);
	});
}

async function choose(title, items, label) {
	if (!items.length) throw new UserError('Nothing to choose from.');
	console.log(`\n${title}`);
	items.forEach((x, i) => console.log(`  ${i + 1}. ${label(x)}`));
	for (;;) {
		const n = Number(await ask('Number'));
		if (items[n - 1]) return items[n - 1];
		console.log(`Choose a number from 1 to ${items.length}.`);
	}
}

async function askValid(question, fallback, parse) {
	for (;;) {
		try {
			return parse(await ask(question, fallback));
		} catch (e) {
			if (e.name !== 'UserError' || !process.stdin.isTTY) throw e;
			console.log(e.message);
		}
	}
}

function token() {
	const t = getToken();
	if (!t) throw new UserError('Log in first: discord-cli login, or put DISCORD_TOKEN in the .env file');
	return t;
}

async function pick(name) {
	const { servers } = load();
	if (!servers.length) throw new UserError('No servers yet. Add one: discord-cli add');
	if (!name) return servers.length === 1 ? servers[0] : choose('Which server?', servers, (s) => s.name);
	const want = name.toLowerCase();
	const exact = servers.filter((s) => s.guild === name || s.name.toLowerCase() === want);
	const found = exact.length ? exact : servers.filter((s) => s.name.toLowerCase().includes(want));
	if (found.length !== 1) throw new UserError(found.length ? `More than one server matches "${name}".` : `No server matches "${name}".`);
	return found[0];
}

const commands = {
	sound() {
		const sound = new Sound(native(), () => {});
		for (const [kind, name] of [['in', 'Microphone'], ['out', 'Speakers']]) {
			let found = 'not found';
			try {
				found = oneLine(sound.device(kind).name);
			} catch {}
			console.log(`${name.padEnd(12)}${found}`);
		}
	},
	async login() {
		if (envToken()) throw new UserError('The token in the .env file is used. Remove it there to log in here.');
		console.log("Automating a personal account is against Discord's rules, and Discord can ban the account.");
		console.log('The token gives full access to the account. Only use your own, and never send it to anyone.');
		const t = (await askHidden('Paste your Discord token (it stays hidden)')).replace(/^"|"$/g, '');
		if (!t) throw new UserError('No token given.');
		const user = await api.me(t);
		update((c) => Object.assign(c, { token: t, account: user.name }));
		console.log(`Logged in as ${user.name}. Saved on this computer in ${dir()}`);
	},
	logout() {
		update((c) => Object.assign(c, { token: '', account: '' }));
		console.log('The saved token is deleted.');
		if (envToken()) console.log('The .env file still has a token. Delete it there to log out completely.');
	},
	async add(_, flags) {
		const t = token();
		const all = await api.guilds(t);
		const guild = flags.server ? all.find((g) => g.id === flags.server) : await choose('Server', all, (g) => g.name);
		if (!guild) throw new UserError("This account isn't in that server.");
		const list = await api.channels(t, guild.id);
		const channel = flags.channel ? list.find((c) => c.id === flags.channel) : await choose('Bump channel', list, (c) => `#${c.name}`);
		if (!channel) throw new UserError('That channel is not in the server.');
		const wait = flags.wait ? parseWait(flags.wait) : await askValid('Wait after a bump, like 2:00 or 2:00-2:30 for random', '2:00', parseWait);
		const hours = flags.hours ? parseHours(flags.hours) : await askValid('Hours, like 9-24, or all', 'all', parseHours);
		await api.lastBump(t, channel.id);
		const s = { guild: guild.id, name: guild.name, channel: channel.id, channelName: channel.name, ...wait, ...hours, paused: false, nextAt: 0, lastId: '', problem: '' };
		update((c) => {
			const old = c.servers.find((x) => x.guild === s.guild);
			if (old) Object.assign(old, s);
			else c.servers.push({ ...s, bumps: 0 });
		});
		console.log(`Saved ${s.name}: ${describe(s)}. Start bumping with: discord-cli start`);
	},
	list() {
		const { servers, account } = load();
		console.log(envToken() ? 'Account: the token in .env' : account ? `Account: ${account}` : 'Not logged in.');
		if (!servers.length) console.log('No servers yet.');
		for (const s of servers) {
			const next = s.paused ? 'paused' : s.nextAt > Date.now() ? `next ${new Date(s.nextAt).toLocaleString()}` : 'ready when started';
			console.log(`\n${s.name} (#${s.channelName})\n  ${describe(s)}\n  ${next}, ${s.bumps ?? 0} bumps sent${s.problem ? `\n  Problem: ${s.problem}` : ''}`);
		}
	},
	async bump([name]) {
		const t = token();
		const s = await pick(name);
		console.log(`Bumping ${s.name}...`);
		await bumpNow(t, s);
		console.log('DISBOARD confirmed the bump.');
	},
	async pause([name]) {
		const s = await pick(name);
		updateServer(s.guild, { paused: true });
		console.log(`${s.name} is paused.`);
	},
	async resume([name]) {
		const s = await pick(name);
		updateServer(s.guild, { paused: false });
		console.log(`${s.name} is on again.`);
	},
	async remove([name]) {
		const s = await pick(name);
		update((c) => (c.servers = c.servers.filter((x) => x.guild !== s.guild)));
		console.log(`${s.name} is off the list.`);
	},
	async start() {
		token();
		if (!load().servers.length) throw new UserError('No servers yet. Add one: discord-cli add');
		const release = takeLock();
		const stop = new AbortController();
		const end = () => stop.abort();
		process.once('SIGINT', end);
		process.once('SIGTERM', end);
		try {
			commands.list();
			console.log('\nRunning. Keep this window open. Press Ctrl+C to stop.');
			await run((s, text) => console.log(`${new Date().toLocaleTimeString()}  ${s.name}: ${text}`), { signal: stop.signal });
			console.log('\nStopped.');
		} finally {
			process.off('SIGINT', end);
			process.off('SIGTERM', end);
			release();
		}
	}
};

async function open() {
	if (!process.stdout.isTTY) throw new UserError('Open this in a normal terminal.');
	if (typeof WebSocket === 'undefined') throw new UserError('Node.js 22 or newer is needed. Install the LTS version from https://nodejs.org');
	for (;;) {
		try {
			if (!getToken()) await commands.login();
			if ((await new Chat({ token: getToken(), settings: load().call, voice: { note }, save: (call) => update((c) => void (c.call = call)) }).run()) === 'logout') commands.logout();
			return;
		} catch (e) {
			if (e.status !== 401) throw e;
			if (envToken()) throw new UserError('Discord refused the token in the .env file. Put a new one there.');
			console.log(`${e.message}\n`);
			if (load().token) update((c) => Object.assign(c, { token: '', account: '' }));
		}
	}
}

export async function main(argv) {
	loadEnv();
	let parsed;
	try {
		const option = { type: 'string' };
		parsed = parseArgs({ args: argv, allowPositionals: true, options: { server: option, channel: option, wait: option, hours: option, help: { type: 'boolean', short: 'h' } } });
	} catch (e) {
		throw new UserError(`${e.message}\n\n${HELP}`);
	}
	const { values, positionals: [command, ...rest] } = parsed;
	if (values.help || command === 'help') return console.log(HELP);
	if (!command) return process.stdin.isTTY ? open() : console.log(HELP);
	if (!Object.hasOwn(commands, command)) throw new UserError(`Unknown command "${command}".\n\n${HELP}`);
	await commands[command](rest.length ? [rest.join(' ')] : [], values);
}
