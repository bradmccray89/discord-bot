require('dotenv').config();
const {
	Client,
	Collection,
	Events,
	GatewayIntentBits,
	MessageFlags,
} = require('discord.js');
const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.GuildPresences,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.DirectMessages,
	],
});
const token = process.env.token || require('./environment.json').token;
const fs = require('fs');
const voiceIntro = require('./events/voice-intro.js');
const { isEnabledFor } = require('./lib/features.js');
const intros = require('./lib/intros.js');
const soundboard = require('./lib/soundboard-player.js');

let yoda = {
	talking: false,
	volume: 1,
};

client.commands = new Collection();
const commandFiles = fs
	.readdirSync('./commands')
	.filter((file) => file.endsWith('.js'));

for (const file of commandFiles) {
	const command = require(`./commands/${file}`);
	client.commands.set(command.data.name, command);
}

client.once(Events.ClientReady, () => {
	console.log('Ready!');
});

client.on(Events.InteractionCreate, async (interaction) => {
	if (interaction.isAutocomplete()) {
		const command = client.commands.get(interaction.commandName);
		await command?.autocomplete?.(interaction).catch(console.error);
		return;
	}

	console.log(
		`${interaction.user.tag} in #${interaction.channel?.name} triggered an interaction.`
	);
	const isCommand = interaction.isChatInputCommand();
	if (!isCommand && !interaction.isButton() && !interaction.isModalSubmit()) {
		return;
	}

	// Buttons and forms are named "<command>:<action>"
	const command = client.commands.get(
		isCommand ? interaction.commandName : interaction.customId.split(':')[0]
	);

	if (!command) return;

	try {
		if (command.feature && !isEnabledFor(command.feature, interaction.user.id)) {
			await interaction.reply({
				content: "This isn't available yet.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		if (command.usesVoice) soundboard.release(interaction.guildId);
		await (isCommand
			? command.execute(interaction, yoda)
			: command.component(interaction, yoda));
	} catch (error) {
		console.error(error);
		const message = {
			content: `There was an error while executing this command! ${error}`,
			flags: MessageFlags.Ephemeral,
		};
		const answered = interaction.deferred || interaction.replied;
		await (answered
			? interaction.followUp(message)
			: interaction.reply(message)
		).catch(console.error);
	}
});

client.on(Events.PresenceUpdate, (oldMember, newMember) => {
	// Do something when people start and stop games
});

// client.on('message', async (message) => {
//   const mainVoiceChannel = client.channels.cache.get('701598004171505709'); //'Sexy People Only' in 'Beasts of Gaming'

//   if (!message.content.startsWith(prefix) || message.author.bot) return;

//   const args = message.content.slice(prefix.length).trim().split(' ');
//   const command = args.shift().toLowerCase();

//   if (!client.commands.has(command)) return;

//   try {
//     client.commands.get(command).execute(message, args, yoda, mainVoiceChannel);
//   } catch (error) {
//     console.error(error);
//   }
// });

client.on('disconnect', () => {
	yoda.talking = false;
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
	// If Yoda leaves a voice channel set talking to false
	if (newState.channelId === null && oldState.channelId !== newState.channelId) {
		if (oldState.id === '770817649189191682') {
			// Yoda bot ID
			yoda.talking = false;
		}
	}
	// Intros come first, so the soundboard gives up the voice connection
	try {
		const joined =
			newState.channelId && newState.channelId !== oldState.channelId;
		if (joined && !newState.member?.user.bot && intros.getIntro(newState.id)) {
			soundboard.release(newState.guild.id);
		} else {
			soundboard.releaseIfAlone(newState.guild);
		}
	} catch (error) {
		console.error('Soundboard:', error);
	}
	voiceIntro.execute(oldState, newState, yoda).catch(console.error);
});

intros.start();

// This is the token used by heroku on production. Can change to local token for testing if needed.
client.login(token);
