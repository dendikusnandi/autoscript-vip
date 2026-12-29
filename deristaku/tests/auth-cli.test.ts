import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request } from 'express';
import { isCliAuthenticated, isLocalCliRequest } from '../src/server/auth.js';

function req(overrides: { remote?: string; headers?: Record<string, string> } = {}): Request {
  return {
    socket: { remoteAddress: overrides.remote ?? '127.0.0.1' },
    headers: { host: '127.0.0.1:8090', 'x-deristaku-cli-key': 'kunci-rahasia', ...(overrides.headers ?? {}) },
  } as unknown as Request;
}

describe('autentikasi kunci lokal CLI', () => {
  it('menerima loopback tanpa header proxy dengan kunci benar', () => {
    assert.equal(isLocalCliRequest(req()), true);
    assert.equal(isCliAuthenticated(req(), 'kunci-rahasia'), true);
  });

  it('menolak kunci salah atau kosong', () => {
    assert.equal(isCliAuthenticated(req({ headers: { 'x-deristaku-cli-key': 'salah' } }), 'kunci-rahasia'), false);
    assert.equal(isCliAuthenticated(req(), null), false);
    assert.equal(isCliAuthenticated(req(), ''), false);
  });

  it('menolak request yang lewat proxy/nginx, host publik, atau IP non-loopback', () => {
    assert.equal(isCliAuthenticated(req({ headers: { 'x-real-ip': '1.2.3.4' } }), 'kunci-rahasia'), false);
    assert.equal(isCliAuthenticated(req({ headers: { 'x-forwarded-for': '1.2.3.4' } }), 'kunci-rahasia'), false);
    assert.equal(isCliAuthenticated(req({ headers: { 'cf-connecting-ip': '1.2.3.4' } }), 'kunci-rahasia'), false);
    assert.equal(isCliAuthenticated(req({ headers: { host: 'my.dendikusnandi.my.id' } }), 'kunci-rahasia'), false);
    assert.equal(isCliAuthenticated(req({ remote: '157.15.125.110' }), 'kunci-rahasia'), false);
  });
});
