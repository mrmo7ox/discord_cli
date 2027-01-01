import { native } from './native.js';
import { Sound } from './sound.js';
import { Stream } from './stream.js';
import { Capture, Screen, SHARE } from './video.js';
import { Voice } from './voice.js';

const PATIENCE = 20_000;
const TRIES = 3;
const LIGHT = 400;
const NOTE_EVERY = 5000;

export class Call {
	constructor({ item, me, gateway, on, mute = false, deaf = false, lib = native(), note = () => {}, settings = {}, makeSound = (...a) => new Sound(...a), makeScreen = (o) => new Screen(o), makeCapture = (o) => new Capture(o) }) {
		Object.assign(this, { item, me, gateway, on, mute, deaf, lib, note, settings, makeSound, makeScreen, makeCapture, channel: item.id, guild: item.guild ?? null, state: 'joining', tries: 0 });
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
		this.watch?.stream?.event(type, d);
		this.share?.stream.event(type, d);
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
				this.unwatch();
				this.unshare();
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
			video: this.plain ? null : 'video',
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
				this.sound = this.makeSound(this.lib, (opus) => this.say(opus), this.settings);
				Object.assign(this.sound, { mute: this.mute, deaf: this.deaf });
				this.problems = this.sound.start();
			}
			if (this.watch?.kind === 'camera') this.voice.look(this.watch.user);
			this.on('on');
		} else if (type === 'audio') {
			if (!data.quiet) this.light(data.user);
			this.sound?.hear(data);
		} else if (type === 'picture') {
			if (this.watch?.kind === 'camera' && this.watch.user === data.user) this.watch.screen.write(data.data, data.key);
		} else if (type === 'left') {
			if (this.watch?.kind === 'camera' && this.watch.user === data) this.unwatch('They left the call.');
			this.sound?.mixer?.drop(data);
			this.speaking.delete(data);
		} else if (type === 'closed') {
			if (data === 4014 || data === 4022) return this.end('The call ended.');
			if (data === -1) return this.end("Discord's voice server doesn't answer. A firewall or VPN may be blocking it.");
			if (data !== -1 && !this.voice.worked) this.plain = true;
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

	follows(what, voice) {
		const write = () => this.note(what, voice()?.report() ?? 'not connected');
		const timer = setInterval(write, NOTE_EVERY);
		return () => (clearInterval(timer), write());
	}
	watchUser(user, kind) {
		this.unwatch();
		const w = (this.watch = { user, kind, stream: null });
		const mine = (work) => (...a) => w === this.watch && work(...a);
		w.screen = this.makeScreen({
			picture: mine(() => this.on('picture')),
			need: mine(() => (kind === 'camera' ? this.voice : w.stream?.voice)?.beg()),
			failed: mine((why) => this.unwatch(why))
		});
		w.rest = this.follows(`watch ${kind}`, () => (kind === 'camera' ? this.voice : w.stream?.voice));
		if (kind === 'camera') {
			if (this.plain) return this.unwatch("Cameras don't work in this call.");
			return this.voice?.look(user);
		}
		w.stream = new Stream({
			guild: this.guild, channel: this.channel, owner: user, me: this.me, gateway: this.gateway, lib: this.lib,
			on: mine((type, data) => {
				if (type === 'ready') w.stream.voice.look(user);
				else if (type === 'picture') w.screen.write(data.data, data.key);
				else if (type === 'audio') this.sound?.hear({ ...data, user: `stream:${data.user}` });
				else if (type === 'ended') this.unwatch(data);
			})
		});
		w.stream.start();
	}
	unwatch(why = '') {
		const w = this.watch;
		if (!w) return;
		this.watch = null;
		w.rest();
		this.note('watch ended', why);
		w.screen.stop();
		w.stream?.end();
		if (w.kind === 'camera') this.voice?.look(null);
		this.sound?.mixer?.drop(`stream:${w.user}`);
		this.on('unwatched', why);
	}
	shareScreen(source) {
		this.unshare();
		const s = (this.share = { live: false });
		const mine = (work) => (...a) => s === this.share && work(...a);
		s.capture = this.makeCapture({ inputs: source.inputs, frame: mine((data) => s.stream.voice?.film(data)), failed: mine((why) => this.unshare(why)) });
		s.stream = new Stream({
			guild: this.guild, channel: this.channel, owner: this.me, me: this.me, gateway: this.gateway, lib: this.lib,
			on: mine((type, data) => {
				if (type === 'ended') return this.unshare(data);
				if (type !== 'ready') return;
				s.stream.voice.show(SHARE);
				if (!s.live) s.capture.start();
				s.live = true;
				this.on('sharing');
			})
		});
		s.rest = this.follows('share', () => s.stream.voice);
		s.stream.start();
	}
	unshare(why = '') {
		const s = this.share;
		if (!s) return;
		this.share = null;
		s.rest();
		this.note('share ended', why);
		s.capture.stop();
		s.stream.end();
		this.on('unshared', why);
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
		this.unwatch();
		this.unshare();
		this.state = 'ended';
		clearTimeout(this.patience);
		clearTimeout(this.dark);
		this.sound?.stop();
		this.unlink();
		if (leave) this.gateway.voice(this.guild, null, this.mute, this.deaf);
		this.on('ended', why);
	}
}
