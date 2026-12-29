'use strict';

/**
 * Mask one-time secrets that appear in page addresses.
 * Applied on ingest (so new rows are stored masked) and on every read
 * (so older rows cannot leak a token through lists, filters, or search).
 */

const REDACTED = '[redacted]';

const SECRET_PREFIXES = [
  'reset-password',
  'reset_password',
  'resetpassword',
  'password-reset',
  'password_reset',
  'passwordreset',
  'forgot-password',
  'forgot_password',
  'recover-password',
  'recover_password',
  'set-password',
  'set_password',
  'new-password',
  'new_password',
  'change-password',
  'change_password',
  'verify-email',
  'verify_email',
  'verifyemail',
  'email-verify',
  'email_verify',
  'confirm-email',
  'confirm_email',
  'confirmemail',
  'email-confirm',
  'email_confirm',
  'email-confirmation',
  'email_confirmation',
  'email-verification',
  'email_verification',
  'activate-account',
  'activate_account',
  'account-activation',
  'account_activation',
  'magic-link',
  'magic_link',
  'magiclink',
  'invite',
  'invitation',
  'invites',
  'accept-invite',
  'accept_invite',
  'accept-invitation',
  'accept_invitation',
];

const SECRET_QUERY_KEYS = new Set([
  'token',
  'code',
  'key',
  'secret',
  'auth',
  'otp',
  'invite',
  'invitation',
  'access_token',
  'refresh_token',
  'reset_token',
  'resetToken',
  'verify_token',
  'verifyToken',
  'email_token',
  'magic',
  'magic_token',
  'magicToken',
]);

const ADDRESS_KEYS = new Set([
  'page',
  'path',
  'route',
  'location',
  'href',
  'url',
  'referrer',
  'referrer_url',
  'referrerUrl',
  'landing',
  'landing_page',
  'landingPage',
  'previous',
  'previousUrl',
  'previous_url',
  'previous_page',
  'previousPage',
  'document_url',
  'documentUrl',
  'document_location',
  'exit_page',
  'exitPage',
  'entry_page',
  'entryPage',
  'page_title',
  'pageTitle',
  'title',
  'label',
  'text',
  'name',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PREFIX_ALT = SECRET_PREFIXES.map(escapeRegex).join('|');
/** Known secret folders, then the following path segment. */
const SECRET_PATH_RE = new RegExp(
  `((?:^|[/?#]|%2F|%2f)(?:${PREFIX_ALT}))(/|%2F|%2f)([^/?#&]+)`,
  'gi',
);

function decodeOnce(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function looksLikeOrdinaryId(segment) {
  if (!segment) return true;
  if (segment === REDACTED) return true;
  if (/^\d+$/.test(segment)) return true;
  if (UUID_RE.test(segment)) return true;
  if (SLUG_RE.test(segment) && !/\d{8,}/.test(segment)) return true;
  if (/^[a-z0-9]{1,16}$/i.test(segment) && !/[A-Z]/.test(segment)) return true;
  return false;
}

function isJwtLike(segment) {
  const parts = String(segment || '').split('.');
  if (parts.length !== 3) return false;
  if (!parts.every((part) => part.length >= 8 && /^[A-Za-z0-9_-]+$/.test(part))) return false;
  return parts[0].startsWith('eyJ') || segment.length >= 40;
}

function isGenericSecretSegment(segment) {
  if (!segment || looksLikeOrdinaryId(segment)) return false;
  if (isJwtLike(segment)) return true;
  if (segment.length < 20) return false;
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return false;
  const hasLetter = /[A-Za-z]/.test(segment);
  const hasDigit = /\d/.test(segment);
  // Token-like: letters and digits together. Letter-only or digit-only ids stay readable.
  return hasLetter && hasDigit;
}

function maskQuery(search) {
  if (!search) return search;
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const parts = raw.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    const key = pair.slice(0, eq);
    const decodedKey = decodeOnce(key).toLowerCase();
    if (SECRET_QUERY_KEYS.has(decodedKey) || SECRET_QUERY_KEYS.has(key)) {
      return `${key}=${REDACTED}`;
    }
    const value = pair.slice(eq + 1);
    return `${key}=${maskAddress(value)}`;
  });
  return (search.startsWith('?') ? '?' : '') + parts.join('&');
}

function maskGenericSegments(value) {
  return String(value).replace(/(^|[/?#]|%2F|%2f)([^/?#&]+)/g, (all, sep, segment) => {
    const decoded = decodeOnce(segment);
    if (isGenericSecretSegment(decoded) || isGenericSecretSegment(segment)) {
      return `${sep}${REDACTED}`;
    }
    return all;
  });
}

function maskPlain(value) {
  let out = String(value).replace(SECRET_PATH_RE, `$1$2${REDACTED}`);
  const hashIndex = out.search(/#/);
  if (hashIndex >= 0) {
    const before = out.slice(0, hashIndex);
    let hash = out.slice(hashIndex);
    hash = hash.replace(SECRET_PATH_RE, `$1$2${REDACTED}`);
    hash = maskGenericSegments(hash);
    out = before + hash;
  }
  const qIndex = out.indexOf('?');
  if (qIndex >= 0) {
    const path = out.slice(0, qIndex);
    const rest = out.slice(qIndex);
    const hashAt = rest.indexOf('#');
    const query = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
    const hash = hashAt >= 0 ? rest.slice(hashAt) : '';
    out = maskGenericSegments(path) + maskQuery(query) + hash;
  } else {
    out = maskGenericSegments(out);
  }
  return out;
}

function maskAddress(value) {
  if (value == null) return value;
  if (typeof value !== 'string') return value;
  if (!value) return value;
  let current = maskPlain(value);
  const decoded = decodeOnce(value);
  if (decoded !== value) {
    const maskedDecoded = maskPlain(decoded);
    if (maskedDecoded !== decoded) current = maskedDecoded;
  }
  return current;
}

function maskDeep(value, keyHint = '') {
  if (value == null) return value;
  if (typeof value === 'string') {
    const addressKey = (ADDRESS_KEYS.has(keyHint) && keyHint !== 'name')
      || /url|path|page|href|route|referr|landing|location/i.test(keyHint);
    const looksLikeAddress = /^(?:https?:)?\/\//.test(value) || value.startsWith('/') || value.startsWith('#') || /%2F|%2f/.test(value);
    if (addressKey || looksLikeAddress || /(?:reset-password|verify-email|magic-link|confirm-email|password-reset|\/invite\/)/i.test(value)) {
      return maskAddress(value);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, keyHint));
  if (typeof value === 'object') {
    if (value instanceof Date) return value;
    const out = Array.isArray(value) ? [] : {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = maskDeep(child, key);
    }
    return out;
  }
  return value;
}

function maskEvent(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const masked = maskDeep(doc);
  if (typeof doc.page === 'string') masked.page = maskAddress(doc.page);
  if (masked.data && typeof masked.data === 'object') masked.data = maskDeep(masked.data);
  return masked;
}

function maskResponse(body) {
  return maskDeep(body);
}

function maskStringExpr(expr) {
  return {
    $cond: [
      { $eq: [{ $type: expr }, 'string'] },
      {
        $regexReplace: {
          input: {
            $regexReplace: {
              input: expr,
              regex: SECRET_PATH_RE.source,
              replacement: `$1$2${REDACTED}`,
              options: 'i',
            },
          },
          regex: '(^|[/?#]|%2F|%2f)(?=[A-Za-z0-9_-]{20,}(?:[/?#]|$))(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\\d)[A-Za-z0-9_-]+',
          replacement: `$1${REDACTED}`,
        },
      },
      expr,
    ],
  };
}

const PIPELINE_ADDRESS_FIELDS = [
  'page',
  'data.page',
  'data.path',
  'data.route',
  'data.location',
  'data.href',
  'data.url',
  'data.referrer',
  'data.referrer_url',
  'data.referrerUrl',
  'data.landing',
  'data.landing_page',
  'data.landingPage',
  'data.previous',
  'data.previousUrl',
  'data.previous_url',
  'data.document_url',
  'data.documentUrl',
  'data.exit_page',
  'data.exitPage',
  'data.page_title',
  'data.title',
  'data.attribution.referrer',
  'data.attribution.landing_page',
  'data.utm_attribution.landing_page',
];

function maskPipelineStages() {
  const fields = {};
  for (const path of PIPELINE_ADDRESS_FIELDS) {
    fields[path] = maskStringExpr(`$${path}`);
  }
  return [{ $addFields: fields }];
}

function safeLogValue(value) {
  if (value == null) return value;
  if (value instanceof Error) {
    return maskAddress(String(value.message || value.name || 'error'));
  }
  if (typeof value === 'string') {
    return maskAddress(value).replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]');
  }
  try {
    return maskAddress(JSON.stringify(value)).replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]');
  } catch {
    return '[unprintable]';
  }
}

module.exports = {
  REDACTED,
  SECRET_PREFIXES,
  maskAddress,
  maskDeep,
  maskEvent,
  maskResponse,
  maskPipelineStages,
  maskStringExpr,
  isGenericSecretSegment,
  safeLogValue,
};
