const {
	escapeMarkdown,
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} = require('discord.js');
const { convertUpload, MAX_SECONDS } = require('../lib/audio.js');
const {
	addUpload,
	clipsFor,
	deletableBy,
	deleteUpload,
	findClip,
	getClip,
	searchClips,
} = require('../lib/clips.js');
const { getIntro, ready, setIntro } = require('../lib/intros.js');
const UserError = require('../lib/user-error.js');

const userOption = (description) => (option) =>
	option.setName('user').setDescription(description);

const clipOption = (description) => (option) =>
	option
		.setName('clip')
		.setDescription(description)
		.setRequired(true)
		.setAutocomplete(true);

const isAdmin = (interaction) =>
	Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));

const bold = (clip) => `**${escapeMarkdown(clip.name)}**`;

const actions = {
	async show(interaction, target, whose) {
		const clip = getClip(getIntro(target.id));
		if (!clip) return `${whose} intro is off.`;
		const credit = clip.uploadedBy ? `, uploaded by <@${clip.uploadedBy}>` : '';
		return `${whose} intro is ${bold(clip)}${credit}.`;
	},

	async set(interaction, target, whose) {
		await ready();
		const clip = findClip(
			clipsFor(interaction.user.id),
			interaction.options.getString('clip')
		);
		if (!clip) return "I don't have that clip. Pick one from the list.";
		await setIntro(target.id, clip.id, interaction.user.id);
		return `${whose} intro is now ${bold(clip)}.`;
	},

	async clear(interaction, target, whose) {
		await setIntro(target.id, null, interaction.user.id);
		return `${whose} intro is now off.`;
	},

	async upload(interaction) {
		const { user } = interaction;
		const name = interaction.options.getString('name').trim();
		if (!name) return 'Give the clip a name.';
		await ready();
		if (findClip(deletableBy(user.id, false), name)) {
			return 'You already have a clip with that name. Pick another name, or delete the old one first.';
		}
		const audio = await convertUpload(interaction.options.getAttachment('file'));
		const clip = await addUpload(name, audio, user);
		console.log(`${user.username} (${user.id}) uploaded ${clip.id}: ${name}`);
		await setIntro(user.id, clip.id, user.id);
		return `Saved ${bold(clip)} and set it as your intro.`;
	},

	async delete(interaction) {
		const { user } = interaction;
		await ready();
		const clip = findClip(
			deletableBy(user.id, isAdmin(interaction)),
			interaction.options.getString('clip')
		);
		if (!clip) return "I can't find an uploaded clip like that to delete.";
		await deleteUpload(clip.id);
		console.log(`${user.username} (${user.id}) deleted ${clip.id}: ${clip.name}`);
		return `Deleted ${bold(clip)}. Anyone using it goes back to the default intro.`;
	},
};

module.exports = {
	data: new SlashCommandBuilder()
		.setName('intro')
		.setDescription('Your voice channel intro')
		.setContexts(InteractionContextType.Guild)
		.addSubcommand((sub) =>
			sub
				.setName('set')
				.setDescription('Choose the clip that plays when you join voice')
				.addStringOption(clipOption('Start typing to search the clips'))
				.addUserOption(userOption('Whose intro to change (admins only)'))
		)
		.addSubcommand((sub) =>
			sub
				.setName('upload')
				.setDescription(
					`Upload your own clip, up to ${MAX_SECONDS} seconds, and use it as your intro`
				)
				.addAttachmentOption((option) =>
					option
						.setName('file')
						.setDescription('An audio or video file')
						.setRequired(true)
				)
				.addStringOption((option) =>
					option
						.setName('name')
						.setDescription('What to call the clip')
						.setMaxLength(50)
						.setRequired(true)
				)
		)
		.addSubcommand((sub) =>
			sub
				.setName('delete')
				.setDescription('Delete a clip you uploaded (admins can delete anyone\'s)')
				.addStringOption(clipOption('Start typing to search uploaded clips'))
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
		const { user } = interaction;
		const clips =
			interaction.options.getSubcommand() === 'delete'
				? deletableBy(user.id, isAdmin(interaction))
				: clipsFor(user.id);
		// Discord allows at most 25 suggestions
		const matches = searchClips(clips, interaction.options.getFocused());
		await interaction.respond(
			matches.slice(0, 25).map((clip) => ({
				name: clip.uploadedBy
					? `${clip.name} (uploaded by ${clip.uploaderName})`
					: clip.name.replaceAll('_', ' '),
				value: clip.id,
			}))
		);
	},

	async execute(interaction) {
		const action = interaction.options.getSubcommand();
		const target = interaction.options.getUser('user') ?? interaction.user;
		const isSelf = target.id === interaction.user.id;

		// Saving can take longer than the 3 seconds Discord allows for a reply
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		if (target.bot) return interaction.editReply("Bots don't get intros.");
		if (!isSelf && action !== 'show' && !isAdmin(interaction)) {
			return interaction.editReply(
				"Only admins can change someone else's intro."
			);
		}

		let message;
		try {
			const whose = isSelf ? 'Your' : `${target}'s`;
			message = await actions[action](interaction, target, whose);
		} catch (error) {
			if (error instanceof UserError) {
				message = error.message;
			} else {
				console.error(`/intro ${action} failed:`, error.message);
				message = 'Something went wrong on my end. Try again in a minute.';
			}
		}
		return interaction.editReply(message);
	},
};
