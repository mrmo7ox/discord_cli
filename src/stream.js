import { Voice } from './voice.js';

const PATIENCE = 20_000;
const WHY = {
	stream_full: 'Too many people are watching this screen.',
	unauthorized: "You aren't allowed to watch this screen.",
	stream_ended: 'The screen share ended.',
	user_requested: 'The screen share ended.'
};

export const streamKey = (guild, channel, user) => (guild ? `guild:${guild}:${channel}:${user}` : `call:${channel}:${user}`);

export class Stream {
	constructor({ guild, channel, owner, me, gateway, lib, on }) {
		Object.assign(this, { guild, channel, owner, me, gateway, lib, on, key: streamKey(guild, channel, owner), viewers: 0 });
	}
	get mine() {
		return this.owner === this.me;
	}
	start() {
		if (this.mine) {
			this.gateway.send(18, { type: this.guild ? 'guild' : 'call', guild_id: this.guild, channel_id: this.channel, preferred_region: null });
			this.gateway.send(22, { stream_key: this.key, paused: false });
		} else this.gateway.send(20, { stream_key: this.key });
		this.patience = setTimeout(() => this.end(this.mine ? "Discord didn't start the screen share. You may not be allowed to share here." : "The screen didn't open."), PATIENCE);
	}
	event(type, d) {
		if (type === 'READY') return this.end('The connection was lost.');
		if (d?.stream_key !== this.key) return;
		if (d.viewer_ids) this.viewers = d.viewer_ids.filter((id) => id !== this.me).length;
		if (type === 'STREAM_CREATE') this.server = d.rtc_server_id;
		else if (type === 'STREAM_SERVER_UPDATE') this.address = d.endpoint ? { endpoint: d.endpoint, token: d.token } : null;
		else if (type === 'STREAM_DELETE') return this.end(WHY[d.reason] ?? 'The screen share ended.', false);
		else return;
		this.link();
	}
	link() {
		const key = this.server && this.address ? [this.server, this.address.endpoint, this.address.token].join(' ') : '';
		if (key === this.linked) return;
		this.linked = key;
		this.voice?.stop();
		this.voice = null;
		if (!key) return;
		const voice = (this.voice = new Voice({
			...this.address,
			server: this.server,
			channel: String(BigInt(this.server) - 1n),
			user: this.me,
			session: this.gateway.session,
			lib: this.lib,
			video: 'screen',
			on: (type, data) => {
				if (voice !== this.voice) return;
				if (type === 'closed') return this.end('The screen share was lost.');
				if (type === 'ready') clearTimeout(this.patience);
				this.on(type, data);
			}
		}));
		voice.connect();
	}
	end(why = '', tell = true) {
		if (this.ended) return;
		this.ended = true;
		clearTimeout(this.patience);
		this.voice?.stop();
		this.voice = null;
		if (tell) this.gateway.send(19, { stream_key: this.key });
		this.on('ended', why);
	}
}
