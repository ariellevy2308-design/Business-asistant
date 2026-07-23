import {
  scryptSync, randomBytes, timingSafeEqual,
  createCipheriv, createDecipheriv,
} from 'node:crypto';
import { config } from './config.js';

// Master key for encrypting saved connector tokens, derived from APP_SECRET.
const masterKey = scryptSync(config.appSecret, 'assistant-key-v1', 32);

// ---- Password / PIN hashing (scrypt, salted, constant-time compare) ----
export function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ---- AES-256-GCM encryption for tokens stored at rest ----
export function encrypt(plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decrypt(blob) {
  const [ivHex, tagHex, dataHex] = blob.split(':');
  const decipher = createDecipheriv('aes-256-gcm', masterKey, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}

// ---- Random session token ----
export function newToken() {
  return randomBytes(32).toString('hex');
}
