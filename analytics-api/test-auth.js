'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-analytics-api';

const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');

const DEFAULT_USER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function asObjectId(userId) {
  if (userId instanceof ObjectId) return userId;
  const text = String(userId || '');
  if (/^[a-fA-F0-9]{24}$/.test(text)) return new ObjectId(text);
  return userId;
}

function signLogin({ userId = DEFAULT_USER, email = 'owner@example.test', expiresIn = '1h' } = {}) {
  return jwt.sign({ userId: String(userId), email }, process.env.JWT_SECRET, { expiresIn });
}

function expiredLogin(userId = DEFAULT_USER) {
  return jwt.sign(
    { userId: String(userId), email: 'owner@example.test', exp: Math.floor(Date.now() / 1000) - 30 },
    process.env.JWT_SECRET,
  );
}

async function seedOwner(db, { apiKey, userId = DEFAULT_USER, role = 'user', keyUserId } = {}) {
  const id = asObjectId(userId);
  await db.collection('users').insertMany([{ _id: id, role, email: 'owner@example.test' }]);
  const storedKeyUserId = keyUserId === undefined ? id : keyUserId;
  const keys = db.collection('api_keys');
  const existing = Array.isArray(keys.docs) ? keys.docs.find((doc) => doc.apiKey === apiKey) : null;
  if (existing) {
    existing.userId = storedKeyUserId;
    if (existing.isActive == null) existing.isActive = true;
  } else if (typeof keys.updateOne === 'function' && !Array.isArray(keys.docs)) {
    const found = await keys.findOne({ apiKey });
    if (found) {
      await keys.updateOne({ apiKey }, { $set: { userId: storedKeyUserId, isActive: true } });
    } else {
      await keys.insertMany([{ apiKey, userId: storedKeyUserId, isActive: true }]);
    }
  } else {
    await keys.insertMany([{ apiKey, userId: storedKeyUserId, isActive: true }]);
  }
  return { Authorization: `Bearer ${signLogin({ userId: String(id) })}` };
}

module.exports = {
  DEFAULT_USER,
  signLogin,
  expiredLogin,
  seedOwner,
};
