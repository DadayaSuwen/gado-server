import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeMessage,
  decodeVarint,
  encodeDataPackage,
  encodeMessage,
  encodePackage,
  encodeVarint,
  MessageType,
  PackageDecoder,
  PackageType,
} from '../src/protocol/pomelo.js';

describe('Pomelo v0.3.0 codec', () => {
  it('encodes and decodes LEB128 varint across boundaries', () => {
    for (const val of [0, 1, 127, 128, 255, 16383, 16384, 1_000_000, 0xffffffff]) {
      const enc = encodeVarint(val);
      const dec = decodeVarint(enc, 0);
      assert.equal(dec.value, val >>> 0);
      assert.equal(dec.bytesRead, enc.length);
    }
  });

  it('round-trips REQUEST, NOTIFY, RESPONSE, and PUSH messages', () => {
    const req = encodeMessage(
      MessageType.REQUEST,
      'connector.entryHandler.entry',
      { userId: 42, deviceId: 'abc' },
      300,
    );
    const decReq = decodeMessage(req);
    assert.equal(decReq.type, MessageType.REQUEST);
    assert.equal(decReq.id, 300);
    assert.equal(decReq.route, 'connector.entryHandler.entry');
    assert.deepEqual(decReq.body, { userId: 42, deviceId: 'abc' });

    const notify = encodeMessage(
      MessageType.NOTIFY,
      'battle.battleHandler.frameRoleKeyData',
      { f: [1, 2, 3] },
    );
    const decNotify = decodeMessage(notify);
    assert.equal(decNotify.type, MessageType.NOTIFY);
    assert.equal(decNotify.id, 0);
    assert.equal(decNotify.route, 'battle.battleHandler.frameRoleKeyData');
    assert.deepEqual(decNotify.body, { f: [1, 2, 3] });

    const resp = encodeMessage(MessageType.RESPONSE, '', { code: 0, ok: true }, 999);
    const decResp = decodeMessage(resp);
    assert.equal(decResp.type, MessageType.RESPONSE);
    assert.equal(decResp.id, 999);
    assert.deepEqual(decResp.body, { code: 0, ok: true });

    const push = encodeMessage(MessageType.PUSH, 'onEnterRoom', { roomId: 1001 });
    const decPush = decodeMessage(push);
    assert.equal(decPush.type, MessageType.PUSH);
    assert.equal(decPush.route, 'onEnterRoom');
    assert.deepEqual(decPush.body, { roomId: 1001 });
  });

  it('handles fragmented and coalesced TCP stream chunks in PackageDecoder', () => {
    const p1 = encodePackage(PackageType.HEARTBEAT);
    const p2 = encodeDataPackage(MessageType.REQUEST, 'connector.matchHandler.ping', { n: 1 }, 7);
    const p3 = encodeDataPackage(MessageType.PUSH, 'onStartLoading', { roomId: 1002 });
    const combined = Buffer.concat([p1, p2, p3]);

    const decoder = new PackageDecoder();
    const out = [];
    // Feed 1 byte at a time to stress header/body boundary reassembly
    for (let i = 0; i < combined.length; i++) {
      out.push(...decoder.push(combined.subarray(i, i + 1)));
    }

    assert.equal(out.length, 3);
    assert.equal(out[0].type, PackageType.HEARTBEAT);
    assert.equal(out[1].type, PackageType.DATA);
    assert.equal(decodeMessage(out[1].body).route, 'connector.matchHandler.ping');
    assert.equal(decodeMessage(out[2].body).route, 'onStartLoading');
  });
});
