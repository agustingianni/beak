import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';
import { z } from 'zod';

// strict() everywhere below so a misspelt key fails at startup instead of
// being dropped, which for a plugin would mean silently switching it off.
//
// A plugin is switched on by its key. A bare key, "read:" with nothing after
// it, is null in YAML, and means the same as "read: {}".
const pluginOptions = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => value ?? {}, schema).optional();

const NoOptions = pluginOptions(z.object({}).strict());

const PluginsSchema = z
  .object({
    personality: NoOptions,
    model: NoOptions,
    oracle: pluginOptions(
      z
        .object({
          // Added to the oracle prompt after the general rules and before the
          // output format rule. This is where a bot's style of reply lives, so
          // one bot can be tuned for jokes and another for plain answers.
          instructions: z.array(z.string()).default([]),
          // Documentation the bot knows. Every page goes into every reply
          // prompt, under "### Docs", so keep it to small docs sets.
          knowledge: z
            .object({
              // A folder of .md and .mdx pages, read recursively at startup.
              path: z.string(),
              // The site the pages are published under. With it, each page in
              // the prompt carries its link, so the bot can point people to it.
              url: z.string().url().optional()
            })
            .strict()
            .optional(),
          // How often it may answer. Each key is off when left out. See
          // plugins/rate-limit.ts.
          limit: z
            .object({
              // Seconds one nick waits between answers.
              perUser: z.number().positive().optional(),
              // Answers per minute for the whole channel.
              perMinute: z.number().int().positive().optional()
            })
            .strict()
            .optional()
        })
        .strict()
    ),
    shitpost: NoOptions,
    read: NoOptions
  })
  .strict();

const SettingsSchema = z
  .object({
    user: z
      .object({
        nick: z.string(),
        name: z.string(),
        channel: z.string(),
        // Sets the IRCv3 bot mode, the user mode that BOT= in ISUPPORT names,
        // so WHOIS and a "bot" tag on each message mark the nick as a bot.
        // A server without BOT= has no bot mode, and then this does nothing.
        // Libera has one, B, and accepts it only before the bot joins a
        // channel, which is when beak sets it.
        botMode: z.boolean().default(false),
        // Sent with QUIT when the bot shuts down.
        quitMessage: z.string().default('Goodbye')
      })
      .strict(),
    server: z
      .object({
        host: z.string(),
        port: z.number().positive(),
        secure: z.boolean(),
        // Server password, sent with PASS. Ignored when sasl is set, because
        // the IRC library sends PASS only without SASL.
        password: z.string().optional(),
        // SASL PLAIN login to a services account, as Libera wants for bots.
        sasl: z
          .object({
            account: z.string(),
            password: z.string()
          })
          .strict()
          .optional()
      })
      .strict(),
    // One line per trait. The nickname and channel lines are added automatically
    // from the user block above, so they do not belong here. Omit the key
    // entirely and index.ts falls back to a built in default.
    personality: z.array(z.string()).optional(),
    models: z.array(z.string()),
    // The most tokens the model may produce for one reply. Left out, each
    // model keeps its own default: 300 on OpenRouter, none on Groq and Ollama.
    // A reasoning model such as gpt-oss spends part of the limit thinking, so
    // at 300 it cut links off in the middle ("https://agustingianni"). honkbot
    // runs at 1000.
    maxTokens: z.number().int().positive().optional(),
    // Required: a settings.yaml written before this key existed must fail
    // loudly, not start a bot with every plugin switched off.
    plugins: PluginsSchema
  })
  .strict();

export type BotSettings = z.infer<typeof SettingsSchema>;

// Replace ${VAR} with the environment variable of that name, so secrets like
// API keys stay in .env instead of being committed inside settings.yaml.
// It runs on the parsed strings, not on the file's text, so comments are left
// alone and a value such as a password with "#" or ": " in it cannot change
// how the YAML parses.
function expandEnvironment(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
      const expanded = process.env[name];
      if (expanded === undefined) {
        throw new Error(`settings.yaml references ${name}, but it is not set in the environment`);
      }
      return expanded;
    });
  }
  if (Array.isArray(value)) return value.map(expandEnvironment);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, expandEnvironment(item)])
    );
  }
  return value;
}

// Model URI schemes whose first segment is a host rather than an API key.
// Everything else is assumed to carry a secret there, so a scheme added later
// is redacted by default instead of leaking until someone remembers this file.
const SECRETLESS_SCHEMES = new Set(['ollama']);

// Exported so the "!model" command reports the model through the same rule
// that keeps the key out of the startup log. A second copy of this would be
// one edit away from putting an API key on IRC.
export function redactModelUri(uri: string): string {
  const [scheme, parameters] = uri.split('://');
  if (!scheme || !parameters) {
    // Not a shape we recognise, so we cannot say which part is the secret.
    return '***';
  }

  if (SECRETLESS_SCHEMES.has(scheme)) {
    return uri;
  }

  // Same rule as ModelFactory: only the first slash separates the key from the
  // model name, because model names contain slashes ("openai/gpt-oss-120b").
  const index = parameters.indexOf('/');
  const model = index === -1 ? '' : parameters.slice(index + 1);
  return `${scheme}://***/${model}`;
}

// Settings holds live credentials, and index.ts logs it on every startup. That
// put both API keys into "docker compose logs" in plain text. Log this instead:
// the shape stays readable, the secrets do not survive the copy.
export function redactSecrets(settings: BotSettings): BotSettings {
  return {
    ...settings,
    server: {
      ...settings.server,
      ...(settings.server.password === undefined ? {} : { password: '***' }),
      ...(settings.server.sasl === undefined
        ? {}
        : { sasl: { ...settings.server.sasl, password: '***' } })
    },
    models: settings.models.map(redactModelUri)
  };
}

const yamlPath = path.resolve('settings.yaml');
const fileContents = expandEnvironment(parse(fs.readFileSync(yamlPath, 'utf8')));
const parsed = SettingsSchema.safeParse(fileContents);
if (!parsed.success) {
  const problems = parsed.error.issues.map(
    (issue) => `  ${issue.path.join('.') || '(top level)'}: ${issue.message}`
  );
  throw new Error(
    `settings.yaml is not valid:\n${problems.join('\n')}\n` +
      'See settings.example.yaml for every key, including the plugins block.'
  );
}
export const Settings = parsed.data;
