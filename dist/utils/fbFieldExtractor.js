"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeFieldKey = sanitizeFieldKey;
exports.extractLeadFields = extractLeadFields;
const phone_1 = require("../services/phone");
const META_TOP_LEVEL_KEYS = new Set([
    'id',
    'created_time',
    'ad_id',
    'ad_name',
    'adset_id',
    'adset_name',
    'campaign_id',
    'campaign_name',
    'form_id',
    'form_name',
    'page_id',
    'is_organic',
    'platform',
    'field_data',
    'partner_name',
    'retailer_item_id',
    'custom_disclaimer_responses',
    'extractedmessage',
    'extrafields',
    'rawdata',
    '__v',
    '_id',
]);
const EMAIL_VALUE_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const URL_VALUE_REGEX = /^(?:https?:\/\/|www\.)/i;
const BOOLEAN_VALUES = new Set(['true', 'false', 'yes', 'no', 'haan', 'nahi', 'na', 'n/a', 'none', 'null', 'ok']);
const PHONE_KEY_INCLUDE = [
    'phone',
    'mobile',
    'mob',
    'whatsapp',
    'wa_no',
    'wa_num',
    'wa_number',
    'contact_no',
    'contact_num',
    'contact_number',
    'call_no',
    'call_number',
    'ph_no',
    'ph_num',
    'tel',
    'telephone',
    'cell',
    'number',
    'num',
    'kontakt',
    'फोन',
    'मोबाइल',
    'व्हाट्सएप',
    'व्हाट्सऐप',
    'नंबर',
    'संपर्क',
];
const PHONE_KEY_EXCLUDE = [
    'verified',
    'verify',
    'otp',
    'budget',
    'price',
    'cost',
    'amount',
    'loan',
    'pincode',
    'pin_code',
    'zip',
    'postal',
    'age',
    'year',
    'flat',
    'plot',
    'unit',
    'floor',
    'member',
    'family',
    'room',
    'bhk',
    'size',
    'area',
    'sqft',
    'sq_ft',
    'sq_yd',
    'ad_id',
    'form_id',
    'campaign_id',
    'lead_id',
    'time',
    'slot',
    'date',
    'schedule',
    'when',
    'prefer',
    'best_time',
];
const NAME_KEY_EXCLUDE = [
    'company',
    'business',
    'firm',
    'org',
    'organization',
    'brand',
    'project',
    'property',
    'society',
    'tower',
    'building',
    'site',
    'form',
    'campaign',
    'adset',
    'ad_name',
    'page',
    'city',
    'town',
    'village',
    'state',
    'district',
    'country',
    'area',
    'location',
    'address',
    'locality',
    'sector',
    'road',
    'street',
    'colony',
    'username',
    'user_name',
    'file',
    'domain',
    'product',
    'service',
    'bank',
    'employer',
    'school',
    'college',
    'referral',
    'referrer',
    'reference',
    'partner',
    'broker',
    'agent',
    'channel',
    'source',
    'father',
    'mother',
    'spouse',
    'nominee',
    'guardian',
    'verified',
];
const HIGH_PRIORITY_NAME_KEYS = new Set([
    'full_name',
    'fullname',
    'your_name',
    'your_full_name',
    'customer_name',
    'client_name',
    'lead_name',
    'contact_name',
    'buyer_name',
    'applicant_name',
    'person_name',
    'apka_naam',
    'aapka_naam',
    'mera_naam',
    'naam',
    'name',
    'आपका_नाम',
    'पूरा_नाम',
    'नाम',
    'ग्राहक_का_नाम',
]);
const FIRST_NAME_KEYS = new Set(['first_name', 'firstname', 'fname', 'given_name', 'पहला_नाम']);
const LAST_NAME_KEYS = new Set(['last_name', 'lastname', 'lname', 'surname', 'family_name', 'उपनाम']);
const EMAIL_KEY_INCLUDE = ['email', 'e_mail', 'mail_id', 'mail', 'ईमेल'];
const EMAIL_KEY_EXCLUDE = ['verified', 'verify', 'opt_in', 'optin', 'consent'];
const BUDGET_KEY_INCLUDE = ['budget', 'price', 'investment', 'invest', 'range', 'spend', 'cost', 'बजट', 'निवेश', 'कीमत'];
const TIMELINE_KEY_INCLUDE = [
    'planning',
    'purchase',
    'timeline',
    'timeframe',
    'possession',
    'buy_time',
    'horizon',
    'when_are_you',
    'kab',
    'कब',
];
const MESSAGE_KEY_INCLUDE = [
    'message',
    'description',
    'query',
    'requirement',
    'comment',
    'details',
    'note',
    'feedback',
    'question',
    'remark',
    'संदेश',
    'विवरण',
    'जानकारी',
];
const NON_NAME_VALUE_WORDS = new Set([
    'budget',
    'lakh',
    'lakhs',
    'lac',
    'lacs',
    'crore',
    'crores',
    'inr',
    'rs',
    'bhk',
    'sqft',
    'sq',
    'ft',
    'yd',
    'yard',
    'gaj',
    'plot',
    'plots',
    'villa',
    'flat',
    'flats',
    'apartment',
    'house',
    'home',
    'commercial',
    'residential',
    'shop',
    'office',
    'property',
    'properties',
    'investment',
    'invest',
    'immediately',
    'immediate',
    'month',
    'months',
    'week',
    'weeks',
    'day',
    'days',
    'year',
    'years',
    'asap',
    'today',
    'tomorrow',
    'later',
    'soon',
    'now',
    'exploring',
    'interested',
    'callback',
    'call',
    'back',
    'site',
    'visit',
    'morning',
    'evening',
    'afternoon',
    'night',
    'hindi',
    'english',
    'male',
    'female',
    'other',
    'salaried',
    'business',
    'self',
    'employed',
    'student',
    'retired',
    'buy',
    'rent',
    'sell',
    'lease',
    'delhi',
    'noida',
    'gurgaon',
    'gurugram',
    'mumbai',
    'pune',
    'bangalore',
    'bengaluru',
    'hyderabad',
    'chennai',
    'kolkata',
    'jaipur',
    'lucknow',
    'indore',
    'bhopal',
    'ahmedabad',
    'surat',
    'chandigarh',
    'faridabad',
    'ghaziabad',
    'agra',
    'kanpur',
    'patna',
    'india',
    'up',
    'mp',
    'hr',
    'rj',
    'dl',
]);
/**
 * Unicode-safe key sanitizer so Hindi/regional/custom Facebook question names
 * never collapse into identical "_____" keys and overwrite each other.
 */
function sanitizeFieldKey(rawName, fallbackIndex = 0) {
    const raw = (rawName || '').toString().trim();
    if (!raw)
        return `field_${fallbackIndex + 1}`;
    const cleaned = raw
        .normalize('NFC')
        .replace(/[^\p{L}\p{M}\p{N}_]+/gu, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toLowerCase();
    // If label was punctuation/emoji-only (e.g. "📞"), keep trimmed raw label instead of losing it
    return cleaned || raw;
}
function makeUniqueKey(baseKey, target) {
    if (!Object.prototype.hasOwnProperty.call(target, baseKey))
        return baseKey;
    let i = 2;
    while (Object.prototype.hasOwnProperty.call(target, `${baseKey}_${i}`)) {
        i++;
    }
    return `${baseKey}_${i}`;
}
function stringifyFieldValue(rawValue) {
    if (rawValue === null || rawValue === undefined)
        return '';
    if (Array.isArray(rawValue)) {
        return rawValue
            .map((item) => stringifyFieldValue(item))
            .filter((s) => s.length > 0)
            .join(', ');
    }
    if (typeof rawValue === 'object') {
        try {
            return JSON.stringify(rawValue);
        }
        catch {
            return String(rawValue);
        }
    }
    return String(rawValue).trim();
}
function hasAnyToken(haystack, tokens) {
    return tokens.some((t) => haystack.includes(t));
}
function matchesWordOrSubstring(key, token) {
    if (/[^\x00-\x7F]/.test(token)) {
        return key.includes(token);
    }
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|_)${escaped}(?:_|$)`).test(key);
}
function isPhoneKey(entry) {
    const k = entry.key;
    if (hasAnyToken(k, PHONE_KEY_EXCLUDE))
        return false;
    if (k.includes('phone') || k.includes('mobile') || k.includes('whatsapp') || k.includes('contact_no') || k.includes('contact_num')) {
        return true;
    }
    return PHONE_KEY_INCLUDE.some((t) => matchesWordOrSubstring(k, t));
}
function isContactFallbackKey(entry) {
    const k = entry.key;
    if (hasAnyToken(k, PHONE_KEY_EXCLUDE))
        return false;
    return k === 'contact' || k.includes('call_me') || k.includes('reach_me');
}
function isExcludedNameKey(key) {
    return NAME_KEY_EXCLUDE.some((t) => matchesWordOrSubstring(key, t) || (t.length >= 6 && key.includes(t)));
}
function isEmailKey(key) {
    if (hasAnyToken(key, EMAIL_KEY_EXCLUDE))
        return false;
    return EMAIL_KEY_INCLUDE.some((t) => key.includes(t));
}
function isPhoneVerifiedKey(key) {
    return key === 'phone_number_verified' || key === 'phone_verified' || (key.includes('phone') && key.includes('verif'));
}
function isLikelyNameValue(val) {
    if (!val)
        return false;
    const trimmed = val.trim();
    if (trimmed.length < 2 || trimmed.length > 50)
        return false;
    if (BOOLEAN_VALUES.has(trimmed.toLowerCase()))
        return false;
    if (EMAIL_VALUE_REGEX.test(trimmed) || URL_VALUE_REGEX.test(trimmed))
        return false;
    if (/\d/.test(trimmed))
        return false;
    // Must look like letters/marks + simple name punctuation only
    if (!/^[\p{L}\p{M}][\p{L}\p{M}\s.'-]{1,48}$/u.test(trimmed))
        return false;
    const words = trimmed
        .toLowerCase()
        .split(/[\s._-]+/)
        .filter(Boolean);
    if (words.length < 1 || words.length > 4)
        return false;
    if (words.some((w) => NON_NAME_VALUE_WORDS.has(w)))
        return false;
    return true;
}
function scoreNameCandidate(val) {
    const words = val.trim().split(/\s+/).filter(Boolean);
    let score = 0;
    if (words.length >= 2 && words.length <= 3)
        score += 3;
    else if (words.length === 1)
        score += 1;
    if (val.length >= 4 && val.length <= 30)
        score += 2;
    // Slight bonus if capitalized like a human name ("Rahul Sharma")
    if (/^[A-Z][\p{L}]+(?:\s+[A-Z][\p{L}]+)*$/u.test(val.trim()))
        score += 2;
    return score;
}
function cleanEmailFromValue(val) {
    const match = val.match(EMAIL_VALUE_REGEX);
    return match ? match[0].toLowerCase() : null;
}
function stripPhoneAndEmail(val, phone, email) {
    let s = val;
    if (email) {
        s = s.replace(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
    }
    if (phone) {
        const digits = phone.replace(/\D/g, '');
        const last10 = digits.slice(-10);
        if (last10.length === 10) {
            s = s.replace(new RegExp(`(?:\\+?\\d{1,3}[\\s.-]?)?${last10.split('').join('[\\s.-]?')}`, 'g'), ' ');
        }
    }
    return s.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
}
/**
 * Schema-agnostic extractor for Facebook Lead Ads payloads and arbitrary lead imports.
 * Guarantees every field is preserved in `extraFields` regardless of question name/language,
 * while smartly identifying `fullName`, `phone`, `email`, `budget`, `timeline`, and `message`
 * using key heuristics + value-based fallbacks.
 */
function extractLeadFields(rawData, options) {
    const extraFields = {};
    const entries = [];
    if (!rawData || typeof rawData !== 'object') {
        return {
            fullName: null,
            email: null,
            phone: null,
            phoneVerified: false,
            whatIsYourBudget: null,
            whenAreYouPlanningToPurchase: null,
            message: null,
            extraFields,
        };
    }
    // 1. Extract Facebook field_data array (if present)
    if (Array.isArray(rawData.field_data)) {
        rawData.field_data.forEach((f, idx) => {
            if (!f || typeof f !== 'object')
                return;
            const rawKey = (f.name ?? f.key ?? f.label ?? '').toString().trim();
            const baseKey = sanitizeFieldKey(rawKey, idx);
            const uniqueKey = makeUniqueKey(baseKey, extraFields);
            const value = stringifyFieldValue(f.values !== undefined ? f.values : f.value);
            extraFields[uniqueKey] = value;
            entries.push({
                rawKey,
                key: uniqueKey,
                value,
                fromFieldData: true,
            });
        });
    }
    // 2. Optionally include arbitrary top-level fields (for manual/API/CSV imports)
    if (options?.includeTopLevel) {
        Object.entries(rawData).forEach(([rawKey, rawVal], idx) => {
            const lowered = rawKey.toLowerCase().trim();
            if (META_TOP_LEVEL_KEYS.has(lowered))
                return;
            if (rawVal === null || rawVal === undefined)
                return;
            const value = stringifyFieldValue(rawVal);
            if (!value)
                return;
            const baseKey = sanitizeFieldKey(rawKey, idx);
            // Avoid duplicating already-extracted field_data keys with identical value
            if (Object.prototype.hasOwnProperty.call(extraFields, baseKey) && extraFields[baseKey] === value) {
                return;
            }
            const uniqueKey = makeUniqueKey(baseKey, extraFields);
            extraFields[uniqueKey] = value;
            entries.push({
                rawKey,
                key: uniqueKey,
                value,
                fromFieldData: false,
            });
        });
    }
    // 3. Extract phoneVerified flag (and never treat it as phone/name/message)
    let phoneVerified = false;
    const verifiedEntryKeys = new Set();
    for (const e of entries) {
        if (isPhoneVerifiedKey(e.key)) {
            verifiedEntryKeys.add(e.key);
            if (e.value.toLowerCase() === 'true' || e.value === '1') {
                phoneVerified = true;
            }
        }
    }
    const usableEntries = entries.filter((e) => e.value.length > 0 && !verifiedEntryKeys.has(e.key));
    // Track which keys were consumed for structured columns so fallback detectors don't collide
    const usedForEmail = new Set();
    const usedForPhone = new Set();
    const usedForBudgetOrTimeline = new Set();
    const usedForName = new Set();
    // 4. Email detection (Layer 1: key -> Layer 2: value regex)
    let email = null;
    for (const e of usableEntries) {
        if (isEmailKey(e.key)) {
            const parsed = cleanEmailFromValue(e.value);
            if (parsed) {
                email = parsed;
                usedForEmail.add(e.key);
                break;
            }
        }
    }
    if (!email) {
        for (const e of usableEntries) {
            const parsed = cleanEmailFromValue(e.value);
            if (parsed) {
                email = parsed;
                usedForEmail.add(e.key);
                break;
            }
        }
    }
    // 5. Budget & Timeline detection (run before name fallback so their values don't become fullName)
    let whatIsYourBudget = null;
    let whenAreYouPlanningToPurchase = null;
    for (const e of usableEntries) {
        if (usedForEmail.has(e.key))
            continue;
        if (!whatIsYourBudget && hasAnyToken(e.key, BUDGET_KEY_INCLUDE)) {
            whatIsYourBudget = e.value;
            usedForBudgetOrTimeline.add(e.key);
        }
        else if (!whenAreYouPlanningToPurchase && hasAnyToken(e.key, TIMELINE_KEY_INCLUDE)) {
            whenAreYouPlanningToPurchase = e.value;
            usedForBudgetOrTimeline.add(e.key);
        }
    }
    // 6. Phone detection (Layer 1: phone keys -> Layer 1b: contact keys -> Layer 2: value-based scan)
    let phone = null;
    for (const e of usableEntries) {
        if (usedForEmail.has(e.key) || usedForBudgetOrTimeline.has(e.key))
            continue;
        if (isPhoneKey(e)) {
            const normalized = (0, phone_1.normalizePhone)(e.value);
            if (normalized) {
                phone = normalized;
                usedForPhone.add(e.key);
                break;
            }
        }
    }
    if (!phone) {
        for (const e of usableEntries) {
            if (usedForEmail.has(e.key) || usedForBudgetOrTimeline.has(e.key))
                continue;
            if (isContactFallbackKey(e)) {
                const normalized = (0, phone_1.normalizePhone)(e.value) || (0, phone_1.extractStrictPhoneFromValue)(e.value);
                if (normalized) {
                    phone = normalized;
                    usedForPhone.add(e.key);
                    break;
                }
            }
        }
    }
    if (!phone) {
        // Value-based fallback for completely unknown field names (e.g. q1, field_abc, hindi labels)
        for (const e of usableEntries) {
            if (usedForEmail.has(e.key) || usedForBudgetOrTimeline.has(e.key))
                continue;
            const detected = (0, phone_1.extractStrictPhoneFromValue)(e.value);
            if (detected) {
                phone = detected;
                usedForPhone.add(e.key);
                break;
            }
        }
    }
    // 7. Full Name detection (Layer 1A: high-priority -> 1B: first+last -> 1C: generic name key -> Layer 2: value fallback)
    let fullName = null;
    // 1A: High-priority exact or contained full-name key
    for (const e of usableEntries) {
        if (usedForEmail.has(e.key) || usedForPhone.has(e.key) || usedForBudgetOrTimeline.has(e.key))
            continue;
        if (isExcludedNameKey(e.key))
            continue;
        if (BOOLEAN_VALUES.has(e.value.toLowerCase()))
            continue;
        if (EMAIL_VALUE_REGEX.test(e.value) || URL_VALUE_REGEX.test(e.value))
            continue;
        if ((0, phone_1.extractStrictPhoneFromValue)(e.value) && e.value.replace(/\D/g, '').length >= 10)
            continue;
        const isSpecificFullNameKey = Array.from(HIGH_PRIORITY_NAME_KEYS).some((nk) => nk !== 'name' && nk !== 'naam' && nk !== 'नाम' && e.key.includes(nk));
        if (HIGH_PRIORITY_NAME_KEYS.has(e.key) || isSpecificFullNameKey) {
            fullName = e.value;
            usedForName.add(e.key);
            break;
        }
    }
    // 1B: Combine first_name + last_name
    if (!fullName) {
        const firstEntry = usableEntries.find((e) => !usedForEmail.has(e.key) &&
            !usedForPhone.has(e.key) &&
            !isExcludedNameKey(e.key) &&
            (FIRST_NAME_KEYS.has(e.key) || e.key.includes('first_name') || e.key.includes('given_name')));
        const lastEntry = usableEntries.find((e) => !usedForEmail.has(e.key) &&
            !usedForPhone.has(e.key) &&
            !isExcludedNameKey(e.key) &&
            (LAST_NAME_KEYS.has(e.key) || e.key.includes('last_name') || e.key.includes('surname')));
        const parts = [firstEntry?.value, lastEntry?.value].filter(Boolean);
        if (parts.length > 0) {
            fullName = parts.join(' ').trim();
            if (firstEntry)
                usedForName.add(firstEntry.key);
            if (lastEntry)
                usedForName.add(lastEntry.key);
        }
    }
    // 1C: Generic word-boundary `name` key (not excluded)
    if (!fullName) {
        for (const e of usableEntries) {
            if (usedForEmail.has(e.key) || usedForPhone.has(e.key) || usedForBudgetOrTimeline.has(e.key))
                continue;
            if (isExcludedNameKey(e.key))
                continue;
            if (matchesWordOrSubstring(e.key, 'name') || matchesWordOrSubstring(e.key, 'naam') || e.key.includes('नाम')) {
                if (BOOLEAN_VALUES.has(e.value.toLowerCase()))
                    continue;
                if (EMAIL_VALUE_REGEX.test(e.value) || URL_VALUE_REGEX.test(e.value))
                    continue;
                if (/^\+?\d[\d\s().-]{7,}$/.test(e.value))
                    continue;
                fullName = e.value;
                usedForName.add(e.key);
                break;
            }
        }
    }
    // 2: Value-based fallback for completely unknown/renamed field keys
    if (!fullName) {
        const candidates = [];
        for (const e of usableEntries) {
            if (usedForEmail.has(e.key) || usedForPhone.has(e.key) || usedForBudgetOrTimeline.has(e.key))
                continue;
            if (isExcludedNameKey(e.key))
                continue;
            if (hasAnyToken(e.key, MESSAGE_KEY_INCLUDE))
                continue;
            if (isLikelyNameValue(e.value)) {
                candidates.push({ entry: e, score: scoreNameCandidate(e.value) });
            }
        }
        if (candidates.length > 0) {
            candidates.sort((a, b) => b.score - a.score);
            fullName = candidates[0].entry.value;
            usedForName.add(candidates[0].entry.key);
        }
    }
    // 2B: Last-resort check if name and phone were typed inside the SAME field (e.g. "Rahul Sharma 9876543210")
    if (!fullName && phone) {
        for (const e of usableEntries) {
            if (!usedForPhone.has(e.key))
                continue;
            const leftover = stripPhoneAndEmail(e.value, phone, email);
            if (leftover && isLikelyNameValue(leftover)) {
                fullName = leftover;
                break;
            }
        }
    }
    // 8. Message detection (never accidentally grabs phone/email/name/boolean)
    let message = null;
    for (const e of usableEntries) {
        if (usedForEmail.has(e.key) || usedForPhone.has(e.key) || usedForName.has(e.key))
            continue;
        if (hasAnyToken(e.key, MESSAGE_KEY_INCLUDE)) {
            message = e.value;
            break;
        }
    }
    if (!message) {
        const fallbackCandidates = usableEntries
            .filter((e) => {
            if (usedForEmail.has(e.key) ||
                usedForPhone.has(e.key) ||
                usedForName.has(e.key) ||
                usedForBudgetOrTimeline.has(e.key)) {
                return false;
            }
            if (BOOLEAN_VALUES.has(e.value.toLowerCase()))
                return false;
            if (e.value === fullName || e.value === email || e.value === phone)
                return false;
            if (EMAIL_VALUE_REGEX.test(e.value))
                return false;
            if ((0, phone_1.extractStrictPhoneFromValue)(e.value) && e.value.replace(/\D/g, '').length >= 10)
                return false;
            return e.value.length > 10;
        })
            .sort((a, b) => b.value.length - a.value.length);
        if (fallbackCandidates.length > 0) {
            message = fallbackCandidates[0].value;
        }
    }
    return {
        fullName: fullName || null,
        email,
        phone,
        phoneVerified,
        whatIsYourBudget,
        whenAreYouPlanningToPurchase,
        message,
        extraFields,
    };
}
//# sourceMappingURL=fbFieldExtractor.js.map