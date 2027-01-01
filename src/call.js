import { native } from './native.js';
import { Sound } from './sound.js';
import { Voice } from './voice.js';

const PATIENCE = 20_000;
const TRIES = 3;
const LIGHT = 400;

export class Call {
	constructor({ item, me, gateway, on, mute = false, deaf = false, lib = native(), makeSound = (...a) => new Sound(...a) }) {
		Object.assign(this, { item, me, gateway, on, mute, deaf, lib, makeSound, channel: item.id, guild: item.guild ?? null, state: 'joining', tries: 0 });
		this.speaking = new Map();
	}

	start() {
		this.ask();
	}
	ask() {
		this.gateway.voice(this.guild, this.channel, this.mute, this.deaf);
		clearTimeout(this.patience);
		this.patience = setTimeout(() => this.end("Couldn't join. The room may be full, or you aren't allowed in."), PATIENCE);
	}

	event(type, d) {
		if (this.state === 'ended') return;
		try {
			this.follow(type, d);
		} catch (e) {
			this.end(`The call failed: ${e.message}`);
		}
	}
	follow(type, d) {
		if (type === 'READY') {
			this.unlink();
			this.joined = false;
			this.ask();
		} else if (type === 'VOICE_STATE_UPDATE' && d.user_id === this.me) {
			if (d.session_id !== this.gateway.session) {
				if (this.joined && d.channel_id) this.end('You joined a call on another device.', false);
				return;
			}
			if (!d.channel_id) return this.joined ? this.end('You were disconnected from the call.', false) : undefined;
			if (!this.joined && d.channel_id !== this.channel) return;
			if (d.channel_id !== this.channel) {
				this.channel = d.channel_id;
				this.on('moved', d.channel_id);
			}
			const first = !this.joined;
			this.joined = true;
			if (first) this.on('joined');
			this.link();
		} else if (type === 'VOICE_SERVER_UPDATE' && (this.guild ? d.guild_id === this.guild : d.channel_id === this.channel)) {
			this.server = d.endpoint ? { endpoint: d.endpoint, token: d.token } : null;
			if (!this.server) this.unlink();
			this.link();
		}
	}

	unlink() {
		this.key = '';
		this.voice?.stop();
		this.voice = null;
	}
	link() {
		if (!this.server || !this.joined || this.state === 'ended') return;
		const key = [this.server.endpoint, this.server.token, this.channel].join(' ');
		if (key === this.key) return;
		this.unlink();
		this.key = key;
		if (this.state === 'on') this.state = 'joining';
		const voice = (this.voice = new Voice({
			...this.server,
			server: this.guild ?? this.channel,
			channel: this.channel,
			user: this.me,
			session: this.gateway.session,
			lib: this.lib,
			on: (type, data) => voice === this.voice && this.heard(type, data)
		}));
		voice.connect();
	}

	heard(type, data) {
		if (type === 'ready') {
			clearTimeout(this.patience);
			this.tries = 0;
			this.state = 'on';
			this.since ??= Date.now();
			if (!this.sound) {
				this.sound = this.makeSound(this.lib, (opus) => this.say(opus));
				Object.assign(this.sound, { mute: this.mute, deaf: this.deaf });
				this.problems = this.sound.start();
			}
			this.on('on');
		} else if (type === 'audio') {
			if (!data.quiet) this.light(data.user);
			this.sound?.hear(data);
		} else if (type === 'left') {
			this.sound?.mixer?.drop(data);
			this.speaking.delete(data);
		} else if (type === 'closed') {
			if (data === 4014 || data === 4022) return this.end('The call ended.');
			if (data === -1) return this.end("Discord's voice server doesn't answer. A firewall or VPN may be blocking it.");
			if (this.tries++ >= TRIES) return this.end('The call was lost.');
			this.unlink();
			this.server = null;
			this.joined = false;
			this.state = 'joining';
			this.gateway.voice(this.guild, null, this.mute, this.deaf);
			this.ask();
			this.on('on');
		}
	}

	light(user) {
		const fresh = !this.isSpeaking(user);
		this.speaking.set(user, Date.now() + LIGHT);
		if (fresh) this.on('speaking');
		clearTimeout(this.dark);
		this.dark = setTimeout(() => this.on('speaking'), LIGHT + 20);
	}
	isSpeaking(user) {
		return (this.speaking.get(user) ?? 0) > Date.now();
	}

	say(opus) {
		const { voice } = this;
		if (!voice) return;
		if (opus) {
			if (voice.play(opus)) this.light(this.me);
			this.open = true;
		} else {
			if (this.open) voice.hush();
			this.open = false;
			voice.play(null);
		}
	}

	set({ mute = this.mute, deaf = this.deaf }) {
		if (deaf && !this.deaf) this.sound?.mixer?.clear();
		Object.assign(this, { mute, deaf });
		if (this.sound) Object.assign(this.sound, { mute: mute || deaf, deaf });
		if (this.joined) this.gateway.voice(this.guild, this.channel, mute || deaf, deaf);
	}

	end(why = '', leave = true) {
		if (this.state === 'ended') return;
		this.state = 'ended';
		clearTimeout(this.patience);
		clearTimeout(this.dark);
		this.sound?.stop();
		this.unlink();
		if (leave) this.gateway.voice(this.guild, null, this.mute, this.deaf);
		this.on('ended', why);
	}
}
