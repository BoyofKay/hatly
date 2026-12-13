import test from 'node:test';
import assert from 'node:assert/strict';
import { HATLY_APP_STORE_URL, HATLY_GOOGLE_PLAY_URL, storeUrlForDevice } from './store-redirect.ts';

test('iPhone browsers redirect directly to the Apple App Store', () => {
  assert.equal(
    storeUrlForDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', null),
    HATLY_APP_STORE_URL,
  );
});

test('iPad browsers redirect directly to the Apple App Store', () => {
  assert.equal(
    storeUrlForDevice('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', null),
    HATLY_APP_STORE_URL,
  );
});

test('iPod browsers redirect directly to the Apple App Store', () => {
  assert.equal(storeUrlForDevice('Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)', null), HATLY_APP_STORE_URL);
});

test('iOS and iPadOS platform hints are recognized', () => {
  assert.equal(storeUrlForDevice('Mozilla/5.0', '"iOS"'), HATLY_APP_STORE_URL);
  assert.equal(storeUrlForDevice('Mozilla/5.0', '"iPadOS"'), HATLY_APP_STORE_URL);
});

test('Android browsers redirect directly to Google Play', () => {
  assert.equal(
    storeUrlForDevice('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36', '"Android"'),
    HATLY_GOOGLE_PLAY_URL,
  );
});

test('iPadOS desktop-mode and macOS browsers use the Apple App Store', () => {
  assert.equal(storeUrlForDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15', null), HATLY_APP_STORE_URL);
  assert.equal(storeUrlForDevice('Mozilla/5.0', '"macOS"'), HATLY_APP_STORE_URL);
});

test('Windows/Linux desktop and unknown devices use the Google Play fallback', () => {
  assert.equal(storeUrlForDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36', '"Windows"'), HATLY_GOOGLE_PLAY_URL);
  assert.equal(storeUrlForDevice('Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36', '"Linux"'), HATLY_GOOGLE_PLAY_URL);
  assert.equal(storeUrlForDevice(null, null), HATLY_GOOGLE_PLAY_URL);
});
