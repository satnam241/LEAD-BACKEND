"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTrainingWorker = startTrainingWorker;
const queueRegistry_1 = require("../queues/queueRegistry");
const automatedLlmTrainingService_1 = require("../services/automatedLlmTrainingService");
function startTrainingWorker() {
    return (0, queueRegistry_1.createRegisteredWorker)(queueRegistry_1.QUEUE_NAMES.TRAINING, async () => {
        return (0, automatedLlmTrainingService_1.syncTrainingToSharesampatti)();
    }, {
        concurrency: 1,
    });
}
//# sourceMappingURL=training.worker.js.map