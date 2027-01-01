import { randomUUID } from 'node:crypto';

export const DISBOARD_ID = '302050872383242240';
const DISCORD_EPOCH = 1420070400000n;
const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const PROPS = Buffer.from(
	JSON.stringify({ os: 'Windows', browser: 'Chrome', browser_user_agent: UA, browser_version: '159.0.0.0', release_channel: 'stable', client_build_number: 700817 })
).toString('base64');

const BUMP = { id: '947088344167366698', version: '1537286355519021118', name: 'bump', type: 1 };

export class UserError extends Error {
	constructor(message, { status = 0, retryAfter = 0 } = {}) {
		super(message);
		this.name = 'UserError';
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

function base() {
	const test = process.env.DISCORD_API_URL;
	if (test && ['127.0.0.1', 'localhost'].includes(new URL(test).hostname)) return test;
	return 'https://discord.com/api/v10';
}

const MESSAGES = {
	401: 'Discord refused the token. Log in again.',
	403: "This account isn't allowed to do that in this channel.",
	404: "Discord can't find this server or channel."
};

async function request(token, path, { method, body, form, timeout = 15000 } = {}) {
	let r;
	try {
		r = await fetch(base() + path, {
			method: method ?? (body || form ? 'POST' : 'GET'),
			headers: { authorization: token, 'user-agent': UA, 'x-super-properties': PROPS, ...(form ? {} : { 'content-type': 'application/json' }) },
			body: form ?? (body && JSON.stringify(body)),
			signal: AbortSignal.timeout(timeout)
		});
	} catch {
		throw new UserError("Discord can't be reached. Check the internet connection.");
	}
	if (r.status === 204) return null;
	const data = await r.json().catch(() => null);
	if (r.ok) return data;
	if (r.status === 429)
		throw new UserError('Discord asked to slow down.', { status: 429, retryAfter: Math.ceil(Number(data?.retry_after) || 60) });
	if (data?.captcha_key) throw new UserError('Discord wants a captcha for this. Do it in the official app.', { status: r.status });
	if (r.status === 413) throw new UserError('The file is too big for this account.', { status: 413 });
	throw new UserError(MESSAGES[r.status] ?? `Discord answered with error ${r.status}${data?.message ? `: ${data.message}` : ''}.`, { status: r.status });
}

export async function me(token) {
	const u = await request(token, '/users/@me');
	if (u.bot) throw new UserError("This is a bot token. Bots can't use /bump.");
	return { id: u.id, name: u.global_name || u.username, username: u.username, global_name: u.global_name };
}

export const guilds = async (token) =>
	(await request(token, '/users/@me/guilds')).map(({ id, name, owner }) => ({ id, name, owner: !!owner })).sort((a, b) => a.name.localeCompare(b.name));

export const channels = async (token, guild) =>
	(await request(token, `/guilds/${guild}/channels`))
		.filter((c) => c.type === 0)
		.sort((a, b) => a.position - b.position)
		.map(({ id, name }) => ({ id, name }));

const sentAt = (id) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);

export async function lastBump(token, channel) {
	const list = await request(token, `/channels/${channel}/messages?limit=100`);
	const done = list.filter(
		(m) =>
			m.author?.id === DISBOARD_ID &&
			/bump (done|effectu)|bot-command-image-bump/i.test(
				(m.embeds ?? []).map((e) => `${e.title ?? ''} ${e.description ?? ''} ${e.image?.url ?? ''}`).join(' ')
			)
	);
	if (!done.length) return null;
	const m = done.reduce((a, b) => (BigInt(a.id) > BigInt(b.id) ? a : b));
	const user = (m.interaction_metadata ?? m.interaction)?.user;
	return { id: m.id, at: sentAt(m.id), by: user ? user.global_name || user.username : '' };
}

export const sendBump = (token, { guild, channel }) =>
	request(token, '/interactions', { body: {
		type: 2,
		application_id: DISBOARD_ID,
		guild_id: guild,
		channel_id: channel,
		session_id: randomUUID().replaceAll('-', ''),
		nonce: String((BigInt(Date.now()) - DISCORD_EPOCH) << 22n),
		data: { ...BUMP, options: [], attachments: [], application_command: { ...BUMP, application_id: DISBOARD_ID, options: [] } }
	} });

export const nonce = () => String((BigInt(Date.now()) - DISCORD_EPOCH) << 22n);
export const timeOf = sentAt;
export const directs = (token) => request(token, '/users/@me/channels');
export const people = (token) => request(token, '/users/@me/relationships');
const person = (id) => `/users/@me/relationships/${id}`;
export const befriend = (token, id) => request(token, person(id), { method: 'PUT', body: {} });
export const befriendName = (token, username) => request(token, '/users/@me/relationships', { body: { username, discriminator: null } });
export const block = (token, id) => request(token, person(id), { method: 'PUT', body: { type: 2 } });
export const forget = (token, id) => request(token, person(id), { method: 'DELETE' });
export const leaveServer = (token, id) => request(token, `/users/@me/guilds/${id}`, { method: 'DELETE', body: { lurking: false } });
export const closeChat = (token, id) => request(token, `/channels/${id}`, { method: 'DELETE' });
export const invite = async (token, channel) => `https://discord.gg/${(await request(token, `/channels/${channel}/invites`, { body: { max_age: 604800, max_uses: 0 } })).code}`;
export const pin = (token, channel, id, on) => request(token, `/channels/${channel}/pins/${id}`, { method: on ? 'PUT' : 'DELETE' });
export const markAllRead = (token, list) =>
	request(token, '/read-states/ack-bulk', { body: { read_states: list.map(([channel_id, message_id]) => ({ channel_id, message_id, read_state_type: 0 })) } });
export const mentions = (token) => request(token, '/users/@me/mentions?limit=25&roles=true&everyone=false');
export const ring = (token, channel) => request(token, `/channels/${channel}/call/ring`, { body: { recipients: null } });
export const stopRinging = (token, channel) => request(token, `/channels/${channel}/call/stop-ringing`, { body: {} });
export const openDirect = (token, user) => request(token, '/users/@me/channels', { body: { recipients: [user] } });

export const STREAM = 1n << 9n;
export const CONNECT = 1n << 20n;
const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;

export function can(guild, member, channel, what) {
	if (guild.owner_id === member.user.id) return true;
	const mine = new Set([guild.id, ...member.roles]);
	let have = guild.roles.filter((r) => mine.has(r.id)).reduce((p, r) => p | BigInt(r.permissions), 0n);
	if (have & ADMIN) return true;
	const apply = (list) => {
		const all = (k) => list.reduce((p, o) => p | BigInt(o[k]), 0n);
		have = (have & ~all('deny')) | all('allow');
	};
	const rules = channel.permission_overwrites ?? [];
	apply(rules.filter((o) => o.id === guild.id));
	apply(rules.filter((o) => o.id !== guild.id && mine.has(o.id)));
	apply(rules.filter((o) => o.id === member.user.id));
	return (have & what) === what;
}
export const canView = (guild, member, channel) => can(guild, member, channel, VIEW);
export const rights = (guild, member, channel) => ({ join: can(guild, member, channel, CONNECT), share: can(guild, member, channel, CONNECT | STREAM) });

export async function allChannels(token, guildId, myId) {
	const [list, guild, member] = await Promise.all([
		request(token, `/guilds/${guildId}/channels`),
		request(token, `/guilds/${guildId}`).catch(() => null),
		request(token, `/guilds/${guildId}/members/${myId}`).catch(() => null)
	]);
	if (!guild?.roles || !member?.roles) return list;
	const me = { ...member, user: { id: myId } };
	return list.filter((c) => canView(guild, me, c)).map((c) => ({ ...c, rights: rights(guild, me, c) }));
}

export const messages = (token, channel, { before, after, around } = {}) =>
	request(token, `/channels/${channel}/messages?limit=50${before ? `&before=${before}` : ''}${after ? `&after=${after}` : ''}${around ? `&around=${around}` : ''}`);

async function indexed(token, path) {
	for (let i = 0; i < 4; i++) {
		const r = await request(token, path);
		if (r?.code !== 110000) return r;
		await new Promise((done) => setTimeout(done, Math.min(5, r.retry_after || 1) * 1000));
	}
	throw new UserError('Discord is still preparing the search here. Try again in a minute.');
}
export const threads = (token, channel, offset = 0) =>
	indexed(token, `/channels/${channel}/threads/search?sort_by=last_message_time&sort_order=desc&limit=25&offset=${offset}`);
export const newPost = (token, channel, name, content) =>
	request(token, `/channels/${channel}/threads?use_nested_fields=true`, { body: { name, auto_archive_duration: 4320, message: { content } } });
export const newThread = (token, channel, name, message) =>
	request(token, `/channels/${channel}${message ? `/messages/${message}` : ''}/threads`, { body: { name, auto_archive_duration: 4320, ...(message ? {} : { type: 11 }) } });
export async function search(token, { guild, channel, words, author, offset = 0 }) {
	const q = new URLSearchParams({ offset: String(offset) });
	if (words) q.set('content', words);
	if (author) q.set('author_id', author);
	if (guild && channel) q.set('channel_id', channel);
	const r = await indexed(token, `${guild ? `/guilds/${guild}` : `/channels/${channel}`}/messages/search?${q}`);
	return { total: r.total_results ?? 0, list: (r.messages ?? []).map((part) => part.find((m) => m.hit) ?? part[0]).filter(Boolean), channels: [...(r.threads ?? []), ...(r.channels ?? [])] };
}
export async function pins(token, channel, before) {
	const r = await request(token, `/channels/${channel}/messages/pins?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`);
	return { list: r.items ?? [], more: !!r.has_more };
}

export function sendMessage(token, channel, { content = '', reply, file } = {}) {
	const body = { content, nonce: nonce(), tts: false, ...(reply ? { message_reference: { channel_id: channel, message_id: reply } } : {}) };
	if (!file) return request(token, `/channels/${channel}/messages`, { body });
	const form = new FormData();
	form.set('payload_json', JSON.stringify({ ...body, attachments: [{ id: '0', filename: file.name }] }));
	form.set('files[0]', file.blob, file.name);
	return request(token, `/channels/${channel}/messages`, { form, timeout: 600_000 });
}
export const editMessage = (token, channel, id, content) => request(token, `/channels/${channel}/messages/${id}`, { method: 'PATCH', body: { content } });
export const deleteMessage = (token, channel, id) => request(token, `/channels/${channel}/messages/${id}`, { method: 'DELETE' });
export const react = (token, channel, id, emoji) =>
	request(token, `/channels/${channel}/messages/${id}/reactions/${encodeURIComponent(emoji)}/@me`, { method: 'PUT' });
export const markRead = (token, channel, id) => request(token, `/channels/${channel}/messages/${id}/ack`, { body: { token: null } });
export const searchGifs = (token, words) => request(token, `/gifs/search?q=${encodeURIComponent(words)}&media_format=gif&locale=en-US`);

export function gatewayUrl() {
	const test = process.env.DISCORD_GATEWAY_URL;
	if (test && ['127.0.0.1', 'localhost'].includes(new URL(test).hostname)) return test;
	return 'wss://gateway.discord.gg/';
}
export const gatewayProperties = () => JSON.parse(Buffer.from(PROPS, 'base64').toString());
