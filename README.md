# discord-bot
Yoda discord bot for fun

## Feature flags
Unfinished features are controlled by config vars, listed in `lib/features.js`.
Run `node deploy-commands.js` after changing one, to update who sees the command.

## Talking to Yoda
Change these config vars at any time. The bot restarts and picks them up.

| Config var | What it does | Default |
|---|---|---|
| `FEATURE_CHAT` | Who Yoda answers: user ids, or `everyone` | nobody |
| `CHAT_FREE_REPLIES` | Replies a day for each person | 10 |
| `CHAT_BOOSTER_REPLIES` | Replies a day for each server booster | `unlimited` |
| `CHAT_UNLIMITED` | User ids with no personal limit | nobody |
| `CHAT_DAILY_LIMIT` | Replies a day for everyone put together | 2000 |
| `CHAT_MODEL` | Claude model to use | `claude-haiku-5-5` |
