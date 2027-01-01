import { spawn } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import * as api from './api.js';
import { Call } from './call.js';
import { Calls, signs } from './calls.js';
import { Gateway } from './gateway.js';
import { fit, Pictures } from './picture.js';
import { checkFfmpeg, screens } from './video.js';
import { clean, content, graphemes, media, messageLines, nameOf, oneLine, paint, width, wrap } from './text.js';

const { UserError } = api;
const CATCH_UP = 30_000;
const KEEP = 500;
const CHATS = 20;
const FRESH = 5 * 60_000;
const WHEEL = 3;
const PICTURE = { cols: 48, rows: 14 };
const TABS = [['servers', 'Servers'], ['direct', 'Direct'], ['channels', 'Channels']];
const SIDE = 34;
const SIDE_FROM = 120;
const SIDE_TABS = [['keys', 'Keys'], ['people', 'People'], ['calls', 'Calls'], ['news', 'News']];
const DOTS = { online: ['32', '\u25cf'], idle: ['33', '\u25cf'], dnd: ['31', '\u25cf'], offline: ['dim', '\u25cb'] };
const SIDE_BAR = SIDE_TABS.reduce((n, [, name]) => n + name.length + 2, 0);
const NEWS = 100;
const RING_EVERY = 3000;
const RING_FOR = 60_000;
const CALL_ROWS = 300;
const VIDEO_EVERY = 66;
const PAN = 0.5;
const KEYS = [
	['EVERYWHERE'],
	['Mouse', 'click anything'],
	['Wheel', 'scroll'],
	['Shift+drag', 'select text'],
	['Tab', 'next part'],
	['F1 F2 F3', 'left tabs'],
	['F4', 'keys, on or off'],
	['F5', 'news, on or off'],
	['Right-click', 'actions'],
	['F6', 'actions'],
	['F7', 'people, on or off'],
	['F8', 'calls, on or off'],
	['F9', 'call, join or answer'],
	['F10', 'mute, or hold to talk'],
	['Ctrl+C', 'quit'],
	['LIST'],
	['Up Down', 'choose'],
	['Enter', 'open'],
	['Left Right', 'change tab'],
	['Letters', 'search'],
	['Delete', 'leave or remove'],
	['Esc', 'go back'],
	['MESSAGES'],
	['Up Down', 'choose'],
	['PgUp PgDn', 'scroll'],
	['r', 'reply'],
	['o', 'open file or link'],
	['v', 'big picture'],
	['+', 'react'],
	['e', 'edit yours'],
	['d d', 'delete yours'],
	['WRITING'],
	['Enter', 'send'],
	['Ctrl+N', 'new line'],
	['@name', 'mention'],
	['Esc', 'back to the list'],
	['/file PATH', 'send a file'],
	['/gif WORDS', 'send a GIF'],
	['/join LINK', 'server invite'],
	['/friend WHO', 'add a friend'],
	['/call', 'call or join'],
	['/join', 'join the active call'],
	['/mute', 'microphone on or off'],
	['/deafen', 'sound on or off'],
	['/hangup', 'leave the call'],
	['/share', 'share your screen, or stop'],
	['/watch WHO', 'watch a screen or camera'],
	['/volume WHO 50', 'how loud someone is'],
	['/sound', 'microphone, speakers, noise'],
	['/search WORDS', 'find messages'],
	['/pins', 'pinned messages'],
	['/threads', 'threads of this channel'],
	['/help', 'this list'],
	['/logout', 'delete the token'],
	['/quit', 'quit'],
	['//text', 'starts with one /'],
	['WATCHING'],
	['+ -', 'zoom'],
	['Arrows', 'move when zoomed'],
	['Tab', 'chat and keep watching'],
	['Esc', 'stop watching'],
	['SIGNS'],
	['#  ~  =', 'text, voice, forum'],
	['*', 'something new'],
	['\u25cf', 'green online, yellow away'],
	['\u25cf \u25cb', 'red busy, empty offline']
];

export function openUrl(address) {
	const url = new URL(address);
	if (!['http:', 'https:'].includes(url.protocol)) throw new UserError('Only web links can be opened.');
	const [cmd, args] =
		process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url.href]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url.href]];
	const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
	p.on('error', () => {});
	p.unref();
}

export class Chat {
	constructor({ token, input = process.stdin, output = process.stdout, open = openUrl, gateway = {}, pictures = {}, voice = {}, settings = {}, save = () => {} }) {
		Object.assign(this, { token, input, output, open, voice, save, call: null, settings: { mic: '', speakers: '', clean: true, hold: false, volumes: {}, ...settings } });
		this.gateway = new Gateway(token, (type, data) => this.event(type, data), gateway);
		this.pictures = new Pictures(() => this.drawSoon(), { deep: (output.getColorDepth?.() ?? 24) >= 24, ...pictures });
		this.me = { id: '' };
		this.focus = 'list';
		this.tab = 'servers';
		this.tabs = Object.fromEntries(TABS.map(([id, title]) => [id, { title, items: [], filter: '', index: 0 }]));
		this.extra = null;
		this.rooms = new Map();
		this.chats = new Map();
		this.drafts = new Map();
		this.channel = null;
		this.messages = [];
		this.picked = '';
		this.scroll = 0;
		this.text = [];
		this.cursor = 0;
		this.mode = null;
		this.overlay = null;
		this.people = new Map();
		this.newest = new Map();
		this.note = null;
		this.unread = new Map();
		this.names = new Map();
		this.typing = new Map();
		this.live = 'connecting';
		this.shown = [];
		this.cache = new WeakMap();
		this.awake = true;
		this.side = undefined;
		this.sideTop = 0;
		this.news = [];
		this.newsAt = 0;
		this.peopleAt = 0;
		this.calls = new Calls();
		this.status = new Map();
		this.members = { guild: '', items: [], online: 0 };
		this.newsSeen = true;
		this.sending = 0;
		this.queue = Promise.resolve();
	}

	async run() {
		const { input, output } = this;
		const restore = () => output.write('\x1b[?1004l\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l');
		const keys = new PassThrough();
		const decoder = new StringDecoder('utf8');
		let rest = '';
		const read = (data) => {
			const text = (rest + decoder.write(data))
				.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_, b, x, y, end) => {
					if (end === 'M') this.safely(() => this.mouse(Number(b), Number(x) - 1, Number(y) - 1));
					return '';
				})
				.replace(/\x1b\[[IO]/g, (code) => {
					this.awake = code.endsWith('I');
					if (this.awake) this.drawSoon();
					return '';
				});
			rest = /\x1b\[<[\d;]*$/.exec(text)?.[0] ?? '';
			const now = rest ? text.slice(0, -rest.length) : text;
			if (now) keys.write(now);
		};
		const key = (text, k) => this.safely(() => this.key(text, k ?? {}));
		const resize = () => ((this.shown = []), this.drawSoon());
		const finished = new Promise((done) => (this.quit = done));
		process.once('exit', restore);
		emitKeypressEvents(keys);
		keys.on('keypress', key);
		input.setRawMode?.(true);
		input.on('data', read);
		input.resume();
		output.on('resize', resize);
		output.write('\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?1004h');
		const timer = setInterval(() => this.catchUp(), CATCH_UP);
		try {
			this.gateway.connect();
			this.safely(() => this.home());
			const result = await finished;
			if (result instanceof Error) throw result;
			return result;
		} finally {
			this.ended = true;
			clearInterval(timer);
			clearTimeout(this.soon);
			clearTimeout(this.later);
			clearInterval(this.bell);
			clearTimeout(this.nextFrame);
			clearTimeout(this.videoSoon);
			this.call?.end();
			this.gateway.stop();
			input.off('data', read);
			output.off('resize', resize);
			input.setRawMode?.(false);
			input.pause();
			restore();
			process.off('exit', restore);
		}
	}

	async safely(work) {
		try {
			await work();
		} catch (e) {
			this.say(e.name === 'UserError' ? e.message : `Something went wrong: ${oneLine(e.message)}`, 'bad');
		}
		this.drawSoon();
	}

	say(text, style = 'dim') {
		this.note = text ? { text, style } : null;
		this.drawSoon();
	}

	get level() {
		return this.extra ?? this.tabs[this.tab];
	}
	get rows() {
		const { items, filter } = this.level;
		return filter ? items.filter((x) => x.kind !== 'heading' && x.label.toLowerCase().includes(filter.toLowerCase())) : items;
	}
	fill(tab, items, title) {
		const t = this.tabs[tab];
		const chosen = title === undefined && t.items[t.index]?.id;
		const same = chosen ? items.findIndex((x) => x.id === chosen) : -1;
		Object.assign(t, { items, index: Math.max(0, same >= 0 ? same : items.findIndex((x) => x.kind !== 'heading')) });
		if (title !== undefined) Object.assign(t, { title, filter: '' });
		this.placePeople(tab);
	}
	placePeople(tab) {
		if (tab === 'servers') return;
		const t = this.tabs[tab];
		const chosen = (t === this.level ? this.rows : t.items)[t.index];
		const items = t.items.filter((x) => !x.inside);
		t.items = items.flatMap((x) => [x, ...(x.kind === 'channel' ? this.calls.people(x.id).map((s) => ({ kind: 'heading', inside: true, state: s, label: this.insideLabel(s) })) : [])]);
		const list = t === this.level ? this.rows : t.items;
		const i = list.findIndex((x) => x === chosen);
		if (i >= 0) t.index = i;
	}
	userOf(id) {
		return id === this.me.id ? this.me : (this.calls.users.get(id) ?? this.tabs.direct.items.flatMap((x) => x.users ?? []).find((u) => u.id === id) ?? { id });
	}
	insideLabel(s) {
		const extra = signs(s);
		return `${nameOf(this.userOf(s.user_id))}${s.user_id === this.me.id ? ' (you)' : ''}${extra ? `  ${extra}` : ''}`;
	}
	show(tab) {
		this.extra = null;
		this.tab = tab;
		this.focus = 'list';
	}

	async home() {
		this.say('Loading...');
		const part = (work, done) => work.then((x) => (done(x), this.drawSoon()));
		this.ready = part(api.me(this.token), (me) => (this.me = me));
		try {
			await Promise.all([
				this.ready,
				part(api.guilds(this.token), (list) => this.fill('servers', list.map((g) => ({ kind: 'guild', id: g.id, label: oneLine(g.name), owner: g.owner })))),
				this.loadDirect()
			]);
			this.loaded = true;
			this.loadMentions().catch(() => {});
		} catch (e) {
			if (e.status === 401) return this.quit(e);
			throw e;
		}
		this.say('Click a server or a friend. Write /help to see every key.');
	}

	async loadMentions() {
		for (const m of await api.mentions(this.token)) this.report(this.newsOf(m), true);
		this.drawSoon();
	}

	async loadDirect() {
		const run = (this.directRun = (this.directRun ?? 0) + 1);
		const [chats, people] = await Promise.all([api.directs(this.token), api.people(this.token).catch(() => [])]);
		if (run !== this.directRun) return;
		this.people = new Map(people.map((r) => [r.user?.id ?? r.id, r.type]));
		const friends = people.filter((r) => r.type === 1).map((r) => r.user);
		const newest = (c) => BigInt(c.last_message_id ?? 0);
		chats.sort((a, b) => (newest(a) < newest(b) ? 1 : -1));
		const known = new Set(chats.filter((c) => c.type === 1).map((c) => c.recipients?.[0]?.id));
		const others = friends.filter((u) => !known.has(u.id)).map((u) => ({ kind: 'friend', id: u.id, label: nameOf(u), mark: '@', users: [u] }));
		others.sort((a, b) => this.isOnline(b.id) - this.isOnline(a.id) || a.label.localeCompare(b.label));
		this.fill('direct', [...chats.map((c) => this.direct(c)), ...(others.length ? [{ kind: 'heading', label: 'FRIENDS' }, ...others] : [])]);
		this.nameRing();
		this.drawSoon();
	}

	direct(c) {
		const label = oneLine(c.name || (c.recipients ?? []).map(nameOf).join(', ') || 'Empty group');
		return { kind: 'channel', id: c.id, label, mark: '@', users: c.recipients ?? [], group: c.type === 3 };
	}

	async enter(item) {
		if (!item || item.kind === 'heading') return;
		if (item.run) return item.run();
		if (item.kind === 'friend') {
			const c = this.direct(await api.openDirect(this.token, item.id));
			this.loadDirect().catch(() => {});
			return this.openChannel(c);
		}
		if (item.kind === 'guild') return this.openServer(item);
		if (item.kind === 'gif') {
			if (this.channel?.id !== item.channel) throw new UserError('You changed the chat. Search for the GIF again.');
			this.extra = null;
			this.focus = 'write';
			return this.add(await api.sendMessage(this.token, item.channel, { content: item.url }));
		}
		if (item.kind === 'forum') return this.openThreads(item);
		return this.openChannel(item);
	}

	listing(title, items) {
		this.extra = { title, items, filter: '', index: Math.max(0, items.findIndex((x) => !x.run)) };
		this.focus = 'list';
		this.overlay = null;
	}
	async openThreads(x) {
		const forum = x.kind === 'forum';
		this.say('Loading...');
		const row = (c) => ({ kind: 'channel', id: c.id, label: oneLine(c.name), mark: '>', guild: x.guild, thread: true });
		const load = async (from) => {
			const { threads = [], has_more: more } = await api.threads(this.token, x.id, from);
			for (const c of threads) this.names.set(c.id, c.name);
			return [...threads.map(row), ...(more && threads.length ? [{ kind: 'more', label: 'Show older ones', run: () => next(from + threads.length) }] : [])];
		};
		const next = async (from) => {
			const list = this.extra;
			const more = await load(from);
			if (this.extra === list) list.items = [...list.items.filter((i) => i.kind !== 'more'), ...more];
		};
		const items = await load(0);
		this.listing(`${forum ? 'Forum' : 'Threads'}: ${x.label}`, [{ kind: 'new', label: forum ? 'New post' : 'New thread', mark: '+', run: () => this.startThread(x) }, ...items]);
		this.say(items.length ? 'Enter opens one, Esc goes back.' : `No ${forum ? 'posts' : 'threads'} here yet.`);
	}
	ask(label, done) {
		this.mode = { kind: 'ask', label, done };
		this.focus = 'write';
		this.setText('');
	}
	startThread(x, m) {
		const open = (c) => {
			this.names.set(c.id, c.name);
			this.extra = null;
			return this.openChannel({ kind: 'channel', id: c.id, label: oneLine(c.name), mark: '>', guild: x.guild, thread: true });
		};
		const forum = x.kind === 'forum';
		this.ask(forum ? 'Title of the post' : 'Name of the thread', async (title) => {
			if (title.length > 100) throw new UserError('The title can have 100 characters at most.');
			if (!forum) return open(await api.newThread(this.token, x.id, title, m?.id));
			this.ask('Message', async (text) => open(await api.newPost(this.token, x.id, title, text)));
		});
	}
	foundRow(m, guild) {
		const c = this.chatOf(m.channel_id, guild);
		const day = new Date(api.timeOf(m.id)).toLocaleDateString([], { day: 'numeric', month: 'short' });
		const text = oneLine(content(m, this.names)) || 'file';
		return { kind: 'found', label: `${day} ${nameOf(m.author)}: ${text}`, run: () => this.openChannel({ ...c, kind: 'channel' }, m.id) };
	}
	async search(rest) {
		const x = this.channel;
		const guild = x ? x.guild : this.server;
		if (!x && !guild) throw new UserError('Open a server or a chat first.');
		let words = rest;
		let author;
		let here = false;
		words = words.replace(/(?:^|\s)from:@?(\S+)/i, (_, who) => ((author = this.find(who).id), ' ')).replace(/(?:^|\s)in:here\b/i, () => ((here = true), ' ')).trim();
		if (!words && !author) throw new UserError('Write it like /search pizza, or /search from:sam pizza in:here');
		this.say('Searching...');
		const load = async (offset) => {
			const r = await api.search(this.token, { guild, channel: guild && !here ? null : x?.id, words, author, offset });
			for (const c of r.channels) this.names.set(c.id, c.name);
			const end = offset + 25;
			return { total: r.total, rows: [...r.list.map((m) => this.foundRow(m, guild)), ...(r.total > end && r.list.length && end <= 9975 ? [{ kind: 'more', label: 'Show more', run: () => next(end) }] : [])] };
		};
		const next = async (offset) => {
			const list = this.extra;
			const { rows } = await load(offset);
			if (this.extra === list) list.items = [...list.items.filter((i) => i.kind !== 'more'), ...rows];
		};
		const { total, rows } = await load(0);
		if (!rows.length) throw new UserError('Nothing found.');
		this.listing(`Found ${total}: ${oneLine(rest)}`, rows);
		this.extra.index = 0;
		this.say('Enter jumps to the message, Esc goes back.');
	}
	find(who) {
		const name = who.replace(/^@/, '').toLowerCase();
		const all = [this.me, ...this.crowd, ...(this.channel?.users ?? []), ...this.messages.map((m) => m.author), ...this.calls.users.values(), ...this.tabs.direct.items.flatMap((x) => x.users ?? [])];
		const same = (u, ok) => [u.username, u.global_name].some((n) => n && ok(n.toLowerCase()));
		const user = all.find((u) => same(u, (n) => n === name)) ?? all.find((u) => same(u, (n) => n.startsWith(name)));
		if (!user) throw new UserError(`Nobody called ${oneLine(who)} here.`);
		return user;
	}
	async openPins(x) {
		this.say('Loading...');
		const load = async (before) => {
			const { list, more } = await api.pins(this.token, x.id, before);
			return [...list.map((p) => this.foundRow({ channel_id: x.id, ...p.message }, x.guild)), ...(more && list.length ? [{ kind: 'more', label: 'Show older ones', run: () => next(list.at(-1).pinned_at) }] : [])];
		};
		const next = async (before) => {
			const list = this.extra;
			const more = await load(before);
			if (this.extra === list) list.items = [...list.items.filter((i) => i.kind !== 'more'), ...more];
		};
		const items = await load();
		if (!items.length) return this.say('Nothing is pinned here.');
		this.listing(`Pinned: ${x.label}`, items);
		this.extra.index = 0;
		this.say('Enter jumps to the message, Esc goes back.');
	}

	async openServer({ id, label }) {
		const known = this.rooms.get(id);
		this.server = id;
		this.fill('channels', known?.items ?? [], label);
		this.show('channels');
		this.gateway.subscribe(id);
		if (known && Date.now() - known.at < FRESH) return this.say('');
		this.say('Loading channels...');
		await this.ready;
		const list = await api.allChannels(this.token, id, this.me.id);
		for (const c of list) this.names.set(c.id, c.name);
		const items = this.channelRows(list, id);
		this.rooms.set(id, { at: Date.now(), items });
		for (const [room, x] of this.calls.rooms) if (x.guild === id) this.calls.rooms.delete(room);
		for (const x of items) if (x.voice) this.calls.rooms.set(x.id, { name: x.label, guild: id, rights: x.rights });
		if (this.server !== id) return;
		this.fill('channels', items);
		this.say(items.length ? '' : 'No channels you can see in this server.');
	}

	channelRows(list, guild) {
		const kinds = { 0: '#', 5: '#', 2: '~', 13: '~', 15: '=', 16: '=' };
		const order = (a, b) => (a.type === 2 || a.type === 13) - (b.type === 2 || b.type === 13) || a.position - b.position;
		const inside = (parent) =>
			list
				.filter((c) => kinds[c.type] && (c.parent_id ?? null) === parent)
				.sort(order)
				.map((c) => ({ kind: kinds[c.type] === '=' ? 'forum' : 'channel', id: c.id, label: oneLine(c.name), mark: kinds[c.type], guild, voice: kinds[c.type] === '~', rights: c.rights }));
		const groups = list.filter((c) => c.type === 4).sort((a, b) => a.position - b.position);
		const known = new Set(groups.map((c) => c.id));
		for (const c of list) if (c.parent_id && !known.has(c.parent_id)) c.parent_id = null;
		return [...inside(null), ...groups.flatMap((c) => (inside(c.id).length ? [{ kind: 'heading', label: oneLine(c.name).toUpperCase() }, ...inside(c.id)] : []))];
	}

	chatOf(id, guild) {
		const known = this.tabs.direct.items.find((x) => x.kind === 'channel' && x.id === id) ?? [...this.rooms.values()].flatMap((r) => r.items).find((x) => x.id === id);
		if (known) return known;
		const room = this.calls.rooms.get(id);
		if (room) return { kind: 'channel', id, guild: room.guild, mark: '~', label: oneLine(room.name), voice: true };
		const server = this.tabs.servers.items.find((x) => x.id === guild)?.label;
		return { kind: 'channel', id, guild, mark: guild ? '#' : '@', label: oneLine(this.names.get(id) ?? server ?? 'chat') };
	}
	newsOf(m) {
		const item = this.chatOf(m.channel_id, m.guild_id);
		const text = oneLine(content(m, this.names)) || 'sent a file';
		return { id: m.id, at: api.timeOf(m.id), who: nameOf(m.author), text: m.guild_id ? `in ${item.label}: ${text}` : text, item };
	}
	report(n, quiet = false) {
		if (n.id && this.news.some((x) => x.id === n.id)) return;
		const chosen = this.news[this.newsAt];
		this.news.push({ at: Date.now(), who: '', ...n });
		this.news.sort((a, b) => b.at - a.at);
		this.news.length = Math.min(this.news.length, NEWS);
		if (this.focus === 'side') this.newsAt = Math.max(0, this.news.indexOf(chosen));
		if (quiet) return;
		this.newsSeen = false;
		this.output.write('\x07');
		this.say(`${n.who ? `${n.who}: ` : ''}${n.text}`, 'unread');
	}

	notice(type, d) {
		const me = this.me.id;
		if (type === 'RELATIONSHIP_ADD') this.people.set(d.user?.id ?? d.id, d.type);
		if (type === 'MESSAGE_CREATE') {
			const reading = d.channel_id === this.channel?.id && this.awake;
			if (d.author.id !== me && !reading && (!d.guild_id || d.mentions?.some((u) => u.id === me))) this.report(this.newsOf(d));
		} else if (type === 'MESSAGE_REACTION_ADD' && d.user_id !== me) {
			const mine = d.message_author_id === me || this.messages.find((m) => m.id === d.message_id)?.author.id === me;
			if (!mine || (d.channel_id === this.channel?.id && this.awake)) return;
			const user = d.member?.user ?? this.tabs.direct.items.flatMap((x) => x.users ?? []).find((u) => u.id === d.user_id);
			this.report({ who: nameOf(user), text: `reacted ${oneLine(d.emoji.name)} to your message`, item: this.chatOf(d.channel_id, d.guild_id) });
		} else if (type === 'RELATIONSHIP_ADD' && (d.type === 1 || d.type === 3)) {
			this.report({ who: nameOf(d.user), text: d.type === 3 ? 'sent you a friend request' : 'is now your friend', request: d.type === 3 ? d.user : null });
			this.loadDirect().catch(() => {});
		} else if (type === 'RELATIONSHIP_REMOVE') {
			this.people.delete(d.id);
			this.loadDirect().catch(() => {});
		} else if (type === 'GUILD_DELETE' && !d.unavailable) {
			const server = this.tabs.servers.items.find((x) => x.id === d.id);
			if (!server) return;
			if (this.leaving !== d.id) this.report({ who: server.label, text: 'you are no longer in this server' });
			this.dropServer(d.id);
		} else if (type === 'GUILD_CREATE' && this.loaded) {
			const label = oneLine(d.name ?? d.properties?.name);
			if (!label || this.tabs.servers.items.some((x) => x.id === d.id)) return;
			this.fill('servers', [{ kind: 'guild', id: d.id, label, owner: d.owner_id === me }, ...this.tabs.servers.items]);
			this.report({ who: label, text: 'you joined this server' });
		}
	}

	linkOf(x) {
		return `https://discord.com/channels/${x.guild ?? '@me'}/${x.id}`;
	}
	callerOf(call) {
		const item = this.chatOf(call.id);
		const first = this.calls.people(call.id).find((s) => s.user_id !== this.me.id);
		const who = first && this.userOf(first.user_id);
		return { item, who: who?.username ? nameOf(who) : item.label };
	}
	callEvent(type, d) {
		this.call?.event(type, d);
		if (type === 'READY' && !this.me.id && d.user) this.me = { ...d.user, name: nameOf(d.user) };
		if (!this.calls.event(type, d, this.me.id)) return;
		this.callsMoved = true;
		this.soonAgain();
		for (const n of this.news) {
			if (!n.on) continue;
			if (this.calls.people(n.ring).some((s) => s.user_id === this.me.id)) n.joined = true;
			const call = this.calls.private.get(n.ring);
			if (!call) Object.assign(n, { on: false, text: n.joined ? 'called' : 'called, you missed it' });
			else if (!call.ringing.includes(this.me.id)) n.text = 'called';
		}
		const now = this.calls.ringing(this.me.id);
		if (now?.id === this.ring?.id) return;
		this.stopBell();
		if (!now) return;
		this.ring = { id: now.id };
		this.nameRing();
		const { who, item } = this.ring;
		this.news = this.news.filter((n) => !(n.on && n.ring === now.id));
		this.report({ who, text: item.group ? `is calling ${item.label}` : 'is calling you', item, ring: now.id, on: true });
		this.say('');
		const from = Date.now();
		this.bell = setInterval(() => (Date.now() - from > RING_FOR ? this.hush(now.id) : this.output.write('\x07')), RING_EVERY);
	}
	nameRing() {
		const { ring } = this;
		if (!ring) return;
		const { item, who } = this.callerOf(ring);
		Object.assign(ring, { item, who, text: `${who} is calling${item.group ? ` ${item.label}` : ''}` });
		const line = this.news.find((n) => n.on && n.ring === ring.id);
		if (line) Object.assign(line, { item, who });
	}
	stopBell() {
		clearInterval(this.bell);
		this.ring = null;
	}
	hush(id) {
		const call = this.calls.private.get(id);
		if (call) call.quiet = true;
		if (this.ring?.id === id) this.stopBell();
		this.drawSoon();
	}
	markRing(id, text) {
		const line = this.news.find((n) => n.ring === id && n.on);
		if (line) Object.assign(line, { on: false, text });
	}
	allowed(x, what) {
		return (this.calls.rooms.get(x.id)?.rights ?? x.rights)?.[what] !== false;
	}
	async inside(x) {
		if (this.call?.channel !== x.id) await this.joinCall(x);
		const { call } = this;
		while (call && call === this.call && call.state !== 'on') await new Promise((r) => setTimeout(r, 50));
		return !!call && call === this.call;
	}
	async joinCall(x) {
		if (!this.allowed(x, 'join')) throw new UserError("You aren't allowed to join this room.");
		if (this.call?.channel === x.id) return this.callMenu(x);
		await this.ready;
		const ringing = this.ring?.id === x.id;
		const ringThem = !x.guild && !this.calls.active(x.id);
		const call = new Call({ item: x, me: this.me.id, gateway: this.gateway, settings: this.settings, on: (type, data) => (type === 'picture' ? this.videoCame() : this.safely(() => this.callChanged(call, type, data, ringThem))), ...this.voice });
		this.call?.end('', false);
		this.call = call;
		clearInterval(this.clock);
		this.clock = setInterval(() => this.drawSoon(), 1000);
		if (ringing) {
			this.markRing(x.id, 'called');
			this.hush(x.id);
		}
		this.say('');
		call.start();
	}
	async callChanged(call, type, data, ringThem) {
		if (call !== this.call) return;
		if (type === 'moved') call.item = this.chatOf(data, call.guild);
		else if (type === 'joined' && ringThem) {
			try {
				await api.ring(this.token, call.channel);
			} catch {
				await new Promise((r) => setTimeout(r, 1000));
				if (call === this.call) await api.ring(this.token, call.channel);
			}
		} else if (type === 'on' && call.state === 'on') {
			const { problems } = call;
			this.say(problems.length ? `You're in the call, but ${problems.join(' and ')}.` : "You're in the call. F9 mutes or leaves.", problems.length ? 'bad' : 'dim');
		} else if (type === 'unwatched') {
			if (this.overlay?.watch) this.overlay = null;
			this.say(data || 'You stopped watching.', data ? 'warn' : 'dim');
		} else if (type === 'sharing') this.say('You are sharing your screen. The Stop button ends it.', 'unread');
		else if (type === 'unshared') this.say(data || 'You stopped sharing your screen.', data ? 'bad' : 'dim');
		else if (type === 'ended') {
			if (this.overlay?.watch) this.overlay = null;
			this.call = null;
			clearInterval(this.clock);
			this.say(data || 'You left the call.', data ? 'warn' : 'dim');
		}
	}
	inMyCall() {
		if (!this.call) throw new UserError("You're not in a call.");
		return this.call;
	}
	toggleMute() {
		const call = this.inMyCall();
		if (call.deaf) call.set({ mute: false, deaf: false });
		else call.set({ mute: !call.mute });
		this.say(call.mute ? 'Microphone off.' : 'Microphone on.');
	}
	toggleDeaf() {
		const call = this.inMyCall();
		call.set({ deaf: !call.deaf });
		this.say(call.deaf ? "Sound and microphone off. They can't hear you either." : 'Sound on.');
	}
	videoCame() {
		if (!this.overlay?.watch) return;
		this.videoSoon ??= setTimeout(() => {
			this.videoSoon = null;
			if (!this.output.writableNeedDrain) this.draw();
			else this.videoCame();
		}, VIDEO_EVERY);
	}
	async watch(user, kind) {
		const call = this.inMyCall();
		const s = this.calls.people(call.channel).find((x) => x.user_id === user.id);
		kind ??= s?.self_stream ? 'screen' : 'camera';
		if (user.id === this.me.id) throw new UserError("You can't watch yourself.");
		if (!s?.[kind === 'screen' ? 'self_stream' : 'self_video']) throw new UserError(`${nameOf(user)} isn't sharing anything in your call.`);
		await checkFfmpeg();
		if (call !== this.call) return;
		if (call.watch?.user !== user.id || call.watch.kind !== kind) call.watchUser(user.id, kind);
		if (!call.watch) return;
		this.overlay = { watch: true };
		this.say('+ and - zoom, arrows move, Tab goes to the chat, Esc stops.');
	}
	watchActions(only, x = this.call?.item) {
		if (!x || !this.allowed(x, 'join')) return [];
		const here = this.call?.channel === x.id;
		const watch = (user, kind) => async () => (await this.inside(x)) && this.watch(user, kind);
		const label = here ? 'Watch' : 'Join and watch';
		return this.calls.people(x.id).filter((s) => s.user_id !== this.me.id && (!only || s.user_id === only)).flatMap((s) => {
			const user = this.userOf(s.user_id);
			return [
				...(s.self_stream ? [{ label: `${label} the screen of ${nameOf(user)}`, run: watch(user, 'screen') }] : []),
				...(s.self_video ? [{ label: `${label} the camera of ${nameOf(user)}`, run: watch(user, 'camera') }] : [])
			];
		});
	}
	shareAction(x) {
		const here = this.call?.channel === x.id;
		if (here && this.call.share) return [{ label: 'Stop sharing your screen', run: () => this.toggleShare() }];
		if (!this.allowed(x, 'share') || !(here || x.voice || this.calls.active(x.id))) return [];
		return [{ label: here ? 'Share your screen' : 'Join and share your screen', run: async () => (await this.inside(x)) && this.toggleShare() }];
	}
	async toggleShare() {
		const call = this.inMyCall();
		if (call.share) return call.unshare();
		if (!this.allowed(call.item, 'share')) throw new UserError("You aren't allowed to share your screen in this room.");
		if (call.state !== 'on') throw new UserError('Wait until the call is connected.');
		await checkFfmpeg();
		const list = await screens();
		if (!list.length) throw new UserError('No screen found to share. On Mac, allow screen recording for your terminal in the system settings.');
		this.openMenu('Share your screen with everyone in this call? (picture only, no sound)', [
			...list.map((x) => ({ label: `Share: ${x.label}`, run: () => (this.say('Starting...'), this.inMyCall().shareScreen(x)) })),
			{ label: 'No, go back', run: () => {} }
		]);
	}
	setSound(change, text) {
		Object.assign(this.settings, change);
		this.save(this.settings);
		const problems = this.call?.sound?.tune?.(this.settings) ?? [];
		this.say(problems.length ? `Couldn't open ${problems.join(' and ')}.` : text, problems.length ? 'bad' : 'dim');
	}
	chooseDevice(kind) {
		const names = this.inMyCall().sound?.devices?.(kind) ?? [];
		const key = kind === 'in' ? 'mic' : 'speakers';
		const now = this.settings[key];
		this.openMenu(kind === 'in' ? 'Which microphone?' : 'Which speakers?', ['', ...names].map((name) => ({ label: `${name === now ? '* ' : '  '}${oneLine(name) || 'The one the computer uses'}`, run: () => this.setSound({ [key]: name }, `Using ${oneLine(name) || 'the one the computer uses'}.`) })));
	}
	soundMenu() {
		const { clean: noise, hold, mic, speakers } = this.settings;
		this.openMenu('Sound', [
			...(this.call ? [{ label: `Microphone: ${oneLine(mic) || 'automatic'}`, run: () => this.chooseDevice('in') }, { label: `Speakers: ${oneLine(speakers) || 'automatic'}`, run: () => this.chooseDevice('out') }] : []),
			{ label: `Noise removal: ${noise ? 'on' : 'off'}`, run: () => this.setSound({ clean: !noise }, `Noise removal ${noise ? 'off' : 'on'}.`) },
			{ label: `Push to talk: ${hold ? 'on' : 'off'}`, run: () => this.setSound({ hold: !hold }, hold ? 'The microphone opens by itself when you talk.' : 'Hold F10 to talk.') }
		]);
	}
	setVolume(user, percent) {
		const volumes = { ...this.settings.volumes, [user.id]: percent };
		if (percent === 100) delete volumes[user.id];
		this.setSound({ volumes }, `${nameOf(user)} is at ${percent}%.`);
	}
	volumeMenu(user) {
		const now = this.settings.volumes[user.id] ?? 100;
		this.openMenu(`How loud is ${nameOf(user)}?`, [0, 25, 50, 75, 100, 150, 200].map((n) => ({ label: `${n === now ? '* ' : '  '}${n ? `${n}%` : 'Silent'}`, run: () => this.setVolume(user, n) })));
		this.overlay.menu.index = Math.max(0, [0, 25, 50, 75, 100, 150, 200].indexOf(now));
	}
	talkKey() {
		if (!this.settings.hold) return this.toggleMute();
		const call = this.inMyCall();
		if (call.mute || call.deaf) throw new UserError('The microphone is off. Unmute first.');
		call.sound?.press?.();
	}

	speaks(s) {
		return !!this.call && this.call.channel === s.channel_id && this.call.isSpeaking(s.user_id);
	}
	async declineCall(id) {
		await api.stopRinging(this.token, id);
		this.markRing(id, 'called, you declined');
		this.hush(id);
		this.say('Call declined.');
	}
	callLabel(x) {
		if (this.ring?.id === x.id) return 'Answer';
		if (x.voice) return 'Join the voice room';
		return this.calls.active(x.id) ? 'Join the call' : 'Call';
	}
	joinActive() {
		const here = this.channel;
		if (this.ring) return this.joinCall(this.ring.item);
		if (this.call) return this.callMenu(this.call.item);
		if (here && this.calls.active(here.id)) return this.joinCall(here);
		const all = this.callRows().flatMap((r) => (r.item ? [r.item] : []));
		const near = all.filter((x) => !x.guild || x.guild === (here?.guild ?? this.server));
		const list = near.length ? near : all;
		if (!list.length) throw new UserError('No call is going on. Open a friend, a group or a voice room, then /call.');
		if (list.length === 1) return this.joinCall(list[0]);
		return this.openMenu('Which call do you want to join?', list.map((x) => ({ label: `${x.mark} ${x.label}  (${this.calls.people(x.id).length})`, run: () => this.joinCall(x) })));
	}
	callMenu(x) {
		if (this.call && this.call.channel === x?.id)
			return this.openMenu(`In call: ${x.label}`, [
				{ label: this.call.mute || this.call.deaf ? 'Turn the microphone on' : 'Mute the microphone', run: () => this.toggleMute() },
				{ label: this.call.deaf ? 'Turn the sound on' : 'Deafen (no sound, no microphone)', run: () => this.toggleDeaf() },
				...this.watchActions(),
				...this.shareAction(x),
				{ label: 'Sound: microphone, speakers, noise, push to talk', run: () => this.soundMenu() },
				{ label: 'Leave the call', danger: true, run: () => this.inMyCall().end() },
				{ label: 'Open the chat', run: () => this.choose(x) }
			]);
		if (!x || (x.guild && !x.voice)) return this.joinActive();
		return this.openMenu(this.ring?.id === x.id ? this.ring.text : x.label, [
			...(this.allowed(x, 'join') ? [{ label: this.callLabel(x), run: () => this.joinCall(x) }] : []),
			...this.watchActions(null, x),
			...this.shareAction(x),
			...(this.ring?.id === x.id ? [{ label: 'Decline', danger: true, run: () => this.declineCall(x.id) }] : []),
			{ label: 'Open the chat', run: () => this.choose(x) }
		]);
	}

	async openNews(n) {
		if (!n) return;
		if (n.ring && this.calls.active(n.ring)) return this.callMenu(n.item);
		if (n.request) return this.openMenu(nameOf(n.request), this.personActions(n.request));
		if (!n.item) return;
		if (!this.wide) this.side = null;
		return this.choose(n.item);
	}

	openMenu(title, items) {
		if (!items.length) return this.say('Nothing to do here.');
		this.overlay = { menu: { title, items, index: 0 } };
		this.say('Up/Down and Enter, or click. Esc closes.');
	}
	sureOf(question, yes, work) {
		this.openMenu(question, [{ label: 'No, go back', run: () => {} }, { label: yes, danger: true, run: work }]);
	}
	async runAction(item) {
		this.overlay = null;
		this.say('');
		await item?.run();
	}
	async menuKey(k) {
		const { menu } = this.overlay;
		if (k.name === 'up' || k.name === 'down') menu.index = (menu.index + (k.name === 'up' ? menu.items.length - 1 : 1)) % menu.items.length;
		else if (k.name === 'return') return this.runAction(menu.items[menu.index]);
		else if (k.name === 'escape' || k.name === 'f6') this.closeOverlay();
	}

	copy(text, what) {
		this.output.write(`\x1b]52;c;${Buffer.from(clean(text)).toString('base64')}\x07`);
		this.say(`${what} copied.`);
	}

	dropServer(id) {
		this.fill('servers', this.tabs.servers.items.filter((x) => x.id !== id));
		this.rooms.delete(id);
		for (const [channel, guild] of this.unread) if (guild === id) this.unread.delete(channel);
		if (this.gateway.guild === id) this.gateway.guild = '';
		if (this.server === id) {
			this.server = '';
			this.fill('channels', [], 'Channels');
			if (this.tab === 'channels') this.show('servers');
		}
		if (this.channel?.guild === id) this.leaveChat();
	}
	leaveChat() {
		if (this.channel) this.chats.delete(this.channel.id);
		Object.assign(this, { channel: null, messages: [], picked: '', scroll: 0, mode: null, focus: 'list' });
		this.setText('');
	}

	async readAll(ids) {
		const list = ids.filter((id) => this.newest.has(id)).map((id) => [id, this.newest.get(id)]);
		if (list.length) await api.markAllRead(this.token, list.slice(0, 100));
		for (const id of ids) {
			this.unread.delete(id);
			this.newest.delete(id);
		}
		this.say('Marked as read.');
	}

	async setPerson(work, id, type, done) {
		await work(this.token, id);
		if (type) this.people.set(id, type);
		else this.people.delete(id);
		this.news = this.news.filter((n) => n.request?.id !== id);
		this.newsAt = 0;
		await this.loadDirect().catch(() => {});
		this.say(done);
	}
	personActions(u) {
		if (!u || u.id === this.me.id) return [];
		const name = nameOf(u);
		const type = this.people.get(u.id);
		const act = (label, work, to, done) => ({ label, run: () => this.setPerson(work, u.id, to, done) });
		const ask = (label, question, yes, work, to, done) => ({ label, danger: true, run: () => this.sureOf(question, yes, () => this.setPerson(work, u.id, to, done)) });
		const remove = ask('Remove friend', `Remove ${name} from your friends?`, 'Yes, remove', api.forget, 0, `${name} is no longer your friend.`);
		const block = ask('Block', `Block ${name}?`, 'Yes, block', api.block, 2, `${name} is blocked.`);
		if (type === 1) return [remove, block];
		if (type === 2) return [act('Unblock', api.forget, 0, `${name} is unblocked.`)];
		if (type === 3) return [act('Accept friend request', api.befriend, 1, `${name} is now your friend.`), act('Refuse friend request', api.forget, 0, 'Request refused.'), block];
		if (type === 4) return [act('Cancel friend request', api.forget, 0, 'Request cancelled.'), block];
		return [act('Add friend', api.befriend, 4, `Friend request sent to ${name}.`), block];
	}

	leaveAction(x) {
		if (x.kind === 'guild')
			return x.owner
				? null
				: {
						label: 'Leave server',
						danger: true,
						run: () =>
							this.sureOf(`Leave ${x.label}? You need a new invite to come back.`, 'Yes, leave', async () => {
								this.leaving = x.id;
								try {
									await api.leaveServer(this.token, x.id);
								} finally {
									this.leaving = '';
								}
								this.dropServer(x.id);
								this.say(`You left ${x.label}.`);
							})
					};
		if (x.kind !== 'channel' || x.guild) return null;
		const close = async () => {
			await api.closeChat(this.token, x.id);
			if (this.channel?.id === x.id) this.leaveChat();
			this.unread.delete(x.id);
			await this.loadDirect();
			this.say(x.group ? `You left ${x.label}.` : 'Chat closed. Its messages are kept.');
		};
		return x.group
			? { label: 'Leave group', danger: true, run: () => this.sureOf(`Leave the group ${x.label}?`, 'Yes, leave', close) }
			: { label: 'Close chat (keeps the messages)', run: close };
	}

	listActions(x) {
		if (!x || x.kind === 'heading') return [];
		if (x.run) return [{ label: 'Open', run: x.run }];
		const open = { label: x.kind === 'gif' ? 'Send this GIF' : 'Open', run: () => this.choose(x) };
		if (x.kind === 'gif') return [open, { label: 'Look at it in the browser', run: () => this.openMedia(x) }];
		const leave = this.leaveAction(x);
		const last = leave ? [leave] : [];
		if (x.kind === 'guild')
			return [
				open,
				{ label: 'Mark as read', run: () => this.readAll([...this.unread].filter(([, g]) => g === x.id).map(([id]) => id)) },
				{ label: 'Open in the browser', run: () => this.open(`https://discord.com/channels/${x.id}`) },
				...last
			];
		if (x.kind === 'friend') return [open, ...this.personActions(x.users[0])];
		const link = this.linkOf(x);
		const calls = x.kind === 'channel' && (x.voice || !x.guild);
		return [
			open,
			...(calls && this.call?.channel === x.id ? [{ label: 'Leave the call', danger: true, run: () => this.inMyCall().end() }] : calls && this.allowed(x, 'join') ? [{ label: this.callLabel(x), run: () => this.joinCall(x) }] : []),
			...(calls ? [...this.watchActions(null, x), ...this.shareAction(x)] : []),
			...(this.ring?.id === x.id ? [{ label: 'Decline', danger: true, run: () => this.declineCall(x.id) }] : []),
			...(x.kind === 'channel' ? [{ label: 'Mark as read', run: () => this.readAll([x.id]) }, { label: 'Pinned messages', run: () => this.openPins(x) }] : []),
			...(x.kind === 'channel' && x.guild && !x.voice && !x.thread ? [{ label: 'Threads', run: () => this.openThreads(x) }] : []),
			...(x.kind === 'forum' ? [{ label: 'New post', run: () => this.startThread(x) }] : []),
			{ label: 'Open in the browser', run: () => this.open(link) },
			{ label: 'Copy link', run: () => this.copy(link, 'Link') },
			...(x.guild && !x.thread ? [{ label: 'Make an invite (7 days) and copy it', run: async () => this.copy(await api.invite(this.token, x.id), 'Invite') }] : []),
			...last,
			...(!x.guild && !x.group ? this.personActions(x.users?.[0]) : [])
		];
	}

	async removeMessage(m) {
		const { id } = this.channel;
		await api.deleteMessage(this.token, id, m.id);
		if (this.channel?.id !== id) return;
		const i = this.messages.findIndex((x) => x.id === m.id);
		if (i >= 0) this.messages.splice(i, 1);
		if (this.picked === m.id) this.picked = this.messages[Math.min(i, this.messages.length - 1)]?.id ?? '';
		this.say('Deleted.');
	}
	begin(kind, m) {
		this.mode = { kind, id: m.id, label: { reply: `Reply to ${nameOf(m.author)}`, react: 'React with an emoji', edit: 'Edit' }[kind] };
		this.focus = 'write';
		this.picked = '';
		this.setText(kind === 'edit' ? m.content : '');
	}
	openThread(t) {
		this.names.set(t.id, t.name);
		return this.openChannel({ kind: 'channel', id: t.id, label: oneLine(t.name), mark: '>', guild: this.channel.guild, thread: true });
	}
	messageActions(m) {
		const { id, guild } = this.channel;
		const mine = m.author.id === this.me.id;
		const things = media(m).filter((x) => x.url);
		const del = (label) => ({ label, danger: true, run: () => this.sureOf('Delete this message for everyone?', 'Yes, delete', () => this.removeMessage(m)) });
		const person = mine
			? []
			: [{ label: `Write to ${nameOf(m.author)}`, run: () => this.choose({ kind: 'friend', id: m.author.id }) }, ...this.personActions(m.author).map((a) => ({ ...a, label: `${a.label}: ${nameOf(m.author)}` }))];
		return [
			{ label: 'Reply', run: () => this.begin('reply', m) },
			{ label: 'React', run: () => this.begin('react', m) },
			...(m.thread ? [{ label: 'Open the thread', run: () => this.openThread(m.thread) }] : guild && !this.channel.thread && !this.channel.voice ? [{ label: 'Start a thread', run: () => this.startThread(this.channel, m) }] : []),
			...(mine ? [{ label: 'Edit', run: () => this.begin('edit', m) }, del('Delete')] : []),
			...(things.length ? [{ label: 'Open the file or link', run: () => this.openMedia(things[0]) }] : []),
			...(m.content ? [{ label: 'Copy text', run: () => this.copy(content(m, this.names), 'Text') }] : []),
			{ label: 'Copy link', run: () => this.copy(`https://discord.com/channels/${guild ?? '@me'}/${id}/${m.id}`, 'Link') },
			{
				label: m.pinned ? 'Unpin' : 'Pin',
				run: async () => {
					await api.pin(this.token, id, m.id, !m.pinned);
					m.pinned = !m.pinned;
					this.say(m.pinned ? 'Pinned.' : 'Unpinned.');
				}
			},
			...(!mine && guild ? [del('Delete (moderators only)')] : []),
			...person
		];
	}
	actions() {
		if (this.focus === 'side' && this.sideTab === 'news') {
			const n = this.news[this.newsAt];
			if (!n) return this.say('Nothing to do here.');
			return this.openMenu(
				n.who || 'News',
				n.request ? this.personActions(n.request) : [{ label: 'Open', run: () => this.openNews(n) }, { label: 'Remove from News', run: () => void (this.news = this.news.filter((x) => x !== n)) }]
			);
		}
		if (this.focus === 'side' && ['people', 'calls'].includes(this.sideTab)) {
			const row = this.sideList()[this.peopleAt];
			return row?.item ? this.callMenu(row.item) : this.personMenu(row?.user, row?.state);
		}
		const m = this.focus === 'messages' && this.messages.find((x) => x.id === this.picked);
		if (m) return this.openMenu(`${nameOf(m.author)}: ${oneLine(content(m, this.names)).slice(0, 60)}`, this.messageActions(m));
		const x = this.focus === 'list' || !this.channel ? this.rows[this.level.index] : this.channel;
		this.openMenu(x?.label ?? '', this.listActions(x));
	}

	async openChannel(c, around) {
		if (this.channel) {
			this.drafts.set(this.channel.id, this.mode ? '' : this.text.join(''));
			this.chats.delete(this.channel.id);
			if (!this.away) this.chats.set(this.channel.id, this.messages.slice(-50));
			if (this.chats.size > CHATS) this.chats.delete(this.chats.keys().next().value);
		}
		const known = around ? null : this.chats.get(c.id);
		this.setText(this.drafts.get(c.id) ?? '');
		Object.assign(this, { channel: { users: [], ...c }, messages: known ?? [], picked: '', scroll: 0, mode: null, overlay: null, all: false, away: !!around, focus: around ? 'messages' : 'write' });
		const mine = this.channel;
		this.peopleAt = 1;
		if (c.guild) this.gateway.subscribe(c.guild, c.id);
		this.typing.clear();
		this.unread.delete(c.id);
		this.say(known ? '' : 'Loading messages...');
		const list = await api.messages(this.token, c.id, { around });
		if (this.channel !== mine) return;
		if (around) {
			for (const m of list) this.put(m);
			this.picked = this.messages.some((m) => m.id === around) ? around : (this.messages.at(-1)?.id ?? '');
			return this.say('Esc goes back to the newest messages.');
		}
		const newest = BigInt(list[0]?.id ?? 0);
		this.messages = this.messages.filter((m) => BigInt(m.id) > newest);
		for (const m of list) this.put(m);
		this.all = list.length < 50;
		this.seen();
		this.say(c.voice ? 'Voice room: this is its text chat. F9 joins it to talk.' : '');
	}

	put(m) {
		const i = this.messages.findIndex((x) => x.id === m.id);
		if (i >= 0) this.messages[i] = { ...this.messages[i], ...m };
		else {
			this.messages.push(m);
			this.messages.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
		}
		return i < 0;
	}

	add(m) {
		if (!m || m.channel_id !== this.channel?.id || this.away) return;
		const fresh = this.put(m);
		if (fresh && this.scroll) this.scroll += this.linesOf(this.messages.indexOf(m)).length;
		if (this.messages.length > KEEP && !this.scroll && !this.picked) {
			this.messages.splice(0, this.messages.length - KEEP);
			this.all = false;
		}
		this.typing.delete(m.author.id);
		if (fresh) this.seen();
		this.drawSoon();
	}

	seen() {
		const last = this.messages.at(-1);
		this.unread.delete(this.channel.id);
		this.newest.delete(this.channel.id);
		if (last && last.author.id !== this.me.id) api.markRead(this.token, this.channel.id, last.id).catch(() => {});
	}

	async older() {
		if (this.all || this.loading || !this.messages.length) return;
		this.loading = true;
		const { id } = this.channel;
		try {
			const list = await api.messages(this.token, id, { before: this.messages[0].id });
			if (this.channel?.id !== id) return;
			for (const m of list) this.put(m);
			this.all = list.length < 50;
		} finally {
			this.loading = false;
		}
	}

	async newer() {
		if (!this.away || this.loading || !this.messages.length) return;
		this.loading = true;
		const mine = this.channel;
		try {
			const list = await api.messages(this.token, mine.id, { after: this.messages.at(-1).id });
			if (this.channel !== mine) return;
			const before = this.lines().length;
			for (const m of list) this.put(m);
			if (!this.picked) this.scroll += this.lines().length - before;
			if (list.length < 50) {
				this.away = false;
				this.seen();
			}
		} finally {
			this.loading = false;
		}
	}
	async catchUp() {
		if (this.away) return;
		const id = this.channel?.id;
		const last = this.messages.at(-1);
		if (!id || !last) return;
		const list = await api.messages(this.token, id, { after: last.id }).catch(() => []);
		for (const m of list) if (this.channel?.id === id && !this.ended) this.add({ channel_id: id, ...m });
	}

	statusOf(id) {
		if (id === this.me.id) return 'online';
		return this.status.get(id) ?? (this.knowsFriends && this.people.get(id) === 1 ? 'offline' : '');
	}
	isOnline(id) {
		return !['', 'offline'].includes(this.statusOf(id));
	}
	setStatus(p) {
		const id = p?.user?.id ?? p?.user_id;
		if (id && p.status) this.status.set(id, DOTS[p.status] ? p.status : 'offline');
	}

	presence(type, d) {
		if (type === 'READY' || type === 'READY_SUPPLEMENTAL') {
			if (type === 'READY') this.status.clear();
			for (const p of [...(d.presences ?? []), ...(d.merged_presences?.friends ?? [])]) this.setStatus(p);
			this.knowsFriends = true;
			if (this.loaded) this.loadDirect().catch(() => {});
		} else if (type === 'PRESENCE_UPDATE') this.setStatus(d);
		else if (type === 'GUILD_MEMBER_LIST_UPDATE') this.memberList(d);
		else return false;
		this.soonAgain();
		return true;
	}
	soonAgain() {
		this.later ??= setTimeout(() => {
			this.later = null;
			if (this.callsMoved) for (const tab of ['direct', 'channels']) this.placePeople(tab);
			this.callsMoved = false;
			this.drawSoon();
		}, 200);
	}

	memberList(d) {
		if (d.guild_id !== this.gateway.guild) return;
		if (this.members.guild !== d.guild_id || this.members.list !== d.id) this.members = { guild: d.guild_id, list: d.id, items: [] };
		const { items } = this.members;
		this.members.online = d.online_count ?? this.members.online ?? 0;
		const row = (x) => {
			this.setStatus({ ...x?.member?.presence, user: x?.member?.user });
			return x?.member?.user ?? null;
		};
		for (const op of d.ops ?? []) {
			if (op.op === 'SYNC') op.items.forEach((x, i) => (items[op.range[0] + i] = row(x)));
			else if (op.op === 'UPDATE') items[op.index] = row(op.item);
			else if (op.op === 'INSERT') items.splice(op.index, 0, row(op.item));
			else if (op.op === 'DELETE') items.splice(op.index, 1);
		}
		items.length = Math.min(items.length, 200);
	}

	get crowd() {
		const c = this.channel;
		if (c && !c.guild) return [this.me, ...c.users];
		return this.members.guild === (c?.guild ?? this.server) ? this.members.items.filter(Boolean) : [];
	}
	peopleRows() {
		const all = this.crowd;
		const part = (title, users) => (users.length ? [{ title }, ...users.map((user) => ({ user }))] : []);
		const online = all.filter((u) => this.isOnline(u.id));
		const count = this.channel && !this.channel.guild ? online.length : Math.max(online.length, this.members.online ?? 0);
		return [...part(`ONLINE ${count}`, online), ...part('OFFLINE', all.filter((u) => !this.isOnline(u.id)))];
	}
	callRows() {
		const rows = [];
		const add = (x) => rows.push({ item: x }, ...this.calls.people(x.id).map((s) => ({ user: this.userOf(s.user_id), state: s })));
		const part = (title, list) => {
			if (!list.length) return;
			rows.push({ title });
			list.forEach(add);
		};
		const open = new Set([...this.calls.private.keys(), ...[...this.calls.inside.keys()].filter((id) => !this.calls.rooms.has(id) && this.tabs.direct.items.some((x) => x.id === id))]);
		part('CALLING YOU', this.ring ? [this.ring.item] : []);
		part('FRIENDS AND GROUPS', [...open].filter((id) => id !== this.ring?.id).map((id) => this.chatOf(id)));
		const servers = new Map();
		for (const id of this.calls.inside.keys()) {
			const room = this.calls.rooms.get(id);
			if (room) servers.set(room.guild, [...(servers.get(room.guild) ?? []), this.chatOf(id, room.guild)]);
		}
		const all = this.tabs.servers.items;
		for (const g of [...all].sort((a, b) => (b.id === this.server) - (a.id === this.server))) part(g.label.toUpperCase(), servers.get(g.id) ?? []);
		return rows.slice(0, CALL_ROWS);
	}
	sideList() {
		return this.sideTab === 'calls' ? this.callRows() : this.peopleRows();
	}
	movePeople(by) {
		const rows = this.sideList();
		const step = Math.sign(by);
		let i = Math.max(0, Math.min(rows.length - 1, this.peopleAt + by));
		while (rows[i]?.title) i += i + step < 1 || i + step >= rows.length ? -step : step;
		if (rows[i]) this.peopleAt = i;
	}
	personMenu(u, state) {
		if (!u) return this.say('Nothing to do here.');
		if (u.id === this.me.id) return this.say('That is you.');
		const inside = this.call && this.calls.people(this.call.channel).some((s) => s.user_id === u.id);
		return this.openMenu(nameOf(u), [
			...this.watchActions(u.id, state ? this.chatOf(state.channel_id, state.guild_id) : undefined),
			...(inside ? [{ label: `Volume: ${this.settings.volumes[u.id] ?? 100}%`, run: () => this.volumeMenu(u) }] : []),
			{ label: `Write to ${nameOf(u)}`, run: () => this.choose({ kind: 'friend', id: u.id }) },
			...this.personActions(u)
		]);
	}

	event(type, d) {
		if (this.ended) return;
		if (type === 'STATUS') {
			this.live = d;
			if (d === 'refused') this.quit(new UserError('Discord refused the token. Log in again.', { status: 401 }));
			if (d === 'live') this.catchUp();
			return this.drawSoon();
		}
		this.callEvent(type, d);
		if (this.presence(type, d)) return;
		this.notice(type, d);
		if (type === 'MESSAGE_CREATE') {
			if (d.channel_id === this.channel?.id) return this.add(d);
			if (d.author.id === this.me.id) return;
			this.unread.set(d.channel_id, d.guild_id ?? '');
			this.newest.set(d.channel_id, d.id);
			if (!d.guild_id) this.raise(d.channel_id);
		} else if (d?.channel_id === this.channel?.id) {
			const m = this.messages.find((x) => x.id === (d.id ?? d.message_id));
			if (type === 'MESSAGE_UPDATE' && m) this.put(d);
			else if (type === 'MESSAGE_DELETE') this.messages = this.messages.filter((x) => x.id !== d.id);
			else if (type === 'MESSAGE_REACTION_ADD' && m) this.count(m, d.emoji, 1);
			else if (type === 'MESSAGE_REACTION_REMOVE' && m) this.count(m, d.emoji, -1);
			else if (type === 'TYPING_START' && d.user_id !== this.me.id) {
				const user = d.member?.user ?? this.channel.users.find((u) => u.id === d.user_id);
				if (user) this.typing.set(d.user_id, { name: nameOf(user), until: Date.now() + 9000 });
			} else return;
		} else return;
		this.drawSoon();
	}

	raise(id) {
		const t = this.tabs.direct;
		const chosen = t.items[t.index];
		const i = t.items.findIndex((x) => x.id === id);
		if (i < 0) return void this.loadDirect().catch(() => {});
		t.items.unshift(...t.items.splice(i, 1));
		t.index = Math.max(0, t.items.indexOf(chosen));
		this.placePeople('direct');
	}

	count(m, emoji, by) {
		this.cache.delete(m);
		const same = (x) => (x.emoji.id ?? x.emoji.name) === (emoji.id ?? emoji.name);
		m.reactions ??= [];
		const r = m.reactions.find(same);
		if (r) r.count += by;
		else if (by > 0) m.reactions.push({ emoji, count: 1 });
		m.reactions = m.reactions.filter((x) => x.count > 0);
	}

	setText(text) {
		this.text = graphemes(text);
		this.cursor = this.text.length;
	}

	mentions(text) {
		const people = new Map([...this.channel.users, ...this.messages.map((m) => m.author)].map((u) => [u.username?.toLowerCase(), u.id]));
		return text.replace(/(?<![\w<])@([\w.]{2,32})/g, (all, name) => (people.has(name.toLowerCase()) ? `<@${people.get(name.toLowerCase())}>` : all));
	}

	async submit() {
		const text = this.text.join('').trim();
		if (!text) return;
		const command = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(text);
		if (command && !this.mode) {
			this.setText('');
			return this.command(command[1].toLowerCase(), (command[2] ?? '').trim(), text);
		}
		if (this.mode?.kind === 'ask') {
			const { mode } = this;
			this.mode = null;
			this.setText('');
			try {
				return await mode.done(text);
			} catch (e) {
				if (!this.mode && !this.text.length) {
					this.mode = mode;
					this.setText(text);
				}
				throw e;
			}
		}
		if (!this.channel) throw new UserError('Open a chat first.');
		const { id } = this.channel;
		const mode = this.mode;
		const body = this.mentions(text.startsWith('//') ? text.slice(1) : text);
		if (body.length > 2000 && mode?.kind !== 'react') throw new UserError(`Discord allows 2000 characters, this has ${body.length}.`);
		this.setText('');
		this.mode = null;
		this.sending++;
		const send = async () => {
			if (mode?.kind === 'edit') {
				const m = await api.editMessage(this.token, id, mode.id, body);
				if (this.channel?.id === id) this.put(m);
			} else if (mode?.kind === 'react') await api.react(this.token, id, mode.id, text);
			else {
				this.add(await api.sendMessage(this.token, id, { content: body, reply: mode?.id }));
				if (this.channel?.id === id) this.scroll = 0;
				if (this.channel?.id === id && this.away) await this.openChannel(this.channel);
			}
		};
		const mine = this.queue.then(send);
		this.queue = mine.catch(() => {});
		try {
			await mine;
			this.say('');
		} catch (e) {
			if (!this.text.length && this.channel?.id === id) {
				this.setText(text);
				this.mode = mode;
			}
			throw e;
		} finally {
			this.sending--;
		}
	}

	async command(name, rest, all) {
		if (name === 'quit' || name === 'logout') return this.quit(name);
		if (name === 'help') return this.openSide('keys');
		if (name === 'join' && !rest) return this.joinActive();
		if (name === 'join') {
			const code = /^(?:https?:\/\/)?(?:discord\.gg\/|discord(?:app)?\.com\/invite\/)?([\w-]+)\/?$/.exec(rest)?.[1];
			if (!code) throw new UserError('Write it like /join discord.gg/abc');
			this.open(`https://discord.gg/${code}`);
			return this.say('The invite is open in the browser. Accept it there and the server shows up here.');
		}
		if (name === 'friend') {
			const who = rest.replace(/^@/, '');
			if (!/^[\w.]{2,32}$/.test(who)) throw new UserError('Write it like /friend username');
			await api.befriendName(this.token, who.toLowerCase());
			this.loadDirect().catch(() => {});
			return this.say(`Friend request sent to ${who}.`);
		}
		if (name === 'mute') return this.toggleMute();
		if (name === 'deafen') return this.toggleDeaf();
		if (name === 'hangup') return this.inMyCall().end();
		if (name === 'share') return this.toggleShare();
		if (name === 'sound') return this.soundMenu();
		if (name === 'search') return this.search(rest);
		if (name === 'watch') {
			if (rest) return this.watch(this.find(rest));
			this.inMyCall();
			const all = this.watchActions();
			if (!all.length) throw new UserError('Nobody is sharing a screen or camera in your call.');
			return all.length === 1 ? all[0].run() : this.openMenu('What do you want to watch?', all);
		}
		if (name === 'volume') {
			const [, who, much] = /^(\S.*?)(?:\s+(\d{1,3})%?)?$/.exec(rest) ?? [];
			if (!who || Number(much) > 200) throw new UserError('Write it like /volume sam 50 (0 to 200)');
			return much ? this.setVolume(this.find(who), Number(much)) : this.volumeMenu(this.find(who));
		}
		if (name === 'pins' || name === 'threads') {
			if (!this.channel) throw new UserError('Open a chat first.');
			if (name === 'pins') return this.openPins(this.channel);
			if (!this.channel.guild || this.channel.thread || this.channel.voice) throw new UserError('Only text channels have threads.');
			return this.openThreads(this.channel);
		}
		if (name === 'voice' || name === 'call') {
			const x = this.channel;
			if (this.ring && this.ring.id !== x?.id) return this.callMenu(this.ring.item);
			return !x || (x.guild && !x.voice) ? this.joinActive() : this.joinCall(x);
		}
		if (!['file', 'gif'].includes(name)) {
			this.setText(all);
			throw new UserError(`/${name} is not a command here. /help shows them. Use // to send a message that starts with /.`);
		}
		if (!this.channel) throw new UserError('Open a chat first.');
		const { id } = this.channel;
		if (!rest) throw new UserError(name === 'file' ? 'Write it like /file C:\\Videos\\clip.mp4' : 'Write it like /gif happy cat');
		if (name === 'gif') {
			const list = (await api.searchGifs(this.token, rest)).filter((g) => g.url).slice(0, 25);
			if (!list.length) throw new UserError('No GIF found.');
			if (this.channel?.id !== id) return;
			const items = list.map((g) => ({ kind: 'gif', label: oneLine(g.title) || oneLine(g.url.split('/').pop()), url: g.url, channel: id }));
			this.listing(`GIF: ${oneLine(rest)}`, items);
			return this.say('Click or Enter sends the GIF, Ctrl+O looks at it in the browser first, Esc goes back.');
		}
		const path = rest.replace(/^(["'])(.*)\1$/, '$2').replace(/^~(?=[\\/])/, homedir());
		const info = await stat(path).catch(() => null);
		if (!info?.isFile()) {
			this.setText(all);
			throw new UserError(`File not found: ${oneLine(path)}`);
		}
		this.say(`Sending ${basename(path)} (${(info.size / 1e6).toFixed(1)} MB)...`);
		this.add(await api.sendMessage(this.token, id, { file: { name: basename(path), blob: await openAsBlob(path) } }));
		this.say('Sent.');
	}

	async key(text, k) {
		if (k.name === 'paste-start' || k.name === 'paste-end') {
			this.pasting = k.name === 'paste-start';
			if (this.pasting) [this.focus, this.overlay] = ['write', null];
			return;
		}
		if (this.pasting) return this.type(k.name === 'return' || k.name === 'enter' ? '\n' : text);
		if (k.ctrl && k.name === 'c') return this.quit();
		if (k.name === 'f9' && this.ring) return this.callMenu(this.ring.item);
		if (k.name === 'f10') return this.talkKey();
		if (this.overlay?.menu) return this.menuKey(k);
		if (this.overlay?.watch && k.name !== 'f9') return this.watchKey(text, k);
		if (this.overlay && !this.overlay.watch) return this.closeOverlay();
		if (k.name === 'f6') return this.actions();
		if (k.name === 'f9') return this.callMenu(this.call?.item ?? this.channel);
		const f = ['f1', 'f2', 'f3'].indexOf(k.name);
		if (f >= 0) return this.show(TABS[f][0]);
		const side = { f4: 'keys', f5: 'news', f7: 'people', f8: 'calls' }[k.name];
		if (side) return this.toggleSide(side);
		if (k.name !== 'd' && k.name !== 'delete') this.sure = '';
		if (k.name === 'tab') {
			const order = ['list', ...(this.channel ? ['messages'] : []), 'write', ...(this.sideTab && this.sideTab !== 'keys' ? ['side'] : [])];
			this.focus = order[(Math.max(0, order.indexOf(this.focus)) + (k.shift ? order.length - 1 : 1)) % order.length];
			if (this.focus !== 'messages') this.picked = '';
			else this.picked = this.messages.at(-1)?.id ?? '';
			return;
		}
		if (this.focus === 'side') return this.sideKey(k);
		if (k.name === 'pageup' || k.name === 'pagedown') {
			if (!this.channel) return;
			const page = Math.max(1, this.height - 2);
			this.picked = '';
			if (k.name === 'pageup' && this.scroll + this.height >= this.total) await this.older();
			if (k.name === 'pagedown' && this.scroll <= page) await this.newer();
			this.scroll = Math.max(0, Math.min(this.scroll + (k.name === 'pageup' ? page : -page), this.lines().length - this.height));
			return;
		}
		if (this.focus === 'list') return this.listKey(text, k);
		if (this.focus === 'messages') return this.messageKey(text, k);
		return this.writeKey(text, k);
	}

	watchKey(text, k) {
		const { screen } = this.call?.watch ?? {};
		if (k.name === 'escape') return this.call?.unwatch();
		if (k.name === 'tab') {
			this.overlay = null;
			return this.say('Still watching. The Watch button goes back to it.');
		}
		if (!screen) return;
		const way = { left: [-PAN, 0], right: [PAN, 0], up: [0, -PAN], down: [0, PAN] }[k.name];
		if (way) screen.move(screen.zoom, ...way);
		else if (text === '+' || text === '=') screen.move(screen.zoom + 1);
		else if (text === '-') screen.move(screen.zoom - 1);
	}

	openSide(tab) {
		this.side = tab;
		this.sideTop = 0;
		this.newsAt = 0;
		this.peopleAt = 1;
		this.focus = tab !== 'keys' || !this.wide ? 'side' : this.focus;
	}
	closeSide() {
		this.side = null;
		if (this.focus === 'side') this.focus = this.channel ? 'write' : 'list';
	}
	toggleSide(tab) {
		if (this.sideTab === tab) this.closeSide();
		else this.openSide(tab);
	}
	sideKey(k) {
		const by = { up: -1, down: 1, pageup: -10, pagedown: 10 }[k.name];
		if (k.name === 'escape') {
			if (!this.wide) return this.closeSide();
			this.focus = 'list';
		} else if (this.sideTab === 'keys') this.sideTop += by ?? 0;
		else if (['people', 'calls'].includes(this.sideTab)) {
			if (by) this.movePeople(by);
			else if (k.name === 'return') return this.actions();
		} else if (by) this.newsAt = Math.max(0, Math.min(this.news.length - 1, this.newsAt + by));
		else if (k.name === 'return') return this.openNews(this.news[this.newsAt]);
	}

	async listKey(text, k) {
		const { level, rows } = this;
		if ((k.name === 'left' || k.name === 'right') && !this.extra) {
			const i = TABS.findIndex(([id]) => id === this.tab) + (k.name === 'left' ? 2 : 1);
			this.show(TABS[i % 3][0]);
		} else if (k.name === 'up' || k.name === 'down') {
			const by = k.name === 'up' ? -1 : 1;
			let i = level.index + by;
			while (rows[i]?.kind === 'heading') i += by;
			if (rows[i]) level.index = i;
		} else if (k.name === 'return') {
			await this.choose(rows[level.index]);
		} else if (k.name === 'escape' || (k.name === 'backspace' && !level.filter)) {
			if (level.filter) level.filter = '';
			else if (this.extra) this.extra = null;
			else if (this.tab === 'channels') this.show('servers');
		} else if (k.name === 'delete') {
			const x = rows[level.index];
			const remove = x?.kind === 'friend' ? this.personActions(x.users[0])[0] : x && this.leaveAction(x);
			if (remove) return remove.run();
			this.say(x?.owner ? 'You own this server. Give it to someone else or delete it in the official app first.' : 'Nothing to remove here.');
		} else if (k.ctrl && k.name === 'o' && rows[level.index]?.kind === 'gif') this.open(rows[level.index].url);
		else {
			if (k.name === 'backspace') level.filter = graphemes(level.filter).slice(0, -1).join('');
			else if (text && !k.ctrl && !k.meta && clean(text)) level.filter += clean(text);
			else return;
			level.index = Math.max(0, this.rows.findIndex((x) => x.kind !== 'heading'));
		}
	}

	async choose(item) {
		if (!item || item === this.busy) return;
		this.busy = item;
		const { level } = this;
		if (level.filter && level.items.includes(item)) Object.assign(level, { filter: '', index: level.items.indexOf(item) });
		try {
			await this.enter(item);
		} finally {
			if (this.busy === item) this.busy = null;
		}
	}

	closeOverlay() {
		this.overlay = null;
		this.say('');
	}

	openMedia(x) {
		this.open(x.url);
		this.say(`Opened in the browser: ${oneLine(x.label || x.url)}`);
	}
	enlarge(x) {
		const size = fit(x.w, x.h, this.chatWidth - 2, this.height) ?? { cols: Math.min(60, this.chatWidth - 2), rows: Math.min(20, this.height) };
		this.overlay = { pic: { media: x, ...size } };
		this.say('Any key or click closes the picture.');
	}

	async mouse(button, x, y) {
		if (button === 64 || button === 65) {
			const by = button === 64 ? 1 : -1;
			if (this.overlay?.watch) return void this.call?.watch?.screen.move(this.call.watch.screen.zoom + by);
			if (this.overSide(x)) {
				if (this.sideTab === 'keys') this.sideTop -= by * WHEEL;
				else if (['people', 'calls'].includes(this.sideTab)) this.movePeople(-by * WHEEL);
				else this.newsAt = Math.max(0, Math.min(this.news.length - 1, this.newsAt - by));
				return;
			}
			if (x < this.listWidth) {
				const { level, rows } = this;
				let i = Math.max(0, Math.min(rows.length - 1, level.index - by * WHEEL));
				while (rows[i]?.kind === 'heading') i -= by;
				if (rows[i]) level.index = i;
				return;
			}
			if (!this.channel || this.overlay) return;
			this.picked = '';
			if (by > 0 && this.scroll + this.height >= this.total) await this.older();
			if (by < 0 && this.scroll <= WHEEL) await this.newer();
			this.scroll = Math.max(0, this.scroll + by * WHEEL);
			return;
		}
		if (button !== 0 && button !== 2) return;
		if (this.ring && y === this.size.rows - 2) {
			if (x >= 1 && x < 9) return this.joinCall(this.ring.item);
			if (x >= 10 && x < 19) return this.declineCall(this.ring.id);
			return;
		}
		const spot = this.call && button === 0 && y === this.size.rows - 3 && this.spots.find((s) => x >= s.from && x < s.to);
		if (spot) return spot.run();
		const { menu } = this.overlay ?? {};
		const inChat = x >= this.listWidth && !(this.sideWidth && x >= this.size.cols - SIDE);
		if (menu && button === 0 && inChat && y > 2 && menu.items[y - 3 + menu.top]) return this.runAction(menu.items[y - 3 + menu.top]);
		if (this.overlay?.watch) return;
		if (this.overlay) return this.closeOverlay();
		if (button === 2) return this.rightClick(x, y);
		if (y > this.height) return void (y === this.size.rows - 1 && (this.focus = 'write'));
		const bar = x - (this.size.cols - SIDE_BAR);
		if (y === 0 && bar >= 0) {
			let end = 0;
			return this.toggleSide(SIDE_TABS.find(([, name]) => bar < (end += name.length + 2))[0]);
		}
		if (this.overSide(x)) {
			const i = this.sideRows?.[y - 1];
			if (['people', 'calls'].includes(this.sideTab)) return this.rightClick(x, y);
			if (this.sideTab !== 'news' || i === undefined) return;
			this.newsAt = i;
			return this.openNews(this.news[i]);
		}
		if (x < this.listWidth) {
			this.focus = 'list';
			if (y === 0) {
				if (this.extra) return void (this.extra = null);
				let end = 0;
				for (const [id, name] of TABS) if (x < (end += name.length + 2)) return this.show(id);
				return;
			}
			const i = this.top + y - 2;
			const item = y > 1 ? this.rows[i] : null;
			if (!item || item.kind === 'heading') return;
			this.level.index = i;
			this.drawSoon();
			return this.choose(item);
		}
		const hit = this.view?.[y - 1];
		if (!hit?.id) return;
		if (hit.thread) return this.openThread(hit.thread);
		if (hit.media?.url) return hit.media.image && hit.media.kind !== 'video' && hit.media.kind !== 'link' ? this.enlarge(hit.media) : this.openMedia(hit.media);
		this.focus = 'messages';
		this.picked = hit.id;
	}

	rightClick(x, y) {
		if (y < 1 || y > this.height) return;
		if (this.overSide(x)) {
			const i = this.sideTab === 'keys' ? undefined : this.sideRows?.[y - 1];
			if (i === undefined) return;
			if (['people', 'calls'].includes(this.sideTab)) this.peopleAt = i;
			else this.newsAt = i;
			this.focus = 'side';
		} else if (x < this.listWidth) {
			const i = this.top + y - 2;
			if (y > 1 && this.rows[i]?.inside) return this.personMenu(this.userOf(this.rows[i].state.user_id), this.rows[i].state);
			if (y < 2 || !this.rows[i] || this.rows[i].kind === 'heading') return;
			this.level.index = i;
			this.focus = 'list';
		} else {
			const hit = this.view?.[y - 1];
			if (!hit?.id) return;
			this.picked = hit.id;
			this.focus = 'messages';
		}
		return this.actions();
	}

	async messageKey(text, k) {
		const i = this.messages.findIndex((m) => m.id === this.picked);
		const m = this.messages[i];
		if (k.name === 'up') {
			if (i === 0) await this.older();
			const now = this.messages.findIndex((x) => x.id === this.picked);
			this.picked = this.messages[now < 0 ? this.messages.length - 1 : Math.max(0, now - 1)]?.id ?? '';
			return;
		}
		if (k.name === 'down') {
			if (i === this.messages.length - 1) await this.newer();
			return void (this.picked = this.messages[Math.min(this.messages.length - 1, i + 1)]?.id ?? '');
		}
		if (k.name === 'escape' && this.away) return this.openChannel(this.channel);
		if (k.name === 'escape') return void ((this.focus = 'write'), (this.picked = ''), (this.scroll = 0));
		if (!m) return;
		const mine = m.author.id === this.me.id;
		if (text === 'r') this.begin('reply', m);
		else if (text === '+') this.begin('react', m);
		else if (text === 'e') {
			if (!mine) throw new UserError('You can only edit your own messages.');
			this.begin('edit', m);
		} else if (text === 'd' || k.name === 'delete') {
			if (!mine) throw new UserError('You can only delete your own messages.');
			if (this.sure !== m.id) {
				this.sure = m.id;
				return this.say('Press it again to delete this message for everyone.', 'warn');
			}
			this.sure = '';
			await this.removeMessage(m);
		} else if (text === 'o') {
			const x = media(m).find((y) => y.url);
			if (!x) throw new UserError('Nothing to open in this message.');
			this.openMedia(x);
		} else if (text === 'v') {
			const x = media(m).find((y) => y.image);
			if (!x) throw new UserError('No picture in this message. Press o to open files and videos.');
			this.enlarge(x);
		}
	}

	type(text) {
		const add = graphemes(clean(text));
		this.text.splice(this.cursor, 0, ...add);
		this.cursor += add.length;
	}

	async writeKey(text, k) {
		if (k.name === 'return') return this.submit();
		if (k.ctrl && k.name === 'n') return this.type('\n');
		if (k.name === 'escape') {
			if (this.mode) this.setText('');
			else this.focus = 'list';
			this.mode = null;
		} else if (k.name === 'backspace') {
			if (this.cursor) this.text.splice(--this.cursor, 1);
		} else if (k.name === 'delete') this.text.splice(this.cursor, 1);
		else if (k.name === 'left') this.cursor = Math.max(0, this.cursor - 1);
		else if (k.name === 'right') this.cursor = Math.min(this.text.length, this.cursor + 1);
		else if (k.name === 'home') this.cursor = 0;
		else if (k.name === 'end') this.cursor = this.text.length;
		else if (k.ctrl && k.name === 'u') this.setText('');
		else if (text && !k.ctrl && !k.meta) this.type(text);
	}

	get size() {
		return { cols: this.output.columns || 80, rows: this.output.rows || 24 };
	}
	get wide() {
		return this.size.cols >= SIDE_FROM;
	}
	get sideTab() {
		if (this.overlay?.watch) return null;
		return this.side === undefined ? (this.wide ? 'keys' : null) : this.side;
	}
	get sideWidth() {
		return this.wide && this.sideTab ? SIDE : 0;
	}
	overSide(x) {
		return !!this.sideTab && (this.wide ? x >= this.size.cols - SIDE : x >= this.listWidth);
	}
	get listWidth() {
		if (this.overlay?.watch) return 0;
		const { cols } = this.size;
		return cols < 70 ? (this.focus === 'list' && !this.overlay ? cols : 0) : Math.max(28, Math.min(36, Math.floor((cols - this.sideWidth) / 3)));
	}
	get chatWidth() {
		const side = this.sideWidth;
		return Math.max(10, this.size.cols - this.listWidth - (this.listWidth ? 1 : 0) - (side ? side + 1 : 0));
	}
	get height() {
		return Math.max(1, this.size.rows - 4);
	}

	linesOf(i) {
		const m = this.messages[i];
		const before = this.messages[i - 1];
		const max = this.chatWidth - 2;
		const rows = Math.min(PICTURE.rows, Math.max(1, this.height - 2));
		const known = this.cache.get(m);
		if (known && known.before === before?.id && known.max === max && known.rows === rows) return known.lines;
		const place = (x) => {
			const size = fit(x.w, x.h, Math.min(PICTURE.cols, max - 2), rows);
			return size && { media: x, ...size };
		};
		const lines = messageLines(m, { before, max, me: this.me.id, channels: this.names, place });
		for (const l of lines) l.id = m.id;
		this.cache.set(m, { before: before?.id, max, rows, lines });
		return lines;
	}
	lines() {
		return this.messages.flatMap((_, i) => this.linesOf(i));
	}

	listPane(rows) {
		const items = this.rows;
		const { index, title, filter } = this.level;
		const fresh = (x) => this.unread.has(x.id) || (x.kind === 'guild' && this.newServers.has(x.id));
		this.newServers = new Set(this.unread.values());
		const marks = { servers: [...this.newServers].some(Boolean), direct: this.newServers.has('') };
		const bar = TABS.map(([id, name]) => [id === this.tab ? 'pick' : marks[id] ? 'unread' : 'dim', `${marks[id] ? '*' : ' '}${name} `]);
		const out = [this.extra ? [['pick', ' Back ']] : bar, [['bold', ` ${title}`], ['warn', filter ? `  search: ${filter}` : '']]];
		const room = rows - 1;
		const top = (this.top = Math.max(0, Math.min(index - Math.floor(room / 2), items.length - room)));
		for (let r = 0; r < room; r++) {
			const x = items[top + r];
			if (!x) out.push(!items.length && !r ? [['dim', this.tab === 'channels' ? ' Choose a server first.' : ' Nothing here yet.']] : []);
			else if (x.inside) out.push([[this.speaks(x.state) ? 'mine' : 'dim', `    ${x.label}`]]);
			else if (x.kind === 'heading') out.push([['dim', ` ${x.label}`]]);
			else {
				const isNew = fresh(x);
				const chosen = top + r === index;
				const open = x.id === this.channel?.id || (x.kind === 'guild' && x.id === this.server);
				const style = chosen && this.focus === 'list' ? 'pick' : isNew ? 'unread' : open ? 'bold' : '';
				const dot = this.tab === 'direct' && !x.group && x.users?.length === 1 && this.dot(x.users[0].id);
				out.push([[style, isNew ? '*' : ' '], dot || [style, x.mark ?? ''], [style, `${x.mark ? ' ' : ''}${x.label}`], this.callSign(x)]);
			}
		}
		return out;
	}

	picture(pic, row) {
		let p = this.now.get(pic);
		if (!p) {
			p = this.pictures.show(pic);
			this.now.set(pic, p);
			if (p.next) this.due = Math.min(this.due, p.next);
		}
		if (p.lines) return ['', p.lines[row], pic.cols];
		return ['dim', row ? '' : p.failed ? '(no preview, press o to open)' : 'loading picture...'];
	}

	inCall(c) {
		const names = this.calls.people(c.id).map((s) => (s.user_id === this.me.id ? 'you' : nameOf(this.userOf(s.user_id))));
		return names.length ? `  in call: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}` : '';
	}
	callSign(x) {
		if (x.kind !== 'channel') return ['', ''];
		if (this.ring?.id === x.id) return ['unread', '  calling you'];
		const all = this.calls.people(x.id);
		const n = all.length;
		if (all.some((s) => s.self_stream)) return ['unread', x.voice ? `  ${n}, live` : `  in a call: ${n}, live`];
		return n ? ['mine', x.voice ? `  ${n}` : `  in a call: ${n}`] : ['', ''];
	}
	dot(id) {
		return DOTS[this.statusOf(id)];
	}

	sidePane(rows, max) {
		if (this.sideTab === 'keys') {
			this.sideTop = Math.max(0, Math.min(this.sideTop, KEYS.length - rows));
			return KEYS.slice(this.sideTop, this.sideTop + rows).map(([key, what]) => (what ? [['name', ` ${key.padEnd(12)}`], ['', what]] : [['dim', ` ${key}`]]));
		}
		this.sideRows = [];
		if (['people', 'calls'].includes(this.sideTab)) {
			const all = this.sideList();
			if (!all.length && this.sideTab === 'calls') return [[['dim', ' Nobody is in a call right now.']]];
			if (!all.length) return [[['dim', this.channel || this.server ? ' Open a channel to see its people.' : ' Open a server or a chat first.']]];
			if (!all[this.peopleAt] || all[this.peopleAt].title) this.peopleAt = all.findIndex((x) => !x.title);
			const top = Math.max(0, Math.min(this.peopleAt - Math.floor(rows / 2), all.length - rows));
			return all.slice(top, top + rows).map((x, r) => {
				if (x.title) return [['dim', ` ${x.title}`]];
				this.sideRows[r] = top + r;
				const chosen = this.focus === 'side' && top + r === this.peopleAt ? 'pick' : '';
				if (x.item) return [[chosen || 'bold', ` ${x.item.mark} ${x.item.label}`], this.ring?.id === x.item.id ? ['unread', '  calling you'] : ['', '']];
				if (x.state) return [['', '   '], this.dot(x.user.id) ?? ['', ' '], [chosen || (this.speaks(x.state) ? 'mine' : ''), ` ${nameOf(x.user)}${x.user.id === this.me.id ? ' (you)' : ''}`], ['dim', `  ${signs(x.state)}`]];
				return [['', ' '], this.dot(x.user.id) ?? ['', ' '], [chosen, ` ${nameOf(x.user)}`]];
			});
		}
		if (this.awake) this.newsSeen = true;
		if (!this.news.length) return [[['dim', ' Nothing new yet.']], [['dim', ' Messages, mentions, reactions,']], [['dim', ' friend requests and calls']], [['dim', ' show up here.']]];
		const today = new Date().toDateString();
		const all = this.news.flatMap((n, i) => {
			const at = new Date(n.at);
			const when = at.toDateString() === today ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : at.toLocaleDateString([], { day: 'numeric', month: 'short' });
			const chosen = this.focus === 'side' && i === this.newsAt;
			return [[[chosen ? 'pick' : 'name', ` ${n.who || 'Discord'}`], ['dim', `  ${when}`]], ...wrap(n.text.slice(0, 300), max - 4).slice(0, 2).map((l) => [['', `   ${l}`]])].map((line) => ({ i, line }));
		});
		const first = all.findIndex((l) => l.i === this.newsAt);
		const top = Math.max(0, Math.min(first - Math.floor(rows / 3), all.length - rows));
		const view = all.slice(top, top + rows);
		this.sideRows = view.map((l) => l.i);
		return view.map((l) => l.line);
	}

	chatPane(rows) {
		this.view = [];
		if (this.overlay) {
			const { menu, pic, watch } = this.overlay;
			if (watch) return this.watchPane(rows);
			if (menu) {
				menu.top = Math.max(0, menu.index - (rows - 3));
				return [[], [['bold', `  ${menu.title}`]], ...menu.items.map((a, i) => [['', '  '], [i === menu.index ? 'pick' : a.danger ? 'bad' : '', ` ${a.label} `]]).slice(menu.top)];
			}
			return Array.from({ length: Math.min(rows, pic.rows) }, (_, r) => [['', ' '], this.picture(pic, r)]);
		}
		if (!this.channel) return [[], [['dim', '  Choose a server or a friend on the left.']]];
		const all = this.lines();
		this.total = all.length;
		const first = this.picked ? all.findIndex((l) => l.id === this.picked) : -1;
		if (first >= 0) {
			const last = all.findLastIndex((l) => l.id === this.picked);
			const bottom = all.length - this.scroll;
			if (last >= bottom) this.scroll = all.length - last - 1;
			if (first < bottom - rows) this.scroll = all.length - Math.min(first + rows, all.length);
		}
		this.scroll = Math.max(0, Math.min(this.scroll, all.length - rows));
		const end = all.length - this.scroll;
		this.view = all.slice(Math.max(0, end - rows), end);
		while (this.view.length < rows) this.view.unshift({ line: [] });
		return this.view.map((l) => {
			const mark = l.id && l.id === this.picked ? ['warn', '| '] : ['', '  '];
			if (l.pic) return [mark, ['', '  '], this.picture(l.pic, l.row)];
			const dot = l.user && this.dot(l.user);
			return dot ? [[mark[0], mark[1][0]], dot, ['', ' '], ...l.line] : [mark, ...l.line];
		});
	}

	watchPane(rows) {
		const w = this.call?.watch;
		if (!w) return [];
		const cols = this.chatWidth;
		w.screen.fit(cols, rows);
		const lines = w.screen.lines(this.pictures.deep);
		if (!lines) return [[], [['dim', '  Waiting for the picture...']]];
		return lines.slice(0, rows).map((l) => (w.screen.last.cols <= cols ? [['', l, w.screen.last.cols]] : []));
	}
	callBar() {
		const { call } = this;
		const off = call.mute || call.deaf;
		this.spots = [];
		const line = [['', ' ']];
		let at = 1;
		for (const [style, name, run] of [['pick', off ? ' Unmute ' : ' Mute ', () => this.toggleMute()], ['bad', ' Leave ', () => call.end()], ...(call.share ? [['bad', ' Stop sharing ', () => call.unshare()]] : []), ...(call.watch && !this.overlay?.watch ? [['pick', ' Watch ', () => void (this.overlay = { watch: true })]] : [])]) {
			this.spots.push({ from: at, to: at + name.length, run });
			line.push([style, name], ['', ' ']);
			at += name.length + 1;
		}
		if (call.state !== 'on') return [...line, ['warn', ` Joining ${call.item.label}...`]];
		const s = Math.floor((Date.now() - call.since) / 1000);
		const time = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
		const live = call.share ? ['unread', `  LIVE, ${call.share.stream.viewers} watching`] : ['', ''];
		const mic = call.deaf ? ['bad', '  sound off'] : call.mute ? ['bad', '  mic off'] : [call.isSpeaking(this.me.id) ? 'mine' : 'dim', this.settings.hold ? '  hold F10 to talk' : '  mic on'];
		return [...line, mic, ['bold', `  ${call.item.label}`], ['dim', `  ${time}`], live];
	}
	writing(max) {
		const show = (g) => (g === '\n' ? '\u21b5' : g);
		let start = this.cursor;
		let used = 0;
		while (start > 0 && used + width(show(this.text[start - 1])) < max) used += width(show(this.text[--start]));
		return { text: this.text.slice(start).map(show).join(''), at: used };
	}

	frame() {
		const { cols } = this.size;
		const rows = this.height;
		const [listW, chatW] = [this.listWidth, this.chatWidth];
		this.now = new Map();
		this.due = Infinity;
		const list = listW ? this.listPane(rows) : [];
		const c = this.channel;
		const state = { live: '', connecting: '  connecting...', refused: '  not connected' }[this.live];
		const seen = this.overlay?.watch && this.call?.watch;
		const chat = [seen ? [['bold', ` ${nameOf(this.userOf(seen.user))}'s ${seen.kind}`], ['dim', seen.screen.zoom > 1 ? `  zoom ${seen.screen.zoom}x` : '']] : [['bold', c ? ` ${c.mark ?? '#'} ${c.label}` : ' discord-cli'], ['warn', state], ['mine', c ? this.inCall(c) : ''], ['dim', this.scroll || this.away ? '  (older messages)' : '']], ...this.chatPane(rows)];
		const sideW = this.sideWidth;
		const side = this.sideTab ? this.sidePane(rows, sideW || chatW) : [];
		const line = '\x1b[90m|\x1b[0m';
		const fresh = { news: !this.newsSeen, calls: !!this.ring };
		const bar = SIDE_TABS.map(([id, name]) => [id === this.sideTab ? 'pick' : fresh[id] ? 'unread' : 'dim', `${fresh[id] ? '*' : ' '}${name} `]);
		const out = Array.from({ length: rows + 1 }, (_, r) => {
			if (listW >= cols) return paint(list[r] ?? [], cols);
			const left = listW ? paint(list[r] ?? [], listW) + line : '';
			if (!r) return left + (sideW ? paint(chat[0], chatW) + line + paint([], sideW - SIDE_BAR) : paint(chat[0], chatW - SIDE_BAR)) + paint(bar, SIDE_BAR);
			if (sideW) return left + paint(chat[r] ?? [], chatW) + line + paint(side[r - 1] ?? [], sideW);
			return left + paint((this.sideTab && !this.overlay ? side[r - 1] : chat[r]) ?? [], chatW);
		});
		for (const [id, t] of this.typing) if (t.until < Date.now()) this.typing.delete(id);
		const typing = this.typing.size ? `${[...this.typing.values()].map((t) => t.name).join(', ')} is typing...` : '';
		out.push(paint(this.call ? this.callBar() : [['dim', '-'.repeat(cols)]], cols));
		const { ring } = this;
		out.push(paint(ring ? [['', ' '], ['pick', ' Answer '], ['', ' '], ['bad', ' Decline '], ['unread', `  ${ring.text}`], this.note?.style === 'bad' ? ['bad', `  ${this.note.text}`] : ['dim', '  (F9)']] : [[this.note?.style ?? 'dim', ` ${this.note?.text || typing}`]], cols - 1));
		const label = ` ${this.mode ? `${this.mode.label} (Esc cancels)` : this.sending ? 'Sending' : 'Write'}> `;
		const w = this.writing(cols - width(label) - 1);
		out.push(paint([[this.focus === 'write' ? 'bold' : 'dim', label], ['', w.text]], cols - 1));
		return { lines: out, column: width(label) + w.at + 1 };
	}

	draw() {
		clearTimeout(this.soon);
		clearTimeout(this.nextFrame);
		this.soon = null;
		if (this.ended || !this.quit) return;
		const { lines, column } = this.frame();
		let out = '';
		lines.forEach((l, i) => {
			if (l !== this.shown[i]) out += `\x1b[${i + 1};1H${l}\x1b[K`;
		});
		this.shown = lines;
		const cursor = this.focus === 'write' ? `\x1b[${lines.length};${column}H\x1b[?25h` : '';
		if (out || cursor !== this.wasCursor) this.output.write(`\x1b[?2026h\x1b[?25l${out}${cursor}\x1b[?2026l`);
		this.wasCursor = cursor;
		if (this.due < Infinity && this.awake) this.nextFrame = setTimeout(() => this.draw(), Math.max(this.due, 30));
	}

	drawSoon() {
		this.soon ??= setTimeout(() => this.draw(), 5);
	}
}
