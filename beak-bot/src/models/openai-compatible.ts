import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { LLMModel } from './index.js';

// Most hosted inference services (OpenRouter, DeepInfra, Together, Fireworks,
// Featherless) expose the OpenAI chat completions API, so they only differ by
// base URL. Adding one is a new case in ModelFactory, not a new class.
export class OpenAICompatibleModel implements LLMModel {
  private model: ChatOpenAI;

  // IRC lines are short, but some models will happily generate thousands of
  // tokens of fake channel transcript from a chat prompt. Cap it by default.
  // Temperature 0.9 was measurably too hot and 0.5 too cold. Across 240 calls
  // at six settings, 0.5 repeated itself (mean word overlap between answers to
  // the same question 0.27, seven exact duplicates) and 1.0 brought back the
  // prompt echoing. 0.8 had the widest vocabulary with no failures.
  //
  // repetition_penalty is the one that matters for this bot. The oracle feeds
  // the bot its own past replies, so a phrase it used once is in the prompt
  // when it writes the next one, and the models copy it: the channel spent
  // two days receiving variations on one insult. This penalty applies to the
  // prompt, not just to the text being generated, so it pushes directly
  // against that copy.
  //
  // Measured by replaying the real channel from the point where the collapse
  // had already happened, four runs of sixteen turns per setting, scoring each
  // reply against the bot's own five previous ones:
  //
  //             hermes-4-70b        llama-3.3-70b
  //   off       36% overlap, 35% of replies over 40%    18%, 0%
  //   1.1       13% overlap,  3% over 40%               15%, 0%
  //   1.2       not measured                            12%, 0%
  //
  // Off, hermes ranged from 23% to 56% between runs. At 1.1 it stayed between
  // 9% and 16%, so this removes the bad tail as much as it moves the average.
  // Replies also came out longer, not shorter. 1.2 was read through on llama
  // for coherence before being picked; the API allows up to 2.0, and the
  // provider docs warn that high values start costing sense.
  //
  // It rides in modelKwargs because it is not part of the OpenAI schema that
  // ChatOpenAI types. Verified against a local server that the field reaches
  // the request body rather than being dropped on the way out.
  constructor(
    baseUrl: string,
    apiKey: string,
    model: string,
    temperature = 0.8,
    maxTokens = 300,
    repetitionPenalty = 1.2
  ) {
    this.model = new ChatOpenAI({
      apiKey,
      model,
      temperature,
      maxTokens,
      configuration: { baseURL: baseUrl },
      modelKwargs: { repetition_penalty: repetitionPenalty }
    });
  }

  async invoke(prompt: string, system?: string): Promise<string> {
    try {
      // Passing a bare string builds a single HumanMessage, which is what put
      // the personality in the user turn. Build the list so the character can
      // travel in the system role instead.
      const messages = system
        ? [new SystemMessage(system), new HumanMessage(prompt)]
        : [new HumanMessage(prompt)];

      const response = await this.model.invoke(messages);
      return response.text;
    } catch (error) {
      console.error('Error invoking the OpenAI compatible model:', error);
      throw new Error('Failed to communicate with the language model.');
    }
  }
}
