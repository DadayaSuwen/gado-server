import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IKCP_OVERHEAD, KcpSession, parseKcpConv } from '../src/protocol/kcp.js';

describe('KCP protocol', () => {
  it('delivers small and multi-fragment payloads over a simulated lossy loopback', () => {
    const conv = 100001;
    let clock = 0;
    const wireAtoB: Buffer[] = [];
    const wireBtoA: Buffer[] = [];
    let droppedOnce = false;

    const client = new KcpSession(conv, (pkt) => {
      assert.equal(parseKcpConv(pkt), conv);
      assert.ok(pkt.length >= IKCP_OVERHEAD);
      // Drop the very first packet to verify ARQ retransmission
      if (!droppedOnce) {
        droppedOnce = true;
        return;
      }
      wireAtoB.push(pkt);
    });
    const server = new KcpSession(conv, (pkt) => {
      wireBtoA.push(pkt);
    });

    client.setNodelay(1, 10, 2, 1);
    server.setNodelay(1, 10, 2, 1);

    // Send a 2,000-byte payload (> 4 fragments at MTU=512, MSS=488)
    const largePayload = Buffer.from('GADO-KCP-PAYLOAD-'.repeat(120));
    client.send(largePayload);

    const received: Buffer[] = [];
    for (let step = 0; step < 50; step++) {
      clock += 15;
      client.update(clock);
      server.update(clock);

      while (wireAtoB.length > 0) server.input(wireAtoB.shift()!);
      while (wireBtoA.length > 0) client.input(wireBtoA.shift()!);

      let chunk: Buffer | null;
      while ((chunk = server.recv()) !== null) {
        received.push(chunk);
      }
      if (received.length > 0 && client.pendingSendCount === 0) break;
    }

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], largePayload);
    assert.equal(droppedOnce, true);
    assert.equal(client.pendingSendCount, 0);
  });

  it('rejects malformed packets cleanly in parseKcpConv', () => {
    assert.equal(parseKcpConv(Buffer.alloc(10)), null);
    const bad = Buffer.alloc(24);
    bad.writeUInt32LE(42, 0);
    bad.writeUInt32LE(999, 20); // length larger than packet
    assert.equal(parseKcpConv(bad), null);
  });
});
