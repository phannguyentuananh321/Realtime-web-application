import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAndSanitizeMessage } from '../lib/richContent.js';

test('rejects empty <p></p> without image', () => {
  const res = validateAndSanitizeMessage('<p>   </p>', false);
  assert.equal(res.ok, false);
});

test('accepts empty text when image is attached', () => {
  const res = validateAndSanitizeMessage('<p></p>', true);
  assert.equal(res.ok, true);
});

test('strips XSS payloads (script, onerror, javascript:)', () => {
  const res = validateAndSanitizeMessage(
    '<p>Hi <script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">click</a></p>',
    false
  );
  assert.equal(res.ok, true);
  assert.equal(res.cleanHtml.includes('<script>'), false);
  assert.equal(res.cleanHtml.includes('onerror'), false);
  assert.equal(res.cleanHtml.includes('javascript:'), false);
});

test('keeps safe https link with noopener', () => {
  const res = validateAndSanitizeMessage('<p><a href="https://example.com">link</a></p>', false);
  assert.equal(res.ok, true);
  assert.equal(res.cleanHtml.includes('https://example.com'), true);
  assert.equal(res.cleanHtml.includes('noopener noreferrer'), true);
});

test('rejects inappropriate language', () => {
  const res = validateAndSanitizeMessage('<p>You are a bitch</p>', false);
  assert.equal(res.ok, false);
});
