import { startEngineJob } from '@/src/core/worker-job';
import type { StableToken } from '@/src/core/tokenization';
import type { Scheme, SiteMode } from '@/src/core/types';
import { ENGINE_PORT } from '@/src/messages';

const CHUNK_CHARS = 256 * 1024;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== ENGINE_PORT || port.sender?.id !== chrome.runtime.id) return;
  let job: ReturnType<typeof startEngineJob> | undefined;
  let connected = true;
  port.onDisconnect.addListener(() => {
    connected = false;
    job?.cancel();
  });
  port.onMessage.addListener(
    async ({
      text,
      scheme,
      mode,
      stable,
    }: {
      text: string;
      scheme: Scheme;
      mode: SiteMode;
      stable?: StableToken[];
    }) => {
      if (job) return;
      try {
        const review = mode === 'preview';
        job = startEngineJob(text, scheme, false, review, stable);
        const result = await job.result;
        if (!connected) return;
        // Bound individual Chrome IPC messages even when matches outnumber input lines.
        const { hits, output, mapping, durationMs } = result;
        const ruleHitCounts: Record<string, number> = {};
        for (const hit of hits) {
          ruleHitCounts[hit.ruleId] = (ruleHitCounts[hit.ruleId] ?? 0) + 1;
        }
        const summary = { hits: [], hitCount: hits.length, durationMs, ruleHitCounts };
        const response = review
          ? result
          : mode === 'warn-only'
            ? { ...summary, output: '', mapping: {} }
            : { ...summary, hits: hits.filter((hit) => hit.stable), output, mapping };
        const payload = JSON.stringify(response);
        for (let offset = 0; offset < payload.length && connected; offset += CHUNK_CHARS) {
          const end = offset + CHUNK_CHARS;
          port.postMessage({ chunk: payload.slice(offset, end), done: end >= payload.length });
          if (end < payload.length && offset % (16 * CHUNK_CHARS) === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
        }
      } catch {
        if (connected) port.disconnect();
      }
    },
  );
});
