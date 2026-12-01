import { expect, it, vi } from 'vitest';
import { startEngineJob } from '../src/core/worker-job';
import type { Scheme } from '../src/core/types';

const workers = vi.hoisted(() => ({
  post: vi.fn(),
  terminate: vi.fn(),
  lateReply: vi.fn(),
}));

vi.mock('../src/core/engine.worker?worker', () => ({
  default: class {
    onmessage?: (event: unknown) => void;
    postMessage(message: unknown) {
      workers.post(message);
      workers.lateReply.mockImplementation(() => this.onmessage?.({ data: { result: {} } }));
    }
    terminate() {
      workers.terminate();
    }
  },
}));

it('cancels a stable-token Worker job before a late result can be accepted', async () => {
  const scheme: Scheme = {
    id: 'scheme',
    name: 'scheme',
    enabled: true,
    isDefault: true,
    rules: [],
    createdAt: 0,
    updatedAt: 0,
  };
  const stable = [
    {
      ruleId: 'one',
      original: 'demo@example.com',
      token: '{{VSP_EMAIL_' + '0'.repeat(32) + '}}',
    },
  ];
  const job = startEngineJob('demo@example.com', scheme, false, true, stable);
  expect(workers.post).toHaveBeenCalledWith(expect.objectContaining({ review: true, stable }));
  job.cancel();
  workers.lateReply();
  await expect(job.result).rejects.toThrow('engine-cancelled');
  expect(workers.terminate).toHaveBeenCalledOnce();
});
