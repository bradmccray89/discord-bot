const { REST, Routes } = require('discord.js');
const fs = require('fs');
const dotenv = require('dotenv');
const { isOff, isReleased } = require('./lib/features.js');

dotenv.config();

const commands = [];
const commandFiles = fs
  .readdirSync('./commands')
  .filter((file) => file.endsWith('.js'));

const token = process.env.token;

for (const file of commandFiles) {
  const command = require(`./commands/${file}`);
  const data = command.data.toJSON();
  if (command.feature) {
    if (isOff(command.feature)) continue;
    // Until it is released, only show the command to server admins
    if (!isReleased(command.feature)) data.default_member_permissions = '0';
  }
  commands.push(data);
}

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
  try {
    console.log('Started refreshing application (/) commands.');

    // The token already identifies the bot and the servers it is in
    const { id: clientId } = await rest.get(Routes.currentApplication());
    const guilds = await rest.get(Routes.userGuilds());

    for (const guild of guilds) {
      await rest.put(Routes.applicationGuildCommands(clientId, guild.id), {
        body: commands,
      });
      console.log(`Updated ${guild.name}.`);
    }

    console.log('Successfully reloaded application (/) commands.');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
})();
