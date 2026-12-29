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
  'accept-invite',
  'accept_invite',
  'accept-invitation',
  'accept_invitation',
];

/** Invite folders mask only a following one-time code, not a slug or navigation id. */
const INVITE_PREFIXES = [
  'invite',
  'invitation',
  'invites',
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
const INVITE_ALT = INVITE_PREFIXES.map(escapeRegex).join('|');
/** Known secret folders, then the following path segment. */
const SECRET_PATH_RE = new RegExp(
  `((?:^|[/?#]|%2F|%2f)(?:${PREFIX_ALT}))(/|%2F|%2f)([^/?#&]+)`,
  'gi',
);
const INVITE_PATH_RE = new RegExp(
  `((?:^|[/?#]|%2F|%2f)(?:${INVITE_ALT}))(/|%2F|%2f)([^/?#&]+)`,
  'gi',
);

function decodeOnce(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function looksLikeNavigationId(segment) {
  const value = decodeOnce(String(segment || ''));
  if (!value || value === REDACTED) return true;
  if (/^\d+$/.test(value)) return true;
  if (UUID_RE.test(value)) return true;
  if (/^[0-9a-f]{24}$/i.test(value)) return true;
  if (SLUG_RE.test(value)) return true;
  if (/^[a-z0-9]+$/i.test(value) && !/[A-Z]/.test(value)) return true;
  return false;
}

function looksLikeInviteCode(segment) {
  const value = decodeOnce(String(segment || ''));
  if (!value || looksLikeNavigationId(value) || isRealJwt(value)) return false;
  if (value.length < 8) return false;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /\d/.test(value);
  // One-time invite codes are mixed-case tokens. Slugs, numeric ids, hex ids, and UUIDs stay.
  return hasUpper && hasDigit;
}

function isRealJwt(segment) {
  const parts = String(segment || '').split('.');
  if (parts.length !== 3) return false;
  if (!parts.every((part) => part.length >= 8 && /^[A-Za-z0-9_-]+$/.test(part))) return false;
  if (!parts[0].startsWith('eyJ')) return false;
  try {
    const padded = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const header = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return Boolean(header && typeof header === 'object' && typeof header.alg === 'string' && header.alg);
  } catch {
    return false;
  }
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

function maskInviteSegments(value) {
  return String(value).replace(INVITE_PATH_RE, (all, prefix, sep, segment) => {
    if (looksLikeInviteCode(segment) || looksLikeInviteCode(decodeOnce(segment))) {
      return `${prefix}${sep}${REDACTED}`;
    }
    return all;
  });
}

function maskJwtSegments(value) {
  return String(value).replace(/(^|[/?#]|%2F|%2f)([^/?#&]+)/g, (all, sep, segment) => {
    const decoded = decodeOnce(segment);
    if (isRealJwt(decoded) || isRealJwt(segment)) {
      return `${sep}${REDACTED}`;
    }
    return all;
  });
}

function maskPlain(value) {
  let out = String(value).replace(SECRET_PATH_RE, `$1$2${REDACTED}`);
  out = maskInviteSegments(out);
  const hashIndex = out.search(/#/);
  if (hashIndex >= 0) {
    const before = out.slice(0, hashIndex);
    let hash = out.slice(hashIndex);
    hash = hash.replace(SECRET_PATH_RE, `$1$2${REDACTED}`);
    hash = maskInviteSegments(hash);
    hash = maskJwtSegments(hash);
    out = before + hash;
  }
  const qIndex = out.indexOf('?');
  if (qIndex >= 0) {
    const path = out.slice(0, qIndex);
    const rest = out.slice(qIndex);
    const hashAt = rest.indexOf('#');
    const query = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
    const hash = hashAt >= 0 ? rest.slice(hashAt) : '';
    out = maskJwtSegments(path) + maskQuery(query) + hash;
  } else {
    out = maskJwtSegments(out);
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

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value instanceof Date) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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
  // Leave ObjectId, Long, Decimal128, Binary, Date, and other BSON values intact.
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = maskDeep(child, key);
  }
  return out;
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

function mergeCountRows(rows, key) {
  const map = new Map();
  for (const row of rows || []) {
    const label = maskAddress(String(row[key] ?? ''));
    if (!label) continue;
    const prev = map.get(label) || { ...row, [key]: label, count: 0 };
    prev.count += Number(row.count) || 0;
    map.set(label, prev);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || String(a[key]).localeCompare(String(b[key])));
}

function mergeTopPageRows(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const path = maskAddress(String(row._id || '/')) || '/';
    const prev = map.get(path);
    if (!prev) {
      map.set(path, {
        ...row,
        _id: path,
        tt: typeof row.tt === 'string' ? maskAddress(row.tt) : row.tt,
      });
      continue;
    }
    prev.views += row.views || 0;
    prev.scrollSum += row.scrollSum || 0;
    prev.scrollN += row.scrollN || 0;
    prev.timeSum += row.timeSum || 0;
    prev.timeN += row.timeN || 0;
    if (row.tt && (!prev.tt || String(row.tt) > String(prev.tt))) prev.tt = maskAddress(String(row.tt));
  }
  return [...map.values()].sort((a, b) => b.views - a.views || String(a._id).localeCompare(String(b._id)));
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
  INVITE_PREFIXES,
  maskAddress,
  maskDeep,
  maskEvent,
  maskResponse,
  isPlainObject,
  mergeCountRows,
  mergeTopPageRows,
  safeLogValue,
};
