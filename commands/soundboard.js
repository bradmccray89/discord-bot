const {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	escapeMarkdown,
	InteractionContextType,
	LabelBuilder,
	MessageFlags,
	ModalBuilder,
	SlashCommandBuilder,
	TextInputBuilder,
	TextInputStyle,
} = require('discord.js');
const { convertUpload, MAX_SECONDS } = require('../lib/audio.js');
const {
	addUpload,
	clipsFor,
	deletableBy,
	findClip,
	getClip,
	searchClips,
} = require('../lib/clips.js');
const favorites = require('../lib/favorites.js');
const intros = require('../lib/intros.js');
const player = require('../lib/soundboard-player.js');
const UserError = require('../lib/user-error.js');

const PER_ROW = 5;
const PER_PAGE = 15; // Discord allows 5 rows, and 2 are used for controls

// What each person is looking at. Starts over when the bot restarts.
const boards = new Map();

function boardFor(userId) {
	if (!boards.has(userId)) {
		boards.set(userId, { page: 0, query: '', onlyFavorites: false });
	}
	return boards.get(userId);
}

const label = (clip) => clip.name.replaceAll('_', ' ');

const button = (action, text, style = ButtonStyle.Secondary) =>
	new ButtonBuilder()
		.setCustomId(`soundboard:${action}`)
		.setLabel(text)
		.setStyle(style);

function render(userId, status = '') {
	const board = boardFor(userId);
	const mine = favorites.getFavorites(userId);
	let clips = searchClips(clipsFor(userId), board.query);
	if (board.onlyFavorites) clips = clips.filter((clip) => mine.has(clip.id));

	const pages = Math.max(1, Math.ceil(clips.length / PER_PAGE));
	board.page = Math.min(Math.max(board.page, 0), pages - 1);
	const start = board.page * PER_PAGE;
	const shown = clips.slice(start, start + PER_PAGE);

	const rows = [];
	for (let i = 0; i < shown.length; i += PER_ROW) {
		rows.push(
			shown
				.slice(i, i + PER_ROW)
				.map((clip) =>
					button(`play:${clip.id}`, label(clip), ButtonStyle.Primary)
				)
		);
	}
	rows.push([
		button('previous', '◀').setDisabled(board.page === 0),
		button('next', '▶').setDisabled(board.page === pages - 1),
		button('search', board.query ? '🔍 Change search' : '🔍 Search'),
		button('favorites', board.onlyFavorites ? 'Show all' : '⭐ Favorites'),
		button('stop', '⏹ Stop all', ButtonStyle.Danger),
	]);
	const last = getClip(board.last);
	if (last) {
		const text = mine.has(last.id) ? '★ Unfavorite' : '☆ Favorite';
		rows.push([button(`favorite:${last.id}`, `${text} ${label(last)}`)]);
	}

	const title = board.onlyFavorites ? 'Favorites' : 'Soundboard';
	const search = board.query ? ` matching "${escapeMarkdown(board.query)}"` : '';
	const lines = [
		`🔊 **${title}**${search} (page ${board.page + 1} of ${pages})`,
	];
	if (!clips.length) {
		lines.push(
			board.onlyFavorites && !board.query
				? 'No favorites yet. Play a sound, then press ☆ Favorite.'
				: 'No sounds found.'
		);
	}
	if (status) lines.push(status);

	return {
		content: lines.join('\n'),
		components: rows.map((row) => new ActionRowBuilder().addComponents(row)),
		allowedMentions: { parse: [] },
	};
}

function searchModal(query) {
	const input = new TextInputBuilder()
		.setCustomId('query')
		.setStyle(TextInputStyle.Short)
		.setMaxLength(50)
		.setRequired(false);
	if (query) input.setValue(query);
	return new ModalBuilder()
		.setCustomId('soundboard:search')
		.setTitle('Search sounds')
		.addLabelComponents(
			new LabelBuilder()
				.setLabel('Sound name')
				.setDescription('Leave empty to show everything')
				.setTextInputComponent(input)
		);
}

// Each returns a status line to show on the board, or nothing
const actions = {
	previous: (interaction, board) => void board.page--,
	next: (interaction, board) => void board.page++,

	favorites(interaction, board) {
		board.onlyFavorites = !board.onlyFavorites;
		board.query = '';
		board.page = 0;
	},

	search(interaction, board) {
		board.query = interaction.fields.getTextInputValue('query').trim();
		board.page = 0;
	},

	stop: (interaction) => void player.stop(interaction.guildId),

	async favorite(interaction, board, clipId) {
		await favorites.toggleFavorite(interaction.user.id, clipId);
	},

	async play(interaction, board, clipId, yoda) {
		const clip = getClip(clipId);
		if (!clip) return 'That sound was deleted.';
		const { channel } = interaction.member.voice;
		if (!channel) return 'Join a voice channel first.';
		await player.play(channel, clipId, yoda);
		board.last = clipId;
		return `▶ ${escapeMarkdown(label(clip))}`;
	},
};

// Runs something and turns any failure into a status line
async function attempt(work) {
	try {
		return await work();
	} catch (error) {
		if (error instanceof UserError) return error.message;
		console.error('Soundboard:', error);
		return 'Something went wrong on my end. Try again in a minute.';
	}
}

module.exports = {
	feature: 'soundboard',
	data: new SlashCommandBuilder()
		.setName('soundboard')
		.setDescription('Play sounds in your voice channel')
		.setContexts(InteractionContextType.Guild)
		.addAttachmentOption((option) =>
			option
				.setName('upload')
				.setDescription(`Add a sound first, up to ${MAX_SECONDS} seconds`)
		)
		.addStringOption((option) =>
			option
				.setName('name')
				.setDescription('What to call the sound you are adding')
				.setMaxLength(50)
		),

	async execute(interaction) {
		const { user } = interaction;
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });
		const status = await attempt(async () => {
			await Promise.all([intros.ready(), favorites.ready()]);
			const file = interaction.options.getAttachment('upload');
			if (!file) return '';
			const name = interaction.options.getString('name')?.trim();
			if (!name) return 'Give the sound a name to add it.';
			if (findClip(deletableBy(user.id, false), name)) {
				return 'You already have a sound with that name.';
			}
			const clip = await addUpload(name, await convertUpload(file), user);
			console.log(`${user.username} (${user.id}) uploaded ${clip.id}: ${name}`);
			return `Added ${escapeMarkdown(name)}.`;
		});
		boards.delete(user.id);
		await interaction.editReply(render(user.id, status));
	},

	// Handles the board's buttons and its search box
	async component(interaction, yoda) {
		const [, action, ...rest] = interaction.customId.split(':');
		const board = boardFor(interaction.user.id);
		if (action === 'search' && interaction.isButton()) {
			return interaction.showModal(searchModal(board.query));
		}
		await interaction.deferUpdate();
		const status = await attempt(() =>
			actions[action](interaction, board, rest.join(':'), yoda)
		);
		await interaction.editReply(render(interaction.user.id, status));
	},
};
