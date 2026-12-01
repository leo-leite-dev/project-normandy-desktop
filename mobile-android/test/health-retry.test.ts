import assert from 'node:assert/strict';
import test from 'node:test';
import { healthRetryAfterMs, healthRetryDelayMs, MIN_HEALTH_REQUEST_INTERVAL_MS } from '../src/health-retry.ts';

test('honors bounded Retry-After only for Mobile Bridge rate-limit errors', () => {
  assert.equal(healthRetryAfterMs({ code: 'HEALTH_HTTP_429', message: 'Retry-After=17s' }), 17_000);
  assert.equal(healthRetryAfterMs({ code: 'BRIDGE_HTTP_429', message: 'Retry-After=0s' }), 1_000);
  assert.equal(healthRetryAfterMs({ code: 'HEALTH_HTTP_401', message: 'Retry-After=17s' }), null);
  assert.equal(healthRetryAfterMs({ code: 'HEALTH_HTTP_429', message: 'rate limited' }), 5_000);
  assert.equal(healthRetryAfterMs({ code: 'HEALTH_HTTP_429', message: 'Retry-After=900s' }), 300_000);
});

test('backs off repeated retries and never retries health more frequently than the minimum interval', () => {
  assert.equal(healthRetryDelayMs(1), MIN_HEALTH_REQUEST_INTERVAL_MS);
  assert.equal(healthRetryDelayMs(2), 10_000);
  assert.equal(healthRetryDelayMs(3, 30_000), 30_000);
  assert.equal(healthRetryDelayMs(99), 300_000);
  assert.equal([1, 2, 3, 4].reduce((total, attempt) => total + healthRetryDelayMs(attempt), 0), 75_000);
});
