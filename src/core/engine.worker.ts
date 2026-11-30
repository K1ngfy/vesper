import { desensitize, testRule } from './engine';
import type { Scheme } from './types';

self.onmessage = ({
  data,
}: MessageEvent<{ text: string; scheme: Scheme; validate: boolean; review: boolean }>) => {
  try {
    const { text, scheme, validate, review } = data;
    const result =
      validate && scheme.rules[0]
        ? testRule(text, scheme.rules[0])
        : desensitize(text, scheme, true, review);
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : 'engine-error' });
  }
};
