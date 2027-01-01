import { canView, rights } from './api.js';

const ROOMS = [2, 13];

export class Calls {
	constructor() {
		this.reset();
	}
	reset() {
		this.inside = new Map();
		this.where = new Map();
		this.private = new Map();
		this.rooms = new Map();
		this.users = new Map();
	}

	meet(...users) {
		for (const u of users) if (u?.id && (u.username || u.global_name)) this.users.set(u.id, u);
	}

	move(s, guild = s.guild_id) {
		const key = `${guild ?? '@'}:${s.user_id}`;
		const old = this.where.get(key);
		if (old && old !== s.channel_id) {
			const left = this.inside.get(old);
			left?.delete(s.user_id);
			if (!left?.size) this.inside.delete(old);
			this.where.delete(key);
		}
		if (!s.channel_id) return;
		this.meet(s.member?.user);
		this.where.set(key, s.channel_id);
		if (!this.inside.has(s.channel_id)) this.inside.set(s.channel_id, new Map());
		this.inside.get(s.channel_id).set(s.user_id, s);
	}
	empty(channel, guild) {
		for (const id of this.inside.get(channel)?.keys() ?? []) this.where.delete(`${guild ?? '@'}:${id}`);
		this.inside.delete(channel);
	}
	dropServer(guild) {
		for (const [key, channel] of [...this.where]) if (key.startsWith(`${guild}:`)) this.empty(channel, guild);
		for (const [id, room] of this.rooms) if (room.guild === guild) this.rooms.delete(id);
	}

	server(g, me) {
		if (g.unavailable) return;
		const member = (g.members ?? []).find((m) => (m.user?.id ?? m.user_id) === me);
		for (const m of g.members ?? []) this.meet(m.user);
		if (g.channels) {
			this.dropServer(g.id);
			for (const c of g.channels) {
				const mine = { ...member, user: { id: me } };
				if (!ROOMS.includes(c.type) || !(g.owner_id === me || (member && g.roles && canView(g, mine, c)))) continue;
				this.rooms.set(c.id, { name: c.name, guild: g.id, rights: g.owner_id === me ? undefined : rights(g, mine, c) });
			}
		}
		for (const s of g.voice_states ?? []) this.move(s, g.id);
	}

	event(type, d, me) {
		if (type === 'READY') {
			this.reset();
			this.meet(...(d.users ?? []));
			for (const c of d.private_channels ?? []) this.meet(...(c.recipients ?? []));
			for (const g of d.guilds ?? []) this.server(g, me);
		} else if (type === 'READY_SUPPLEMENTAL') {
			for (const g of d.guilds ?? []) for (const s of g.voice_states ?? []) this.move(s, g.id);
		} else if (type === 'GUILD_CREATE') this.server(d, me);
		else if (type === 'GUILD_DELETE') this.dropServer(d.id);
		else if (type === 'CHANNEL_DELETE') {
			this.empty(d.id, d.guild_id);
			this.rooms.delete(d.id);
			this.private.delete(d.id);
		} else if (type === 'VOICE_STATE_UPDATE') this.move(d);
		else if (type === 'CALL_CREATE') {
			this.empty(d.channel_id);
			for (const s of d.voice_states ?? []) this.move({ ...s, channel_id: d.channel_id }, null);
			this.private.set(d.channel_id, { id: d.channel_id, ringing: d.ringing ?? [], quiet: false });
		} else if (type === 'CALL_UPDATE') {
			const call = this.private.get(d.channel_id) ?? { id: d.channel_id, quiet: false };
			call.ringing = d.ringing ?? [];
			if (!call.ringing.includes(me)) call.quiet = false;
			this.private.set(d.channel_id, call);
		} else if (type === 'CALL_DELETE') {
			this.private.delete(d.channel_id);
			this.empty(d.channel_id);
		} else return false;
		return true;
	}

	people(channel) {
		return [...(this.inside.get(channel)?.values() ?? [])];
	}
	active(channel) {
		return this.inside.has(channel) || this.private.has(channel);
	}
	ringing(me) {
		return [...this.private.values()].find((c) => !c.quiet && c.ringing.includes(me));
	}
}

export const signs = (s) =>
	[(s.deaf || s.self_deaf) && 'deaf', !(s.deaf || s.self_deaf) && (s.mute || s.self_mute || s.suppress) && 'muted', s.self_video && 'camera', s.self_stream && 'live'].filter(Boolean).join(', ');
