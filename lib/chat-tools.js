const { escapeMarkdown } = require('discord.js');
const { clipsFor, findClip, getClip, searchClips } = require('./clips.js');
const groupStats = require('./group-stats.js');
const { getIntro, ready, setIntro } = require('./intros.js');

const MAX_LISTED = 150;

const person = {
	type: 'string',
	description:
		"Whose intro, if it isn't the sender's own. Use the name exactly as they were @mentioned in the latest message. Leave out for the sender.",
};

// What Yoda can do when someone asks him to
const definitions = [
	{
		name: 'find_clips',
		description:
			'List the sound clips that can be used as intros. Use it to find a clip that fits a vague request, or when asked what is available.',
		input_schema: {
			type: 'object',
			properties: {
				search: {
					type: 'string',
					description: 'Part of a clip name. Leave out to list every clip.',
				},
			},
		},
	},
	{
		name: 'get_intro',
		description: 'Look up which clip plays when someone joins voice.',
		input_schema: { type: 'object', properties: { person } },
	},
	{
		name: 'set_intro',
		description:
			'Change which clip plays when someone joins voice. Only use it when the latest message asks for a change.',
		input_schema: {
			type: 'object',
			properties: {
				clip: { type: 'string', description: 'The name of the clip' },
				person,
			},
			required: ['clip'],
		},
	},
	{
		name: 'turn_off_intro',
		description:
			'Turn off the sound that plays when someone joins voice. Only use it when the latest message asks for that.',
		input_schema: { type: 'object', properties: { person } },
	},
	{
		name: 'get_voice_now',
		description:
			"See who is in voice channels right now and which games they're playing together.",
		input_schema: { type: 'object', properties: {} },
	},
	{
		name: 'get_group_stats',
		description:
			'Stats on games people played together in voice: time, how often, session lengths, group sizes, first and last played, who plays with whom, and the latest sessions. Also how long each person spent in voice, and the busiest days and hours.',
		input_schema: {
			type: 'object',
			properties: {
				period: {
					type: 'string',
					enum: groupStats.PERIODS,
					description:
						'week is the last 7 days and month the last 30. Use all unless they ask about a certain time.',
				},
				game: {
					type: 'string',
					description: 'Part of a game name, to look at only that game',
				},
			},
			required: ['period'],
		},
	},
];

const label = (clip) => clip.name.replaceAll('_', ' ');
const names = (clips) => clips.slice(0, MAX_LISTED).map(label).join(', ');
const text = (value) => (typeof value === 'string' ? value.trim() : '');

// Works out whose intro is meant. People other than the sender have to be
// @mentioned, so there's no guessing between similar names.
function findTarget(sender, input) {
	const name = text(input.person).replace(/^@/, '').toLowerCase();
	if (!name || name === sender.name.toLowerCase()) return sender;
	return sender.mentioned.find((other) => other.name.toLowerCase() === name);
}

const actions = {
	async find_clips(sender, input) {
		const all = clipsFor(sender.id);
		const search = text(input.search);
		const matches = searchClips(all, search);
		return matches.length
			? names(matches)
			: `Nothing matches "${search}". Every clip: ${names(all)}`;
	},

	async get_intro(sender, input, target) {
		const clip = getClip(getIntro(target.id));
		return clip
			? `${target.name}'s intro is "${label(clip)}".`
			: `${target.name}'s intro is off.`;
	},

	async set_intro(sender, input, target, changes) {
		const clips = clipsFor(sender.id);
		const wanted = text(input.clip);
		const matches = wanted ? searchClips(clips, wanted) : [];
		const clip =
			findClip(clips, wanted) ?? (matches.length === 1 ? matches[0] : null);
		if (!clip) {
			return matches.length
				? `Not changed. Several clips match: ${names(matches)}`
				: 'Not changed. There is no clip like that. Use find_clips to see them.';
		}
		await setIntro(target.id, clip.id, sender.id);
		changes.push(
			`${escapeMarkdown(target.name)}'s intro is now ${escapeMarkdown(label(clip))}`
		);
		return `Done. ${target.name}'s intro is now "${label(clip)}".`;
	},

	async turn_off_intro(sender, input, target, changes) {
		await setIntro(target.id, null, sender.id);
		changes.push(`${escapeMarkdown(target.name)}'s intro is now off`);
		return `Done. ${target.name}'s intro is now off.`;
	},
};

// Anyone Yoda talks to can ask for these
const lookups = {
	get_voice_now: () => groupStats.now(),
	get_group_stats: ({ period, game }) =>
		groupStats.summary(
			groupStats.PERIODS.includes(period) ? period : 'all',
			text(game)
		),
};

const changesIntro = new Set(['set_intro', 'turn_off_intro']);

// Runs one tool and returns what to tell Claude. The sender comes from Discord,
// never from Claude, so nobody can talk Yoda into acting as someone else.
async function run(name, input, sender, changes) {
	try {
		if (Object.hasOwn(lookups, name)) return await lookups[name](input);
		if (!Object.hasOwn(actions, name)) return 'There is no such tool.';
		await ready();
		const target = findTarget(sender, input);
		if (!target) {
			return `Not done. ${sender.name} has to @mention that person in the same message.`;
		}
		if (target !== sender && changesIntro.has(name) && !sender.isAdmin) {
			return "Not changed. Only server admins can change someone else's intro, and only from the server.";
		}
		const result = await actions[name](sender, input, target, changes);
		if (changesIntro.has(name)) {
			console.log(`Chat: ${sender.id} used ${name} on ${target.id}: ${result}`);
		}
		return result;
	} catch (error) {
		console.error(`Chat: ${name} failed:`, error.message);
		return 'It failed, and nothing was changed. They can try again in a minute.';
	}
}

module.exports = { definitions, run };
