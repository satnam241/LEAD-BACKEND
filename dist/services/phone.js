"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizePhone = normalizePhone;
exports.extractStrictPhoneFromValue = extractStrictPhoneFromValue;
const PHONE_PREFIX_REGEX = /^(?:https?:\/\/(?:api\.whatsapp\.com\/send\?phone=|wa\.me\/)|wa\.me\/|whatsapp:|wa:|tel:|phone:|mob:|mobile:|call:|ph:|p:)\s*/i;
const NON_PHONE_VALUE_REGEX = /(?:@|https?:\/\/|₹|\$|€|£|\b(?:lakh|lakhs|lac|lacs|cr|crore|crores|inr|rs\.?|sqft|sq\.?\s*ft|sq\.?\s*yd|yard|gaj|bhk)\b)/i;
const ISO_DATE_PREFIX_REGEX = /^\d{4}[-/]\d{2}[-/]\d{2}(?:\D|$)/;
const DMY_DATE_REGEX = /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}(?:\s|$)/;
function normalizePhone(input) {
    if (!input)
        return null;
    let s = input.toString().trim();
    if (!s)
        return null;
    // Strip common Facebook/WhatsApp prefixes (e.g. "p:+919876543210", "wa.me/91...")
    s = s.replace(PHONE_PREFIX_REGEX, "").trim();
    // If text still contains letters (e.g. "Call me on 98765-43210"), extract phone-like substring
    if (/[a-zA-Z]/.test(s)) {
        const match = s.match(/(?:\+?\d[\d\s().-]{8,18}\d)/);
        if (!match)
            return null;
        s = match[0];
    }
    // Keep only optional leading "+" and digits
    const hasPlus = s.trimStart().startsWith("+");
    let digits = s.replace(/\D/g, "");
    if (!digits)
        return null;
    // Convert international "00" prefix to "+"
    if (!hasPlus && digits.startsWith("00") && digits.length >= 12 && digits.length <= 17) {
        digits = digits.slice(2);
        return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
    }
    // Remove single leading trunk 0 for local numbers (e.g. 09876543210 -> 9876543210)
    if (!hasPlus && digits.startsWith("0") && digits.length === 11) {
        digits = digits.slice(1);
    }
    // Validate digit count (E.164 max is 15 digits)
    if (digits.length < 10 || digits.length > 15)
        return null;
    if (hasPlus) {
        return `+${digits}`;
    }
    // If no country code and 10 digits -> assume India (+91)
    if (digits.length === 10) {
        return `+91${digits}`;
    }
    return `+${digits}`;
}
/**
 * Stricter phone detection for unlabeled / unknown form fields.
 * Prevents budgets, dates, timestamps, or Facebook IDs from being misidentified as phone numbers.
 */
function extractStrictPhoneFromValue(input) {
    if (!input)
        return null;
    const raw = input.toString().trim();
    if (!raw || raw.length > 80)
        return null;
    if (NON_PHONE_VALUE_REGEX.test(raw))
        return null;
    if (ISO_DATE_PREFIX_REGEX.test(raw) || DMY_DATE_REGEX.test(raw))
        return null;
    const cleaned = raw.replace(PHONE_PREFIX_REGEX, "").trim();
    // Direct phone-like string (only digits, +, spaces, dashes, dots, parens)
    if (/^[+\d\s().-]+$/.test(cleaned)) {
        const hasPlus = cleaned.startsWith("+");
        const digits = cleaned.replace(/\D/g, "");
        // Reject all-same-digit placeholders like 0000000000 or 9999999999
        if (/^(\d)\1+$/.test(digits))
            return null;
        if (hasPlus || cleaned.startsWith("00")) {
            return normalizePhone(cleaned);
        }
        // Indian 10-digit mobile (starts with 6-9) or with leading 0 / 91
        if (/^[6-9]\d{9}$/.test(digits))
            return `+91${digits}`;
        if (/^0[6-9]\d{9}$/.test(digits))
            return `+91${digits.slice(1)}`;
        if (/^91[6-9]\d{9}$/.test(digits))
            return `+${digits}`;
        return null;
    }
    // Embedded phone inside mixed text (e.g. "Rahul Sharma 9876543210" or "Call +91 98765-43210")
    const embeddedMatch = cleaned.match(/(?:(?:\+\d{1,3}[\s.-]?)|(?<!\d)91[\s.-]?|(?<!\d)0)?(?<!\d)[6-9]\d{4}[\s.-]?\d{5}(?!\d)|\+\d{1,3}[\s.-]?\(?\d{2,5}\)?[\s.-]?\d{3,5}[\s.-]?\d{3,5}(?!\d)/);
    if (!embeddedMatch)
        return null;
    const normalized = normalizePhone(embeddedMatch[0]);
    if (!normalized)
        return null;
    const digits = normalized.replace(/\D/g, "");
    if (/^(\d)\1+$/.test(digits))
        return null;
    return normalized;
}
//# sourceMappingURL=phone.js.map