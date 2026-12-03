"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = require("mongoose");
const answerSchema = new mongoose_1.Schema({
    step: { type: String, required: true },
    optionId: { type: String, required: true },
    optionTitle: { type: String, required: true },
    answeredAt: { type: Date, default: Date.now },
}, { _id: false });
const conversationStateSchema = new mongoose_1.Schema({
    tenantId: { type: mongoose_1.Schema.Types.ObjectId, ref: "Tenant", default: null, index: true },
    leadId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Lead', required: true },
    phone: { type: String, required: true, index: true },
    whatsappLid: { type: String, default: null, index: true },
    currentStep: { type: String, required: true },
    answers: [answerSchema],
    attemptCount: { type: Number, default: 0 },
    deliveryStatus: {
        type: String,
        enum: ['sent', 'delivered', 'read', 'replied'],
        default: 'sent',
    },
    lastMessageFromUser: { type: String, default: null },
    lastMessageAt: { type: Date, default: null },
    activeProjectId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    pendingProjectSwitchId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Project', default: null },
    preferredLanguage: {
        type: String,
        enum: ['english', 'hinglish', 'hindi'],
        default: null,
    },
    aiPaused: { type: Boolean, default: false },
    needsAgent: { type: Boolean, default: false },
    lastHandoffAt: { type: Date, default: null },
    startedAt: { type: Date, default: Date.now },
    completedAt: Date,
    lastActiveAt: { type: Date, default: Date.now },
}, { timestamps: true });
exports.default = (0, mongoose_1.model)('ConversationState', conversationStateSchema);
//# sourceMappingURL=conversationState.model.js.map