import { desensitize, testRule } from './engine';
import { createTokenAllocator, type StableToken } from './tokenization';
import type { Scheme } from './types';

self.onmessage = ({
  data,
}: MessageEvent<{
  text: string;
  scheme: Scheme;
  validate: boolean;
  review: boolean;
  stable?: StableToken[];
}>) => {
  try {
    const { text, scheme, validate, review, stable } = data;
    const result =
      validate && scheme.rules[0]
        ? testRule(text, scheme.rules[0])
        : desensitize(text, scheme, true, review, stable && createTokenAllocator(text, stable));
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : 'engine-error' });
  }
};
