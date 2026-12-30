const { SlashCommandBuilder } = require('discord.js');
const {
	createAudioPlayer,
	createAudioResource,
	AudioPlayerStatus,
	joinVoiceChannel,
	VoiceConnectionStatus,
} = require('@discordjs/voice');
const leaveIfStuck = require('../lib/leave-if-stuck.js');
const voices = require('../lib/voices.js');

module.exports = {
	usesVoice: true,
	data: new SlashCommandBuilder()
		.setName('cocaine')
		.setDescription(
			'Plays the audio clip of Theo Von talking about his favorite type of weed.'
		),

	async execute(interaction, yoda) {
		if (!interaction.member.voice.channel) {
			interaction.reply('You must be in a voice channel to use this command.');
			return;
		}
		console.log('cocaine command triggered', interaction.member.voice.channel);
		var userChannel = interaction.member.voice.channel;
		if (voices.usesPlay(userChannel)) {
			await voices.play(userChannel, 'cocaine');
			await interaction.reply('Playing Theo Von.');
			return;
		}
		var fileName = './audio_clips/cocaine.mp3';
		var resource = createAudioResource(fileName);
		playYodaIntro(resource);

		function playYodaIntro(resource, index = 1, limit = 1) {
			if (!yoda.talking) {
				const connection = joinVoiceChannel({
					channelId: userChannel.id,
					guildId: userChannel.guild.id,
					adapterCreator: userChannel.guild.voiceAdapterCreator,
					group: 'Yoda',
				});
				leaveIfStuck(connection, '/cocaine');
				connection.once(VoiceConnectionStatus.Ready, async () => {
					const player = createAudioPlayer();
					yoda.talking = true;
					// A reply can only be sent once, so don't do it on every state change
					interaction.reply('Playing Theo Von.').catch(console.error);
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
						interaction
							.followUp('Cannot play audio clip. ' + error.message)
							.catch(console.error);
						console.log('error', error.message);
					});
				});
			} else {
				interaction.reply('Yoda is already talking.');
			}
		}
	},
};
