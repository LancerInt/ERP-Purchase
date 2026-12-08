import { describe, it, expect, beforeEach } from 'vitest';
import { AxiosHeaders } from 'axios';
import { freshIndexedDb, signInAs } from '../test/offlineUtils.js';
import {
  serializeBody, deserializeBody, pickReplayHeaders, enqueue, listOutbox, outboxCounts,
  retryOutboxItem, discardOutboxItem, updateOutboxItem, recoverStuckSending, newClientId,
  blobToArrayBuffer, onOutboxChange,
} from './outbox.js';

beforeEach(() => {
  freshIndexedDb();
  localStorage.clear();
  signInAs('arul@lancers.in');
});

describe('body (de)serialisation', () => {
  it('keeps JSON objects and parses JSON strings', async () => {
    expect(await serializeBody({ a: 1 })).toEqual({ kind: 'json', value: { a: 1 } });
    expect(await serializeBody('{"a":2}')).toEqual({ kind: 'json', value: { a: 2 } });
    expect(await serializeBody(undefined)).toEqual({ kind: 'none' });
    expect(deserializeBody({ kind: 'json', value: { a: 1 } })).toEqual({ a: 1 });
    expect(deserializeBody({ kind: 'none' })).toBeUndefined();
  });

  it('round-trips FormData with files through bytes', async () => {
    const fd = new FormData();
    fd.append('audio', new File(['RIFF....'], 'note.webm', { type: 'audio/webm' }));
    fd.append('remarks', 'ok');
    const body = await serializeBody(fd);
    expect(body.kind).toBe('form');
    expect(body.parts.map((p) => p.name)).toEqual(['audio', 'remarks']);
    const back = deserializeBody(body);
    expect(back).toBeInstanceOf(FormData);
    const file = back.get('audio');
    expect(file.name).toBe('note.webm');
    expect(file.type).toBe('audio/webm');
    expect(new TextDecoder().decode(await blobToArrayBuffer(file))).toBe('RIFF....');
    expect(back.get('remarks')).toBe('ok');
  });

  it('drops auth/content headers from the replay set', () => {
    const h = new AxiosHeaders({ Authorization: 'Bearer x', 'Content-Type': 'application/json', Accept: '*/*', 'X-Custom': '1' });
    expect(pickReplayHeaders(h)).toEqual({ 'X-Custom': '1' });
    expect(pickReplayHeaders(undefined)).toEqual({});
  });
});

describe('queue operations', () => {
  it('enqueues in order for the current user and counts by status', async () => {
    const a = await enqueue({ method: 'post', url: '/api/a/', data: { x: 1 }, label: 'A' });
    const b = await enqueue({ method: 'POST', url: '/api/b/', data: { x: 2 }, label: 'B' });
    expect(a.id).not.toBe(b.id);
    expect(a.userKey).toBe('arul@lancers.in');
    expect(a.method).toBe('POST');

    const rows = await listOutbox();
    expect(rows.map((r) => r.label)).toEqual(['A', 'B']);
    expect(await outboxCounts()).toEqual({ pending: 2, failed: 0, conflicts: 0, total: 2 });

    b.status = 'failed'; b.lastError = 'bad';
    await updateOutboxItem(b);
    expect(await outboxCounts()).toEqual({ pending: 1, failed: 1, conflicts: 0, total: 2 });

    await retryOutboxItem(b.id);
    expect((await listOutbox())[1].status).toBe('waiting');
    expect((await listOutbox())[1].lastError).toBeNull();

    await discardOutboxItem(a.id);
    expect((await listOutbox()).map((r) => r.label)).toEqual(['B']);
  });

  it('does not list another user\'s rows', async () => {
    await enqueue({ method: 'POST', url: '/api/a/', data: {}, label: 'mine' });
    signInAs('mala@lancers.in');
    expect(await listOutbox()).toEqual([]);
  });

  it('requeues rows left in sending after a reload', async () => {
    const a = await enqueue({ method: 'POST', url: '/api/a/', data: {}, label: 'A' });
    a.status = 'sending';
    await updateOutboxItem(a);
    expect(await recoverStuckSending()).toBe(1);
    expect((await listOutbox())[0].status).toBe('waiting');
  });

  it('tells listeners WHAT changed, so only a new row can arm Background Sync', async () => {
    const seen = [];
    const off = onOutboxChange((type) => seen.push(type));
    const a = await enqueue({ method: 'POST', url: '/api/a/', data: {}, label: 'A' });
    a.status = 'sending';
    await updateOutboxItem(a);
    await discardOutboxItem(a.id);
    off();
    await enqueue({ method: 'POST', url: '/api/b/', data: {}, label: 'B' });
    expect(seen).toEqual(['enqueue', 'update', 'remove']);
  });

  it('makes v4 UUIDs', () => {
    expect(newClientId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
});
