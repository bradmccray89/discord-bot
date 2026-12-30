require('dotenv').config();
const {
	Client,
	Collection,
	Events,
	GatewayIntentBits,
	MessageFlags,
	Partials,
} = require('discord.js');
const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.GuildPresences,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.DirectMessages,
	],
	// Without this, discord.js ignores direct messages
	partials: [Partials.Channel],
});
const token = process.env.token || require('./environment.json').token;
const fs = require('fs');
const voiceIntro = require('./events/voice-intro.js');
const yodaChat = require('./events/yoda-chat.js');
const { isEnabledFor } = require('./lib/features.js');
const intros = require('./lib/intros.js');
const groupStats = require('./lib/group-stats.js');
const voices = require('./lib/voices.js');

let yoda = {
	talking: false,
	volume: 1,
};
voices.setup(yoda);
voices.addBot('Yoda', client);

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
	client.guilds.cache.forEach(voices.sync);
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
		const voiceChannel = interaction.member?.voice?.channel;
		if (command.usesVoice && voiceChannel && !voices.usesPlay(voiceChannel)) {
			voices.reserveYoda(interaction.guild);
		}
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

client.on(Events.MessageCreate, yodaChat);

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
	// Outside of "stay" channels, intros come first and Yoda plays them if free
	try {
		const joined =
			newState.channelId && newState.channelId !== oldState.channelId;
		if (
			joined &&
			!newState.member?.user.bot &&
			intros.getIntro(newState.id) &&
			!voices.usesPlay(newState.channel)
		) {
			voices.reserveYoda(newState.guild);
		} else {
			voices.sync(newState.guild);
		}
	} catch (error) {
		console.error('Voices:', error);
	}
	voiceIntro.execute(oldState, newState, yoda).catch(console.error);
});

intros.start();
groupStats.start(client);

// Grogu only speaks, covering a second channel when Yoda is in another one.
// Yoda keeps working without him.
if (process.env.grogu_token) {
	const grogu = new Client({
		intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
	});
	voices.addBot('Grogu', grogu);
	grogu.on(Events.Error, (error) => console.error('Grogu:', error.message));
	grogu.once(Events.ClientReady, () => {
		console.log('Grogu is ready!');
		client.guilds.cache.forEach(voices.sync);
	});
	grogu
		.login(process.env.grogu_token)
		.catch((error) => console.error('Grogu could not log in:', error.message));
}

// This is the token used by heroku on production. Can change to local token for testing if needed.
client.login(token);
