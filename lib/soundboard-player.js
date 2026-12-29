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
const Mixer = require('./mixer.js');
const UserError = require('./user-error.js');

const IDLE_MS = 3 * 60 * 1000;
const JOIN_MS = 10000;

// The soundboard stays in the voice channel between sounds. A bot can only have
// one voice connection per server, so intros call release() to take it over.
const sessions = new Map();

function release(guildId) {
	const session = sessions.get(guildId);
	if (!session) return;
	sessions.delete(guildId);
	clearTimeout(session.timer);
	session.abort.abort();
	session.player.stop(true);
	if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) {
		session.connection.destroy();
	}
}

function resetIdleTimer(guildId, session) {
	clearTimeout(session.timer);
	session.timer = setTimeout(() => release(guildId), IDLE_MS);
	session.timer.unref();
}

function join(channel) {
	const guildId = channel.guild.id;
	const existing = getVoiceConnection(guildId);
	if (existing) {
		if (existing.state.status !== VoiceConnectionStatus.Disconnected) {
			throw new UserError('Yoda is busy with an intro. Try again in a moment.');
		}
		existing.destroy();
	}

	const connection = joinVoiceChannel({
		channelId: channel.id,
		guildId,
		adapterCreator: channel.guild.voiceAdapterCreator,
	});
	const player = createAudioPlayer();
	const session = { connection, player, abort: new AbortController() };
	sessions.set(guildId, session);

	const releaseThis = () => {
		if (sessions.get(guildId) === session) release(guildId);
	};
	connection.on('error', (error) => {
		console.error('Soundboard connection:', error.message);
		releaseThis();
	});
	connection.on(VoiceConnectionStatus.Disconnected, releaseThis);
	player.on('error', (error) =>
		console.error('Soundboard player:', error.message)
	);
	player.on(AudioPlayerStatus.Idle, () => resetIdleTimer(guildId, session));
	connection.subscribe(player);
	return session;
}

async function play(channel, clipId, yoda) {
	const guildId = channel.guild.id;
	if (yoda.talking) {
		throw new UserError('Yoda is already talking. Try again in a moment.');
	}
	if (!channel.joinable) throw new UserError("I can't join your voice channel.");

	let session = sessions.get(guildId);
	if (session && session.connection.joinConfig.channelId !== channel.id) {
		release(guildId);
		session = undefined;
	}
	session ??= join(channel);

	let pcm;
	try {
		pcm = await decodedClip(clipId);
		await entersState(
			session.connection,
			VoiceConnectionStatus.Ready,
			AbortSignal.any([session.abort.signal, AbortSignal.timeout(JOIN_MS)])
		);
	} catch (error) {
		if (!pcm) throw error;
		const interrupted = session.abort.signal.aborted;
		if (sessions.get(guildId) === session) release(guildId);
		throw new UserError(
			interrupted
				? 'An intro started playing. Try again in a moment.'
				: "I couldn't connect to your voice channel."
		);
	}
	clearTimeout(session.timer);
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

module.exports = {
	play,
	release,
	stop: (guildId) => sessions.get(guildId)?.mixer?.clear(),
	releaseIfAlone(guild) {
		const session = sessions.get(guild.id);
		if (!session) return;
		const channel = guild.channels.cache.get(
			session.connection.joinConfig.channelId
		);
		if (!channel?.members.some((member) => !member.user.bot)) release(guild.id);
	},
};
