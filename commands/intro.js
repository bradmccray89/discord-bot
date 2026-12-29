const {
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} = require('discord.js');
const { isClip, searchClips } = require('../lib/clips.js');
const { getIntro, setIntro } = require('../lib/intros.js');

const userOption = (description) => (option) =>
	option.setName('user').setDescription(description);

module.exports = {
	data: new SlashCommandBuilder()
		.setName('intro')
		.setDescription('Your voice channel intro')
		.setContexts(InteractionContextType.Guild)
		.addSubcommand((sub) =>
			sub
				.setName('set')
				.setDescription('Choose the clip that plays when you join voice')
				.addStringOption((option) =>
					option
						.setName('clip')
						.setDescription('Start typing to search the clips')
						.setRequired(true)
						.setAutocomplete(true)
				)
				.addUserOption(userOption('Whose intro to change (admins only)'))
		)
		.addSubcommand((sub) =>
			sub
				.setName('show')
				.setDescription('See which intro is set')
				.addUserOption(userOption('Whose intro to look up'))
		)
		.addSubcommand((sub) =>
			sub
				.setName('clear')
				.setDescription('Turn your intro off')
				.addUserOption(userOption('Whose intro to turn off (admins only)'))
		),

	async autocomplete(interaction) {
		// Discord allows at most 25 suggestions
		const matches = searchClips(interaction.options.getFocused()).slice(0, 25);
		await interaction.respond(
			matches.map((name) => ({ name: name.replaceAll('_', ' '), value: name }))
		);
	},

	async execute(interaction) {
		const action = interaction.options.getSubcommand();
		const target = interaction.options.getUser('user') ?? interaction.user;
		const isSelf = target.id === interaction.user.id;
		const whose = isSelf ? 'Your' : `${target}'s`;
		const reply = (content) =>
			interaction.reply({ content, flags: MessageFlags.Ephemeral });

		if (target.bot) return reply("Bots don't get intros.");

		if (action === 'show') {
			const clip = getIntro(target.id);
			return reply(
				clip ? `${whose} intro is **${clip}**.` : `${whose} intro is off.`
			);
		}

		if (
			!isSelf &&
			!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
		) {
			return reply("Only admins can change someone else's intro.");
		}

		const clip =
			action === 'set' ? interaction.options.getString('clip') : null;
		if (action === 'set' && !isClip(clip)) {
			return reply("I don't have that clip. Pick one from the list.");
		}

		// Saving can take longer than the 3 seconds Discord allows for a reply
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		try {
			await setIntro(target.id, clip, interaction.user.id);
		} catch (error) {
			console.error('Could not save intro:', error.message);
			return interaction.editReply(
				"I couldn't save that right now. Try again in a minute."
			);
		}
		return interaction.editReply(
			clip ? `${whose} intro is now **${clip}**.` : `${whose} intro is now off.`
		);
	},
};
