// Decides which bot (Yoda, or a helper such as Grogu) speaks in which channel.
//
// A bot can only be in one voice channel per server. In channels where the
// "stay" feature is on, a bot joins with the first person and leaves with the
// last. Elsewhere it leaves shortly after its last sound.
const {
	AudioPlayerStatus,
	createAudioPlayer,
	createAudioResource,
	entersState,
	getVoiceConnection,
	joinVoiceChannel,
	StreamType,
	VoiceConnectionStatus,
} = require('@discordjs/voice');
const decodedClip = require('./decoded-clips.js');
const { isEnabledFor } = require('./features.js');
const Mixer = require('./mixer.js');
const UserError = require('./user-error.js');

const IDLE_MS = 20 * 1000;
const JOIN_MS = 10 * 1000;
const RECONNECT_MS = 15 * 1000;
const RETRY_MS = 60 * 1000;
const RESERVE_MS = 5 * 1000;

let yoda;
const bots = []; // { name, client }, in order of preference
const sessions = new Set();
const reservedUntil = new Map(); // guild id -> when Yoda is free again
const avoid = new Map(); // channel id -> when to try staying there again

const isHuman = (member) => !member.user.bot;
const hasPeople = (channel) => Boolean(channel?.members.some(isHuman));
const channelIdOf = (session) => session.connection.joinConfig.channelId;
const inChannel = (id) => [...sessions].find((s) => channelIdOf(s) === id);
const sessionOf = (bot, guildId) =>
	[...sessions].find((s) => s.bot === bot && s.guildId === guildId);

const staysIn = (channel) =>
	Boolean(channel) &&
	channel.id !== channel.guild.afkChannelId &&
	isEnabledFor('stay', channel.name);

function release(session, reason) {
	if (!sessions.delete(session)) return;
	clearTimeout(session.idleTimer);
	clearTimeout(session.watchdog);
	session.abort.abort();
	session.player.stop(true);
	if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) {
		session.connection.destroy();
	}
	console.log(`${session.bot.name} left ${session.channelName}: ${reason}`);
}

// Yoda also plays the original intros, which use their own connection
function yodaIsBusy(guildId) {
	const status = getVoiceConnection(guildId, 'Yoda')?.state.status;
	return (
		yoda.talking ||
		Date.now() < (reservedUntil.get(guildId) ?? 0) ||
		(status !== undefined && status !== VoiceConnectionStatus.Disconnected)
	);
}

// The channel as this bot sees it, if the bot is able to join it
function channelFor(bot, channel) {
	const own = bot.client.channels.cache.get(channel.id);
	if (!bot.client.isReady() || !own?.joinable) return undefined;
	const session = sessionOf(bot, channel.guild.id);
	if (!session && bot.name === 'Yoda' && yodaIsBusy(channel.guild.id)) {
		return undefined;
	}
	return own;
}

function join(bot, channel) {
	const guildId = channel.guild.id;
	getVoiceConnection(guildId, bot.name)?.destroy();
	const connection = joinVoiceChannel({
		channelId: channel.id,
		guildId,
		adapterCreator: channel.guild.voiceAdapterCreator,
		group: bot.name, // Keeps each bot's connection separate
	});
	const player = createAudioPlayer();
	const session = {
		bot,
		guildId,
		channelName: channel.name,
		connection,
		player,
		abort: new AbortController(),
		lastUsed: Date.now(),
	};
	sessions.add(session);

	const giveUp = (reason) => {
		if (!sessions.has(session)) return;
		avoid.set(channelIdOf(session), Date.now() + RETRY_MS);
		release(session, reason);
		setTimeout(() => sync(channel.guild), RETRY_MS + 100).unref();
	};
	const watch = () => {
		session.watchdog ??= setTimeout(
			() => giveUp('lost connection'),
			RECONNECT_MS
		);
	};
	watch();
	connection.on('stateChange', (oldState, { status }) => {
		if (status === VoiceConnectionStatus.Ready) {
			clearTimeout(session.watchdog);
			session.watchdog = undefined;
		} else if (status !== VoiceConnectionStatus.Destroyed) {
			watch();
		}
	});
	connection.on(VoiceConnectionStatus.Disconnected, async (oldState, newState) => {
		try {
			// Being moved to another channel reconnects by itself
			await entersState(
				connection,
				VoiceConnectionStatus.Connecting,
				AbortSignal.any([session.abort.signal, AbortSignal.timeout(3000)])
			);
		} catch {
			if (!sessions.has(session)) return;
			if (newState.closeCode !== 4014) return giveUp('connection dropped');
			// Someone disconnected the bot, so stay out until everyone has left
			avoid.set(channelIdOf(session), Infinity);
			release(session, 'disconnected');
		}
	});
	connection.on('error', (error) => giveUp(error.message));
	player.on('error', (error) =>
		console.error(`${bot.name} could not play:`, error.message)
	);
	player.on(AudioPlayerStatus.Idle, () => startIdleTimer(session));
	connection.subscribe(player);
	startIdleTimer(session);
	console.log(`${bot.name} is joining ${channel.name}.`);
	return session;
}

function startIdleTimer(session) {
	clearTimeout(session.idleTimer);
	session.idleTimer = setTimeout(() => {
		const channel = session.bot.client.channels.cache.get(channelIdOf(session));
		if (!staysIn(channel)) release(session, 'finished playing');
	}, IDLE_MS);
	session.idleTimer.unref();
}

function sessionFor(channel) {
	const here = inChannel(channel.id);
	if (here) return here;

	const usable = bots.filter((bot) => channelFor(bot, channel));
	if (!usable.length) {
		throw new UserError('Yoda is busy right now. Try again in a moment.');
	}
	let bot = usable.find((b) => !sessionOf(b, channel.guild.id));
	if (!bot) {
		// Everyone is in use, so move whoever has been quiet the longest
		const [quietest] = usable
			.map((b) => sessionOf(b, channel.guild.id))
			.sort((a, b) => a.lastUsed - b.lastUsed);
		bot = quietest.bot;
		release(quietest, `needed in ${channel.name}`);
	}
	return join(bot, channelFor(bot, channel));
}

async function play(channel, clipId) {
	const session = sessionFor(channel);
	session.lastUsed = Date.now();
	const pcm = await decodedClip(clipId);
	try {
		await entersState(
			session.connection,
			VoiceConnectionStatus.Ready,
			AbortSignal.any([session.abort.signal, AbortSignal.timeout(JOIN_MS)])
		);
	} catch {
		const interrupted = session.abort.signal.aborted;
		release(session, 'could not connect');
		throw new UserError(
			interrupted
				? `${session.bot.name} was called away. Try again in a moment.`
				: "I couldn't connect to your voice channel."
		);
	}
	clearTimeout(session.idleTimer);
	console.log(`${session.bot.name} is playing ${clipId} in ${channel.name}.`);

	// Join in with whatever is already playing
	if (session.mixer && !session.mixer.finished) {
		session.mixer.add(pcm);
		return;
	}
	session.mixer = new Mixer();
	session.mixer.add(pcm);
	session.player.play(
		createAudioResource(session.mixer, { inputType: StreamType.Opus })
	);
}

// Leaves empty channels, then sends free bots to channels that want one
function sync(guild) {
	for (const session of [...sessions]) {
		if (session.guildId !== guild.id) continue;
		if (!hasPeople(guild.channels.cache.get(channelIdOf(session)))) {
			release(session, 'everyone left');
		}
	}
	for (const channel of guild.channels.cache.values()) {
		if (!channel.isVoiceBased() || !staysIn(channel)) continue;
		if (!hasPeople(channel)) {
			avoid.delete(channel.id);
			continue;
		}
		if (inChannel(channel.id)) continue;
		if (Date.now() < (avoid.get(channel.id) ?? 0)) continue;
		const bot = bots.find(
			(b) => channelFor(b, channel) && !sessionOf(b, guild.id)
		);
		if (bot) join(bot, channelFor(bot, channel));
	}
}

module.exports = {
	play,
	staysIn,
	sync,

	setup(yodaState) {
		yoda = yodaState;
	},

	addBot(name, client) {
		bots.push({ name, client });
	},

	stop(channel) {
		if (channel) inChannel(channel.id)?.mixer?.clear();
	},

	// Frees Yoda for an original intro, which joins shortly after this
	reserveYoda(guild) {
		reservedUntil.set(guild.id, Date.now() + RESERVE_MS);
		const session = sessionOf(bots[0], guild.id);
		if (session) release(session, 'needed for an intro');
		sync(guild);
		setTimeout(() => sync(guild), RESERVE_MS + 100).unref();
	},
};
