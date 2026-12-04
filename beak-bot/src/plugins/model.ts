import { BaseBot } from '../bots/index.js';
import { error } from '../logging/index.js';
import { Settings, redactModelUri } from '../settings.js';
import { BasePlugin, PluginContext } from './index.js';

// Which model is answering, on request.
//
// Working out what beak was running meant reading settings.yaml on the host
// and correlating it against commit dates, because the character never says
// and asking it in the channel gets an in character lie: it has been told it
// is not a model, so it answers as beak rather than as the process. This
// reports what the process actually loaded.
export class ModelPlugin extends BasePlugin {
  constructor(bot: BaseBot) {
    super(bot);
  }

  // Private, like !personality. A public answer would land in the channel and
  // therefore in the transcript window, and the oracle would then be reading
  // "the active model is ..." back as conversation. isCommand keeps the
  // question out of the window but does nothing about the answer.
  async process(context: PluginContext, next: () => Promise<void>) {
    const { message } = context;

    if (message.sender === this.bot.nick) {
      return next();
    }

    const match = message.content.match(/^!model(?:\s+(\S+))?\s*$/);
    if (!match) {
      return next();
    }

    const subcommand = match[1]?.trim() ?? 'show';

    switch (subcommand) {
      case 'show': {
        // index.ts builds the agent from models[0] and nothing reads the rest,
        // so saying "configured" instead of "in use" for the tail is not a
        // detail: it is the difference between a fallback and a comment.
        const [active, ...rest] = Settings.models;
        if (!active) {
          // index.ts would have died on models[0] long before this, but a
          // command handler that throws takes the whole plugin chain with it.
          await this.bot.send('private', message.sender, 'No model is configured.');
          break;
        }

        const lines = [`Answering with: ${redactModelUri(active)}`];

        if (rest.length) {
          lines.push(
            `Also in settings.yaml, but not used: ${rest.map(redactModelUri).join(', ')}`
          );
        }

        // Only point at "!personality" when that plugin is running, or the
        // hint names a command nobody will answer.
        lines.push(
          `Personality: ${this.bot.personality.template.length} lines.` +
            (Settings.plugins.personality ? ` Use "!personality show" to read it.` : '')
        );

        await this.bot.send('private', message.sender, lines.join('\n'));
        break;
      }

      case 'help':
        await this.bot.send(
          'private',
          message.sender,
          `Available model commands:\n` +
            `- show: Show the model currently answering. This is the default.\n` +
            `- help: Show this list of commands.\n` +
            `Changing the model is an edit to settings.yaml on the host plus ` +
            `"docker compose restart beak-bot". There is no command for it.`
        );
        break;

      default:
        error(`Unknown model command: ${subcommand}`);
        await this.bot.send(
          'private',
          message.sender,
          `No such model command: ${subcommand}. Try "!model" or "!model help".`
        );
        break;
    }

    return next();
  }
}
