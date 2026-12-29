const { PermissionFlagsBits } = require('discord.js');
const { chat } = require('../lib/chat.js');
const { isEnabledFor } = require('../lib/features.js');

const MAX_INPUT = 1500;

const cleanName = (name) => name.replace(/[\r\n:]+/g, ' ').trim() || 'Someone';

// Direct messages don't say whether someone boosts the server, so look it up
async function isBooster({ author, client, member }) {
	if (member) return Boolean(member.premiumSinceTimestamp);
	for (const guild of client.guilds.cache.values()) {
		const found = await guild.members
			.fetch({ user: author.id, force: true })
			.catch(() => null);
		if (found?.premiumSinceTimestamp) return true;
	}
	return false;
}

// Who is asking, and who they @mentioned
function senderOf(message) {
	const { author, member, mentions } = message;
	return {
		id: author.id,
		name: cleanName((member ?? author).displayName),
		isAdmin: Boolean(member?.permissions.has(PermissionFlagsBits.Administrator)),
		isBooster: () => isBooster(message),
		mentioned: [...mentions.users.values()]
			.filter((user) => !user.bot)
			.map((user) => ({
				id: user.id,
				name: cleanName(
					(mentions.members?.get(user.id) ?? user).displayName
				),
			})),
	};
}

// Replies to direct messages, and in servers when someone mentions Yoda or
// replies to one of his messages
module.exports = async function yodaChat(message) {
	const yoda = message.client.user;
	const isDirect = !message.inGuild();
	if (message.author.bot || message.system) return;
	if (
		!isDirect &&
		!message.mentions.has(yoda, { ignoreEveryone: true, ignoreRoles: true })
	) {
		return;
	}
	if (!isEnabledFor('chat', message.author.id)) return;

	const send = (content) =>
		message.reply({
			content,
			allowedMentions: { parse: [], repliedUser: true },
		});

	try {
		// Keep showing "typing" until the reply is ready
		const typing = () => message.channel.sendTyping().catch(() => {});
		typing();
		const timer = setInterval(typing, 8000);
		let reply;
		try {
			const original = message.reference?.messageId
				? await message.fetchReference().catch(() => null)
				: null;
			const ownName = message.guild?.members.me?.displayName ?? yoda.username;
			const text = message.cleanContent
				.replaceAll(`@${ownName}`, '')
				.trim()
				.slice(0, MAX_INPUT);
			reply = await chat(message.channelId, {
				sender: senderOf(message),
				text: text || '(sent no text)',
				isDirect,
				repliedTo: original?.author.id === yoda.id ? original.content : '',
			});
		} finally {
			clearInterval(timer);
		}
		await send(reply);
	} catch (error) {
		console.error('Chat:', error.status ?? '', error.message);
		await send(
			'Clouded, my mind is. Try again in a minute, you must.'
		).catch(() => {});
	}
};
