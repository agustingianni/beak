#!/usr/bin/env node
// Must come first: settings.ts expands ${VAR} from the environment the moment
// it is imported, so .env has to be loaded before that happens.
import 'dotenv/config';
import PrettyError from 'pretty-error';
import { BeakBot } from './bots/beak.js';
import { BotSettings } from './bots/index.js';
import { IRCClient } from './clients/irc.js';
import { Database } from './database/index.js';
import { error, info } from './logging/index.js';
import { ModelFactory } from './models/factory.js';
import { LLMAgent, Personality } from './models/index.js';
import { ModelPlugin } from './plugins/model.js';
import { OraclePlugin } from './plugins/oracle.js';
import { RateLimit } from './plugins/rate-limit.js';
import { loadKnowledge } from './knowledge/index.js';
import { LinkCheck } from './knowledge/links.js';
import { PersonalityPlugin } from './plugins/personality.js';
import { ShitpostPlugin } from './plugins/shitpost.js';
import { Settings, redactSecrets } from './settings.js';
import { ReadPlugin } from './plugins/read.js';
import { DatabaseTranscript } from './transcript/database.js';
import { Reply } from './reply/index.js';

async function main() {
  info(`Beak Settings:`);
  info(redactSecrets(Settings));

  try {
    // Initialize the database
    info('Connecting to the database...');
    await Database.initialize();
    info('Database connected.');
  } catch (err) {
    error('Failed to connect to the database:', err);
    process.exit(1);
  }

  const client = new IRCClient(Settings);

  const settings: BotSettings = {
    nick: Settings.user.nick,
    channel: Settings.user.channel
  };

  // Identity is derived from the settings so it cannot drift out of sync with
  // the channel we actually joined. Character comes from settings.yaml, which
  // is bind mounted, so changing it is an edit and a restart rather than a
  // rebuild. !personality still overrides both until the process restarts.
  const personality = new Personality([
    `Your IRC nickname is ${Settings.user.nick}.`,
    `You hang around an IRC channel named ${Settings.user.channel}.`,
    ...(Settings.personality ?? ['User goose is your creator and best friend.'])
  ]);

  const agent = new LLMAgent(ModelFactory.create(Settings.models[0]!, Settings.maxTokens));

  // The only place that picks a transcript adapter. Plugins accept one, so a
  // test can hand them a MemoryTranscript instead and never touch the database.
  const transcript = new DatabaseTranscript();

  const bot = new BeakBot(client, settings, agent, personality);

  // Every generated message leaves through here, so cleanup and timing are
  // applied once rather than remembered three times.
  const reply = new Reply(agent, bot);

  // settings.yaml lists the plugins this bot runs, and a plugin that is not
  // listed is off. The order here is fixed, whatever the order in the file,
  // because it is the order of the chain. Every plugin passes each message on,
  // so "!read <url> beak" gets an answer from both the oracle and read.
  const plugins = Settings.plugins;
  if (plugins.personality) bot.addPlugin(new PersonalityPlugin(bot));
  if (plugins.model) bot.addPlugin(new ModelPlugin(bot));
  if (plugins.oracle) {
    const { instructions, knowledge, limit } = plugins.oracle;
    const docs = knowledge ? loadKnowledge(knowledge).text : undefined;
    // A bot with docs sends only the links in them or in its instructions.
    const links = docs === undefined ? undefined : new LinkCheck([docs, ...instructions]);
    if (links) info(`Link check: ${links.size} known links`);
    bot.addPlugin(
      new OraclePlugin(bot, transcript, reply, instructions, docs, links, new RateLimit(limit ?? {}))
    );
  }
  if (plugins.shitpost) bot.addPlugin(new ShitpostPlugin(bot, transcript, reply));
  if (plugins.read) bot.addPlugin(new ReadPlugin(bot, reply));
  info(`Plugins: ${Object.keys(plugins).join(', ') || 'none'}`);

  // Signal handling for graceful shutdown
  const shutdown = async (reason: string, code = 0) => {
    try {
      info(`Shutdown initiated due to: ${reason}. Proceeding with graceful termination...`);

      if (bot) {
        await bot.stop();
        info('Bot stopped.');
      }

      if (Database) {
        await Database.destroy();
        info('Database disconnected.');
      }

      process.exit(code);
    } catch (shutdownError) {
      error('Error during shutdown process:', shutdownError);
      process.exit(1);
    }
  };

  // Listen for shutdown signals
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', async (reason: Error) => {
    error('Unhandled rejection');
    error(`${new PrettyError().render(reason)}`);
    await shutdown('unhandledRejection', 1);
  });

  process.on('uncaughtException', async (reason: Error) => {
    error('Unhandled exception');
    error(`${new PrettyError().render(reason)}`);
    await shutdown('uncaughtException', 1);
  });

  // After the shutdown handler exists, because a fatal client event such as
  // a rejected SASL login can arrive while start() is still running.
  client.on('fatal', ({ reason }) => void shutdown(reason, 1));

  await bot.start();
}

try {
  await main();
} catch (e) {
  error(e);
  process.exit(1);
}
