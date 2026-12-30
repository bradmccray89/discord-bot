const { ActivityType } = require('discord.js');
const {
	createAudioPlayer,
	createAudioResource,
	AudioPlayerStatus,
	joinVoiceChannel,
	VoiceConnectionStatus,
} = require('@discordjs/voice');
const { clipPath } = require('../lib/clips.js');
const defaultIntros = require('../lib/default-intros.js');
const { getIntro } = require('../lib/intros.js');
const leaveIfStuck = require('../lib/leave-if-stuck.js');
const voices = require('../lib/voices.js');

module.exports = {
	name: 'voice-intro',
	description: 'Plays a voice intro for each person who enters voice chat',
	async execute(oldState, newState, yoda) {
		let newUserChannel = newState.channel;
		let oldUserChannel = oldState.channel;
		const isBot = (newState.member ?? oldState.member)?.user.bot;
		const userName = isBot
			? ''
			: defaultIntros[newState.id]?.name ?? 'A random user';
		let clip = isBot ? null : getIntro(newState.id);

		if (newUserChannel !== null && oldUserChannel?.id !== newUserChannel?.id) {
			const user = newUserChannel.guild.members.cache.get(newState.id);
			const role = await newUserChannel.guild.roles.fetch('1112428750685081732');
			for (const member of newUserChannel.members) {
				member.presence?.activities.forEach((activity) => {
					if (activity.type === ActivityType.Streaming) {
						clip = null;
					}
				});
			}

			if (clip && voices.usesPlay(newUserChannel)) {
				voices
					.play(newUserChannel, clip, { isIntro: true })
					.catch((error) => console.error('Intro:', error.message));
			} else if (clip) {
				const resource = createAudioResource(await clipPath(clip));
				playYodaIntro(resource);
			}

			if (user) {
				user.roles.add(role);
			}

			if (userName !== '') {
				const time = new Date();
				var userActivity = '';

				user.presence?.activities.forEach((activity, index) => {
					userActivity =
						index === 0
							? userActivity.concat(ActivityType[activity.type])
							: userActivity.concat(', ', ActivityType[activity.type]);
				});

				console.log(
					`JOINED: ${userName} (${userActivity}) -> ${newUserChannel.name} - ${time}`
				);
			}
		} else if (
			newUserChannel === null &&
			oldUserChannel?.id !== newUserChannel?.id
		) {
			const user = oldUserChannel.guild.members.cache.get(newState.id);
			const role = await oldUserChannel.guild.roles.fetch('1112428750685081732');

			if (user) {
				const hasRole = user.roles.cache.has('1112428750685081732');
				if (hasRole) {
					user.roles.remove(role);
				}
			}
			if (userName !== '') {
				const time = new Date();
				console.log(`LEFT: ${userName} -> ${oldUserChannel.name} - ${time}`);
			}
		}

		function playYodaIntro(resource, index = 1, limit = 1) {
			if (!yoda.talking) {
				const connection = joinVoiceChannel({
					channelId: newUserChannel.id,
					guildId: newUserChannel.guild.id,
					adapterCreator: newUserChannel.guild.voiceAdapterCreator,
					group: 'Yoda',
				});
				leaveIfStuck(connection, 'Intro');
				connection.once(VoiceConnectionStatus.Ready, async () => {
					const player = createAudioPlayer();
					yoda.talking = true;
					console.log(`Playing intro ${clip} in ${newUserChannel.name}.`);
					resource.playStream.once(`readable`, () => {
						player.play(resource);
					});
					connection.subscribe(player);

					player.on('stateChange', async (oldState, newState) => {
						if (newState.status === AudioPlayerStatus.Idle && limit <= index) {
							yoda.talking = false;
							player.stop();
							connection.disconnect();
						}
					});
					player.on('error', (error) => {
						console.log('error', error.message);
					});
				});
			}
		}
	},
};
