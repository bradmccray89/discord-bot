const { default: Anthropic } = require('@anthropic-ai/sdk');
const { getPool } = require('./db.js');
const systemPrompt = require('./yoda-prompt.js');

const MODEL = process.env.CHAT_MODEL || 'claude-haiku-5-5';
const directNote =
	'\n\nThis conversation is a private direct message, so only one person is talking to you and you see everything they send here.';
const MAX_HISTORY = 20; // messages, counting both sides
const FORGET_MS = 60 * 60 * 1000;
const DAILY_LIMIT = Number(process.env.CHAT_DAILY_LIMIT) || 500;

// Recent conversation in each channel, kept in memory only
const conversations = new Map();

let client;
let tableReady;

// Counts replies in the database, so restarts don't reset the limit
async function countReply() {
	tableReady ??= getPool()
		.query(
			`CREATE TABLE IF NOT EXISTS chat_usage (
				day DATE PRIMARY KEY,
				replies INTEGER NOT NULL
			)`
		)
		.catch((error) => {
			tableReady = undefined;
			throw error;
		});
	await tableReady;
	const { rows } = await getPool().query(
		`INSERT INTO chat_usage (day, replies)
		VALUES ((now() AT TIME ZONE 'America/New_York')::date, 1)
		ON CONFLICT (day) DO UPDATE SET replies = chat_usage.replies + 1
		RETURNING replies`
	);
	return rows[0].replies;
}

function conversationIn(channelId) {
	const now = Date.now();
	for (const [id, { lastUsed }] of conversations) {
		if (now - lastUsed > FORGET_MS) conversations.delete(id);
	}
	if (!conversations.has(channelId)) {
		conversations.set(channelId, { messages: [], queue: Promise.resolve() });
	}
	const conversation = conversations.get(channelId);
	conversation.lastUsed = now;
	return conversation;
}

// Claude tends to open with the person's name, which gets old fast
function withoutName(reply, name) {
	if (!reply.toLowerCase().startsWith(`${name.toLowerCase()}, `)) return reply;
	const rest = reply.slice(name.length + 2);
	return rest.charAt(0).toUpperCase() + rest.slice(1);
}

async function answer(conversation, { name, text, isDirect, repliedTo }) {
	if ((await countReply()) > DAILY_LIMIT) {
		return 'Tired, I am. Enough talking for one day, there has been. Tomorrow, try again.';
	}

	const { messages } = conversation;
	const added = [];
	// Someone replied to something Yoda said before this conversation
	if (repliedTo && !messages.some((m) => m.content === repliedTo)) {
		added.push({ role: 'assistant', content: repliedTo });
	}
	added.push({ role: 'user', content: `${name}: ${text}` });

	const history = [...messages, ...added].slice(-MAX_HISTORY);
	// The first message has to come from a person
	const context =
		history[0].role === 'user'
			? history
			: [{ role: 'user', content: '(earlier messages not shown)' }, ...history];

	client ??= new Anthropic({ timeout: 20000, maxRetries: 2 });
	const response = await client.messages.create({
		model: MODEL,
		max_tokens: 2000, // Includes thinking, not just the reply
		output_config: { effort: 'medium' },
		system: isDirect ? systemPrompt + directNote : systemPrompt,
		messages: context,
	});
	const reply = withoutName(
		response.content
			.filter((block) => block.type === 'text')
			.map((block) => block.text)
			.join('')
			.trim(),
		name
	);
	if (response.stop_reason === 'refusal' || !reply) {
		// Left out of the conversation, so it doesn't affect later replies
		return 'Answer that, I will not. Something else, ask me.';
	}
	conversation.messages = [
		...history,
		{ role: 'assistant', content: reply },
	].slice(-MAX_HISTORY);
	return reply;
}

module.exports = {
	// Replies one at a time in each channel, so the conversation stays in order
	chat(channelId, message) {
		const conversation = conversationIn(channelId);
		const result = conversation.queue.then(() => answer(conversation, message));
		conversation.queue = result.catch(() => {});
		return result;
	},
};
