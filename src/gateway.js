import { gatewayProperties, gatewayUrl } from './api.js';

const MAX_WAIT = 60_000;
const CALLS_ON_CONNECT = 1 << 12;

export class Gateway {
	constructor(token, on, { firstWait = 2000 } = {}) {
		Object.assign(this, { token, on, firstWait, wait: firstWait, seq: null, session: '', resumeUrl: '', stopped: false, guild: '', canSubscribe: true });
	}

	connect() {
		if (this.stopped) return;
		this.on('STATUS', 'connecting');
		const url = new URL((this.session && this.resumeUrl) || gatewayUrl());
		url.search = '?v=10&encoding=json';
		const ws = (this.ws = new WebSocket(url));
		ws.addEventListener('message', (e) => ws === this.ws && this.receive(JSON.parse(e.data)));
		ws.addEventListener('error', () => {});
		ws.addEventListener('close', (e) => ws === this.ws && this.closed(e.code));
	}

	send(op, d) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }));
	}

	voice(guild, channel, mute, deaf) {
		const d = { guild_id: guild, channel_id: channel, self_mute: mute, self_deaf: deaf, self_video: false };
		this.owed = this.ws?.readyState === WebSocket.OPEN ? null : d;
		this.send(4, d);
	}

	receive({ op, d, s, t }) {
		if (s != null) this.seq = s;
		if (op === 10) {
			this.beat(d.heartbeat_interval);
			if (this.session) this.send(6, { token: this.token, session_id: this.session, seq: this.seq });
			else
				this.send(2, {
					token: this.token,
					capabilities: CALLS_ON_CONNECT,
					properties: gatewayProperties(),
					presence: { status: 'unknown', since: 0, activities: [], afk: false },
					compress: false
				});
		} else if (op === 1) this.send(1, this.seq);
		else if (op === 11) this.answered = true;
		else if (op === 7) this.restart();
		else if (op === 9) {
			if (!d) this.forget();
			this.restart();
		} else if (op === 0) {
			if (t === 'READY') {
				this.session = d.session_id;
				this.resumeUrl = d.resume_gateway_url;
			}
			if (t === 'RESUMED' && this.owed) this.send(4, this.owed);
			if (t === 'READY' || t === 'RESUMED') {
				this.owed = null;
				this.wait = this.firstWait;
				this.on('STATUS', 'live');
				if (this.guild) this.subscribe(this.guild);
			}
			this.on(t, d);
		}
	}

	beat(every) {
		this.answered = true;
		const tick = () => {
			if (!this.answered) return this.restart();
			this.answered = false;
			this.send(1, this.seq);
			this.timer = setTimeout(tick, every);
		};
		clearTimeout(this.timer);
		this.timer = setTimeout(tick, every * Math.random());
	}

	subscribe(guild, channel) {
		if (channel || guild !== this.guild) this.room = channel;
		this.guild = guild;
		if (this.canSubscribe) this.send(14, { guild_id: guild, typing: true, activities: true, threads: true, channels: this.room ? { [this.room]: [[0, 99]] } : {} });
	}

	forget() {
		this.session = '';
		this.seq = null;
	}

	restart() {
		const old = this.ws;
		this.ws = null;
		old?.close(4000);
		this.closed(0);
	}

	closed(code) {
		clearTimeout(this.timer);
		if (this.stopped) return;
		if (code === 4004) {
			this.stopped = true;
			return this.on('STATUS', 'refused');
		}
		if (code === 4001 || code === 4002) this.canSubscribe = false;
		if (code >= 4000) this.forget();
		this.on('STATUS', 'connecting');
		clearTimeout(this.again);
		this.again = setTimeout(() => this.connect(), this.wait);
		this.wait = Math.min(this.wait * 2, MAX_WAIT);
	}

	stop() {
		this.stopped = true;
		clearTimeout(this.timer);
		clearTimeout(this.again);
		this.ws?.close(1000);
	}
}
