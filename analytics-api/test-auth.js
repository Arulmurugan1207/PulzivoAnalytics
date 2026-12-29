'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-analytics-api';

const jwt = require('jsonwebtoken');

const DEFAULT_USER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function signLogin({ userId = DEFAULT_USER, email = 'owner@example.test', expiresIn = '1h' } = {}) {
  return jwt.sign({ userId, email }, process.env.JWT_SECRET, { expiresIn });
}

function expiredLogin(userId = DEFAULT_USER) {
  return jwt.sign(
    { userId, email: 'owner@example.test', exp: Math.floor(Date.now() / 1000) - 30 },
    process.env.JWT_SECRET,
  );
}

async function seedOwner(db, { apiKey, userId = DEFAULT_USER, role = 'user' } = {}) {
  await db.collection('users').insertMany([{ _id: userId, role, email: 'owner@example.test' }]);
  const keys = db.collection('api_keys');
  const existing = Array.isArray(keys.docs) ? keys.docs.find((doc) => doc.apiKey === apiKey) : null;
  if (existing) {
    existing.userId = userId;
    if (existing.isActive == null) existing.isActive = true;
  } else {
    await keys.insertMany([{ apiKey, userId, isActive: true }]);
  }
  return { Authorization: `Bearer ${signLogin({ userId })}` };
}

module.exports = {
  DEFAULT_USER,
  signLogin,
  expiredLogin,
  seedOwner,
};
