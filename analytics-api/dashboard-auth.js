'use strict';

/**
 * Dashboard login check for routes that return raw events or visitor identity.
 * Matches App Engine verifyDashboardAuth / verify-token:
 *   Authorization: Bearer <HS256 JWT signed with JWT_SECRET>
 *   payload.userId or payload._id
 *   users.role === 'owner' may read any key; others must own the api_keys row.
 * Fails closed when JWT_SECRET is missing or the token is absent/invalid/expired.
 */

const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');

const TOKEN_INVALID = 'TOKEN_INVALID';

function jwtSecret() {
  return String(process.env.JWT_SECRET || '').trim();
}

function sameIdVariant(left, right) {
  const leftIsObjectId = left instanceof ObjectId;
  const rightIsObjectId = right instanceof ObjectId;
  if (leftIsObjectId !== rightIsObjectId) return false;
  return String(left) === String(right);
}

function idVariants(id) {
  if (id == null || id === '') return [];
  const values = [];
  const add = (value) => {
    if (!values.some((existing) => sameIdVariant(existing, value))) values.push(value);
  };
  add(id);
  const text = String(id);
  add(text);
  if (/^[a-fA-F0-9]{24}$/.test(text)) {
    try {
      add(new ObjectId(text));
    } catch {
      // keep string forms
    }
  }
  return values;
}

function readBearer(req) {
  const header = String(req.headers?.authorization || '');
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

async function findUser(db, userId) {
  const users = db.collection(process.env.USERS_COLLECTION || 'users');
  const variants = idVariants(userId);
  for (const value of variants) {
    const user = await users.findOne({ _id: value });
    if (user) return user;
  }
  return users.findOne({ _id: { $in: variants } });
}

async function findOwnedKey(db, apiKey, userId) {
  const keys = db.collection(process.env.API_KEYS_COLLECTION || 'api_keys');
  return keys.findOne({
    apiKey,
    userId: { $in: idVariants(userId) },
    isActive: { $ne: false },
    isDeleted: { $ne: true },
  });
}

/**
 * @returns {Promise<{ userId: string, role: string } | null>}
 * Writes the error response and returns null when the caller is not allowed.
 */
async function requireDashboardLogin(req, res, db, apiKey) {
  const secret = jwtSecret();
  if (!secret) {
    res.status(503).json({ error: 'login verification unavailable' });
    return null;
  }
  const token = readBearer(req);
  if (!token) {
    res.status(401).json({ message: 'Authentication required', code: TOKEN_INVALID });
    return null;
  }
  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch {
    res.status(401).json({ message: 'Authentication failed: invalid token', code: TOKEN_INVALID });
    return null;
  }
  const userId = decoded.userId || decoded._id;
  if (!userId) {
    res.status(401).json({ message: 'Authentication failed: invalid token', code: TOKEN_INVALID });
    return null;
  }
  if (!db) {
    res.status(503).json({ error: 'stats unavailable' });
    return null;
  }
  let user;
  try {
    user = await findUser(db, userId);
  } catch {
    res.status(503).json({ error: 'login verification unavailable' });
    return null;
  }
  if (!user || user.isDeleted === true) {
    res.status(401).json({ message: 'Authentication failed: account not found', code: TOKEN_INVALID });
    return null;
  }
  const role = user.role || 'user';
  if (role === 'owner') {
    return { userId: String(userId), role };
  }
  const owned = await findOwnedKey(db, apiKey, userId);
  if (!owned) {
    res.status(403).json({ message: 'Access denied: this API key does not belong to your account' });
    return null;
  }
  return { userId: String(userId), role };
}

module.exports = {
  TOKEN_INVALID,
  jwtSecret,
  requireDashboardLogin,
  idVariants,
};
