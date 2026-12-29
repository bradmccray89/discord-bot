const { chat } = require('../lib/chat.js');
const { isEnabledFor } = require('../lib/features.js');

const MAX_INPUT = 1500;
const MAX_REPLY = 2000; // Discord's limit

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
			content: content.slice(0, MAX_REPLY),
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
			const { displayName } = message.member ?? message.author;
			const ownName = message.guild?.members.me?.displayName ?? yoda.username;
			const text = message.cleanContent
				.replaceAll(`@${ownName}`, '')
				.trim()
				.slice(0, MAX_INPUT);
			reply = await chat(message.channelId, {
				name: displayName.replace(/[\r\n:]+/g, ' ').trim() || 'Someone',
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
