import { createRegisteredWorker, QUEUE_NAMES } from '../queues/queueRegistry';
import { syncTrainingToSharesampatti } from '../services/automatedLlmTrainingService';

export function startTrainingWorker() {
  return createRegisteredWorker<Record<string, never>>(
    QUEUE_NAMES.TRAINING,
    async () => {
      return syncTrainingToSharesampatti();
    },
    {
      concurrency: 1,
    }
  );
}
