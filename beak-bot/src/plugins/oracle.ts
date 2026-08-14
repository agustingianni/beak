import chalk from 'chalk';
import { BeakMessage } from '../bots/beak.js';
import { BaseBot } from '../bots/index.js';
import { debug, error } from '../logging/index.js';
import { Reply } from '../reply/index.js';
import { Transcript } from '../transcript/index.js';
import { stripOpeningLaugh } from '../utilities/messages.js';
import { BasePlugin, PluginContext } from './index.js';

export class OraclePlugin extends BasePlugin {
  private readonly CONTEXT_SIZE = 16;

  constructor(
    bot: BaseBot,
    private transcript: Transcript,
    private reply: Reply
  ) {
    super(bot);
  }

  async process(context: PluginContext, next: () => Promise<void>) {
    const { message } = context;

    if (this.shouldEngage(message)) {
      await this.interact(message);
    }

    return next();
  }

  private shouldEngage(message: BeakMessage): boolean {
    return message.sender !== this.bot.nick && message.content.includes(this.bot.nick);
  }

  // The mention is passed in rather than read back as the last transcript
  // line. It used to be read back, which held only as long as every message
  // reached the transcript: a mention that is also a command, such as
  // "!read https://example.com beak", is now kept out of the window, and the
  // line before it would have been answered instead.
  async interact(mention: BeakMessage) {
    try {
      const context = await this.transcript.recent(this.bot.channel, this.CONTEXT_SIZE);

      debug(chalk.redBright(`Preparing interaction with context:`));
      for (const line of context) {
        debug(chalk.redBright(`  * ${line.sender}: ${line.text}`));
      }

      // We are called after the mention was saved, so the transcript usually
      // ends with it. Show it once, under "### Mention" and not in the logs.
      const last = context[context.length - 1];
      const conversation =
        last && last.sender === mention.sender && last.text === mention.content
          ? context.slice(0, context.length - 1)
          : context;

      const prompt = [
        '### IRC Logs',
        // Our own logged replies stay in the context, because dropping them
        // makes the thread unreadable: half the turns here are reactions to
        // things we said. Only the tic comes out, so the model still knows
        // what it said without being shown 82% "haha" openers to copy.
        ...conversation.map((line) => {
          const text = line.sender === this.bot.nick ? stripOpeningLaugh(line.text) : line.text;
          return `${line.sender}: "${text}"`;
        }),
        '',
        '### Mention',
        `User ${mention.sender} mentioned you in the following message: "${mention.content}"`,
        '',
        '### Instructions',
        `You are ${this.bot.nick}.`,
        `Respond directly to the mention by ${mention.sender} with a coherent message.`,
        'Use information from the conversation logs **if** it is relevant to the mention.',
        'Focus primarily on addressing the mention, but you may reference the previous conversation if it helps make your response more relevant or coherent.',
        'Align with the tone of the ongoing conversation and your personality.',
        // Room to build a joke, which "concise" plus "exactly one line" took
        // away. Both rules landed on 2026-08-12 together with the switch to
        // hermes-4-70b, and across the 1466 replies before that date against
        // the 66 after, the average reply went from 230 characters to 129 and
        // the words carried over from the channel went from 3.6 per reply to
        // 1.4. Per word the callback density barely moved, 29% to 24%, so the
        // model was not ignoring the logs. It had no room to use them, and a
        // running joke needs a setup before it can turn.
        'You may take two clauses: set something up, then turn it. A flat ' +
          'one line insult with nothing from the conversation in it is worse ' +
          'than a longer reply that picks the thread up.',
        'Try not to answer the mention with a question.',
        'The logs contain your own previous messages. Do not copy their style,',
        'and in particular never open with laughter such as "haha" or "lol".',
        // Without this line the model treats the log block as something to
        // continue, and answers in transcript format: it prefixed replies with
        // "yrp:" or pasted the whole "### IRC Logs" section back into the
        // channel. Spelling out the output format drove that to zero. It says
        // "single line" rather than "exactly one line" because the old wording
        // read as a length limit as well as a format one, and shortened the
        // replies along with flattening them.
        'Reply as a single line of plain text: no line breaks, no quotes ' +
          'around it, no markdown, and no nickname prefix. That is a rule ' +
          'about formatting, not about length.'
      ];

      await this.reply.publish('public', this.bot.channel, prompt, this.bot.personality.system());
    } catch (err) {
      error('Error during interaction:', err);
    }
  }
}
