/**
 * Pure TypeScript implementation of skywind3000's standard KCP (ikcp) ARQ protocol.
 * Compatible with Gado Fight's kcp.dll (istkcp_create / wnd=64 / nodelay(1,10,2,1) / mtu=512).
 *
 * Segment wire header (24 bytes, little-endian):
 *   [conv: u32][cmd: u8][frg: u8][wnd: u16][ts: u32][sn: u32][una: u32][len: u32][data: len bytes]
 */

export const IKCP_CMD_PUSH = 81;
export const IKCP_CMD_ACK = 82;
export const IKCP_CMD_WASK = 83;
export const IKCP_CMD_WINS = 84;

export const IKCP_OVERHEAD = 24;
export const IKCP_DEFAULT_MTU = 512;
export const IKCP_DEFAULT_WND = 64;

const IKCP_RTO_NDL = 30;
const IKCP_RTO_MIN = 100;
const IKCP_RTO_DEF = 200;
const IKCP_RTO_MAX = 60000;

const IKCP_ASK_SEND = 1;
const IKCP_ASK_TELL = 2;

const IKCP_PROBE_INIT = 7000;
const IKCP_PROBE_LIMIT = 120000;
const IKCP_DEADLINK = 20;

interface KcpSegment {
  conv: number;
  cmd: number;
  frg: number;
  wnd: number;
  ts: number;
  sn: number;
  una: number;
  data: Buffer;
  resendts: number;
  rto: number;
  fastack: number;
  xmit: number;
}

interface AckEntry {
  sn: number;
  ts: number;
}

function itimediff(later: number, earlier: number): number {
  return (later - earlier) | 0;
}

function bound(lower: number, middle: number, upper: number): number {
  return Math.min(Math.max(lower, middle), upper);
}

/** Reads the KCP conv ID from a raw UDP datagram, or null if malformed. */
export function parseKcpConv(packet: Buffer): number | null {
  if (packet.length < IKCP_OVERHEAD) return null;
  const len = packet.readUInt32LE(20);
  if (IKCP_OVERHEAD + len > packet.length) return null;
  return packet.readUInt32LE(0);
}

function createSegment(conv: number, cmd: number, data: Buffer = Buffer.alloc(0)): KcpSegment {
  return {
    conv,
    cmd,
    frg: 0,
    wnd: 0,
    ts: 0,
    sn: 0,
    una: 0,
    data,
    resendts: 0,
    rto: 0,
    fastack: 0,
    xmit: 0,
  };
}

function encodeSegment(seg: KcpSegment, target: Buffer, offset: number): number {
  target.writeUInt32LE(seg.conv >>> 0, offset);
  target.writeUInt8(seg.cmd & 0xff, offset + 4);
  target.writeUInt8(seg.frg & 0xff, offset + 5);
  target.writeUInt16LE(seg.wnd & 0xffff, offset + 6);
  target.writeUInt32LE(seg.ts >>> 0, offset + 8);
  target.writeUInt32LE(seg.sn >>> 0, offset + 12);
  target.writeUInt32LE(seg.una >>> 0, offset + 16);
  target.writeUInt32LE(seg.data.length >>> 0, offset + 20);
  if (seg.data.length > 0) {
    seg.data.copy(target, offset + IKCP_OVERHEAD);
  }
  return IKCP_OVERHEAD + seg.data.length;
}

export class KcpSession {
  public readonly conv: number;
  private mtu: number;
  private mss: number;
  private sndUna = 0;
  private sndNxt = 0;
  private rcvNxt = 0;
  private rcvWnd: number;
  private sndWnd: number;
  private rmtWnd: number;
  private probe = 0;
  private tsProbe = 0;
  private probeWait = 0;
  private current = 0;
  private interval = 10;
  private tsFlush = 10;
  private nodelay = 1;
  private rxRttval = 0;
  private rxSrtt = 0;
  private rxRto = IKCP_RTO_DEF;
  private rxMinrto = IKCP_RTO_NDL;
  private fastresend = 2;
  private nocwnd = 1;
  private deadLink = IKCP_DEADLINK;
  public state = 0; // -1 means dead link
  private updated = false;

  private readonly sndQueue: KcpSegment[] = [];
  private readonly sndBuf: KcpSegment[] = [];
  private readonly rcvQueue: KcpSegment[] = [];
  private readonly rcvBuf: KcpSegment[] = [];
  private readonly acklist: AckEntry[] = [];
  private readonly outputFn: (packet: Buffer) => void;

  constructor(conv: number, output: (packet: Buffer) => void, mtu = IKCP_DEFAULT_MTU, wnd = IKCP_DEFAULT_WND) {
    this.conv = conv >>> 0;
    this.outputFn = output;
    this.mtu = mtu;
    this.mss = mtu - IKCP_OVERHEAD;
    this.sndWnd = wnd;
    this.rcvWnd = wnd;
    this.rmtWnd = IKCP_DEFAULT_WND;
  }

  public setNodelay(nodelay: number, interval: number, resend: number, nc: number): void {
    this.nodelay = nodelay > 0 ? 1 : 0;
    this.rxMinrto = this.nodelay ? IKCP_RTO_NDL : IKCP_RTO_MIN;
    this.interval = bound(10, interval, 5000);
    if (resend >= 0) this.fastresend = resend;
    if (nc >= 0) this.nocwnd = nc;
  }

  public setMtu(mtu: number): void {
    if (mtu < 50 || mtu < IKCP_OVERHEAD) {
      throw new Error(`Invalid KCP MTU: ${mtu}`);
    }
    this.mtu = mtu;
    this.mss = mtu - IKCP_OVERHEAD;
  }

  public setWndSize(sndWnd: number, rcvWnd: number): void {
    if (sndWnd > 0) this.sndWnd = sndWnd;
    if (rcvWnd > 0) this.rcvWnd = Math.max(rcvWnd, 32);
  }

  public send(data: Buffer): number {
    const len = data.length;
    const count = len <= this.mss ? 1 : Math.ceil(len / this.mss);
    if (count > 255) {
      throw new Error(`KCP message too large for 8-bit frg: ${count} fragments`);
    }

    let offset = 0;
    for (let i = 0; i < count; i++) {
      const chunkLen = Math.min(this.mss, len - offset);
      const chunk = chunkLen > 0 ? Buffer.from(data.subarray(offset, offset + chunkLen)) : Buffer.alloc(0);
      offset += chunkLen;
      const seg = createSegment(this.conv, IKCP_CMD_PUSH, chunk);
      seg.frg = count - i - 1;
      this.sndQueue.push(seg);
    }
    return len;
  }

  public input(packet: Buffer): number {
    if (packet.length < IKCP_OVERHEAD) return -1;

    const prevUna = this.sndUna;
    let maxAck = 0;
    let latestTs = 0;
    let flag = false;
    let offset = 0;

    while (packet.length - offset >= IKCP_OVERHEAD) {
      const conv = packet.readUInt32LE(offset);
      if (conv !== this.conv) return -1;

      const cmd = packet.readUInt8(offset + 4);
      const frg = packet.readUInt8(offset + 5);
      const wnd = packet.readUInt16LE(offset + 6);
      const ts = packet.readUInt32LE(offset + 8);
      const sn = packet.readUInt32LE(offset + 12);
      const una = packet.readUInt32LE(offset + 16);
      const len = packet.readUInt32LE(offset + 20);
      offset += IKCP_OVERHEAD;

      if (offset + len > packet.length) return -2;

      if (
        cmd !== IKCP_CMD_PUSH &&
        cmd !== IKCP_CMD_ACK &&
        cmd !== IKCP_CMD_WASK &&
        cmd !== IKCP_CMD_WINS
      ) {
        return -3;
      }

      this.rmtWnd = wnd;
      this.parseUna(una);
      this.shrinkBuf();

      if (cmd === IKCP_CMD_ACK) {
        const rtt = itimediff(this.current, ts);
        if (rtt >= 0) {
          this.updateAck(rtt);
        }
        this.parseAck(sn);
        this.shrinkBuf();
        if (!flag) {
          flag = true;
          maxAck = sn;
          latestTs = ts;
        } else if (itimediff(sn, maxAck) > 0) {
          maxAck = sn;
          latestTs = ts;
        }
      } else if (cmd === IKCP_CMD_PUSH) {
        if (itimediff(sn, this.rcvNxt + this.rcvWnd) < 0) {
          this.acklist.push({ sn, ts });
          if (itimediff(sn, this.rcvNxt) >= 0) {
            const payload = len > 0 ? Buffer.from(packet.subarray(offset, offset + len)) : Buffer.alloc(0);
            const seg = createSegment(conv, cmd, payload);
            seg.frg = frg;
            seg.wnd = wnd;
            seg.ts = ts;
            seg.sn = sn;
            seg.una = una;
            this.parseData(seg);
          }
        }
      } else if (cmd === IKCP_CMD_WASK) {
        this.probe |= IKCP_ASK_TELL;
      }
      // IKCP_CMD_WINS already handled via this.rmtWnd = wnd
      offset += len;
    }

    if (flag) {
      this.parseFastAck(maxAck, latestTs);
    }

    if (itimediff(this.sndUna, prevUna) > 0) {
      this.flush(this.current);
    }

    return 0;
  }

  public peekSize(): number {
    if (this.rcvQueue.length === 0) return -1;
    const first = this.rcvQueue[0];
    if (first.frg === 0) return first.data.length;
    if (this.rcvQueue.length < first.frg + 1) return -1;

    let total = 0;
    for (const seg of this.rcvQueue) {
      total += seg.data.length;
      if (seg.frg === 0) break;
    }
    return total;
  }

  public recv(): Buffer | null {
    const peek = this.peekSize();
    if (peek < 0) return null;

    const parts: Buffer[] = [];
    while (this.rcvQueue.length > 0) {
      const seg = this.rcvQueue.shift()!;
      parts.push(seg.data);
      if (seg.frg === 0) break;
    }

    const recover = this.rcvQueue.length >= this.rcvWnd;
    this.drainRcvBuf();
    if (this.rcvQueue.length < this.rcvWnd && recover) {
      this.probe |= IKCP_ASK_TELL;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  public update(currentMs: number): void {
    this.current = currentMs >>> 0;
    if (!this.updated) {
      this.updated = true;
      this.tsFlush = this.current;
    }

    let slap = itimediff(this.current, this.tsFlush);
    if (slap >= 10000 || slap < -10000) {
      this.tsFlush = this.current;
      slap = 0;
    }

    if (slap >= 0) {
      this.tsFlush = (this.tsFlush + this.interval) >>> 0;
      if (itimediff(this.current, this.tsFlush) >= 0) {
        this.tsFlush = (this.current + this.interval) >>> 0;
      }
      this.flush(this.current);
    }
  }

  public flush(currentMs = this.current): void {
    if (!this.updated) {
      this.updated = true;
      this.tsFlush = currentMs >>> 0;
    }
    const current = currentMs >>> 0;
    this.current = current;

    let outBuf = Buffer.allocUnsafe(this.mtu);
    let outLen = 0;

    const writeSeg = (seg: KcpSegment): void => {
      const need = IKCP_OVERHEAD + seg.data.length;
      if (outLen + need > this.mtu && outLen > 0) {
        this.outputFn(Buffer.from(outBuf.subarray(0, outLen)));
        outLen = 0;
      }
      if (need > this.mtu) {
        const big = Buffer.allocUnsafe(need);
        encodeSegment(seg, big, 0);
        this.outputFn(big);
        return;
      }
      outLen += encodeSegment(seg, outBuf, outLen);
    };

    const wnd = this.wndUnused();
    const baseSeg = createSegment(this.conv, IKCP_CMD_ACK);
    baseSeg.wnd = wnd;
    baseSeg.una = this.rcvNxt;

    // 1. Flush pending ACKs
    for (const ack of this.acklist) {
      baseSeg.sn = ack.sn;
      baseSeg.ts = ack.ts;
      writeSeg(baseSeg);
    }
    this.acklist.length = 0;

    // 2. Window probing if remote window is zero
    if (this.rmtWnd === 0) {
      if (this.probeWait === 0) {
        this.probeWait = IKCP_PROBE_INIT;
        this.tsProbe = (current + this.probeWait) >>> 0;
      } else if (itimediff(current, this.tsProbe) >= 0) {
        if (this.probeWait < IKCP_PROBE_INIT) this.probeWait = IKCP_PROBE_INIT;
        this.probeWait = Math.min(this.probeWait + Math.floor(this.probeWait / 2), IKCP_PROBE_LIMIT);
        this.tsProbe = (current + this.probeWait) >>> 0;
        this.probe |= IKCP_ASK_SEND;
      }
    } else {
      this.tsProbe = 0;
      this.probeWait = 0;
    }

    if (this.probe & IKCP_ASK_SEND) {
      baseSeg.cmd = IKCP_CMD_WASK;
      baseSeg.sn = 0;
      baseSeg.ts = 0;
      writeSeg(baseSeg);
    }
    if (this.probe & IKCP_ASK_TELL) {
      baseSeg.cmd = IKCP_CMD_WINS;
      baseSeg.sn = 0;
      baseSeg.ts = 0;
      writeSeg(baseSeg);
    }
    this.probe = 0;

    // 3. Move new data from sndQueue to sndBuf within window
    const cwnd = this.nocwnd ? Math.min(this.sndWnd, this.rmtWnd) : Math.min(this.sndWnd, this.rmtWnd);
    const effectiveCwnd = Math.max(cwnd, 0);
    while (
      this.sndQueue.length > 0 &&
      itimediff(this.sndNxt, this.sndUna + effectiveCwnd) < 0
    ) {
      const seg = this.sndQueue.shift()!;
      seg.conv = this.conv;
      seg.cmd = IKCP_CMD_PUSH;
      seg.wnd = wnd;
      seg.ts = current;
      seg.sn = this.sndNxt;
      this.sndNxt = (this.sndNxt + 1) >>> 0;
      seg.una = this.rcvNxt;
      seg.resendts = current;
      seg.rto = this.rxRto;
      seg.fastack = 0;
      seg.xmit = 0;
      this.sndBuf.push(seg);
    }

    // 4. Send / retransmit segments in sndBuf
    const resent = this.fastresend > 0 ? this.fastresend : 0xffffffff;
    const rtomin = this.nodelay ? 0 : this.rxRto >> 3;

    for (const seg of this.sndBuf) {
      let needSend = false;
      if (seg.xmit === 0) {
        needSend = true;
        seg.xmit++;
        seg.rto = this.rxRto;
        seg.resendts = (current + seg.rto + rtomin) >>> 0;
      } else if (itimediff(current, seg.resendts) >= 0) {
        needSend = true;
        seg.xmit++;
        if (this.nodelay === 0) {
          seg.rto += Math.max(seg.rto, this.rxRto);
        } else {
          seg.rto += Math.floor(this.rxRto / 2);
        }
        seg.resendts = (current + seg.rto) >>> 0;
      } else if (seg.fastack >= resent) {
        needSend = true;
        seg.xmit++;
        seg.fastack = 0;
        seg.resendts = (current + seg.rto) >>> 0;
      }

      if (needSend) {
        seg.ts = current;
        seg.wnd = wnd;
        seg.una = this.rcvNxt;
        writeSeg(seg);
        if (seg.xmit >= this.deadLink) {
          this.state = -1;
        }
      }
    }

    if (outLen > 0) {
      this.outputFn(Buffer.from(outBuf.subarray(0, outLen)));
    }
  }

  public get pendingSendCount(): number {
    return this.sndBuf.length + this.sndQueue.length;
  }

  private wndUnused(): number {
    return this.rcvQueue.length < this.rcvWnd ? this.rcvWnd - this.rcvQueue.length : 0;
  }

  private updateAck(rtt: number): void {
    if (this.rxSrtt === 0) {
      this.rxSrtt = rtt;
      this.rxRttval = Math.floor(rtt / 2);
    } else {
      let delta = rtt - this.rxSrtt;
      if (delta < 0) delta = -delta;
      this.rxRttval = Math.floor((3 * this.rxRttval + delta) / 4);
      this.rxSrtt = Math.floor((7 * this.rxSrtt + rtt) / 8);
      if (this.rxSrtt < 1) this.rxSrtt = 1;
    }
    const rto = this.rxSrtt + Math.max(this.interval, 4 * this.rxRttval);
    this.rxRto = bound(this.rxMinrto, rto, IKCP_RTO_MAX);
  }

  private shrinkBuf(): void {
    this.sndUna = this.sndBuf.length > 0 ? this.sndBuf[0].sn : this.sndNxt;
  }

  private parseUna(una: number): void {
    while (this.sndBuf.length > 0 && itimediff(this.sndBuf[0].sn, una) < 0) {
      this.sndBuf.shift();
    }
  }

  private parseAck(sn: number): void {
    if (itimediff(sn, this.sndUna) < 0 || itimediff(sn, this.sndNxt) >= 0) return;
    const idx = this.sndBuf.findIndex((s) => s.sn === sn);
    if (idx >= 0) {
      this.sndBuf.splice(idx, 1);
    }
  }

  private parseFastAck(sn: number, _ts: number): void {
    if (itimediff(sn, this.sndUna) < 0 || itimediff(sn, this.sndNxt) >= 0) return;
    for (const seg of this.sndBuf) {
      if (itimediff(sn, seg.sn) < 0) break;
      if (sn !== seg.sn) {
        seg.fastack++;
      }
    }
  }

  private parseData(newSeg: KcpSegment): void {
    const sn = newSeg.sn;
    if (itimediff(sn, this.rcvNxt + this.rcvWnd) >= 0 || itimediff(sn, this.rcvNxt) < 0) {
      return;
    }

    let duplicate = false;
    let insertIdx = this.rcvBuf.length;
    for (let i = this.rcvBuf.length - 1; i >= 0; i--) {
      const seg = this.rcvBuf[i];
      if (seg.sn === sn) {
        duplicate = true;
        break;
      }
      if (itimediff(sn, seg.sn) > 0) {
        insertIdx = i + 1;
        break;
      }
      insertIdx = i;
    }

    if (!duplicate) {
      this.rcvBuf.splice(insertIdx, 0, newSeg);
    }

    this.drainRcvBuf();
  }

  private drainRcvBuf(): void {
    while (this.rcvBuf.length > 0 && this.rcvQueue.length < this.rcvWnd) {
      const seg = this.rcvBuf[0];
      if (seg.sn === this.rcvNxt) {
        this.rcvBuf.shift();
        this.rcvQueue.push(seg);
        this.rcvNxt = (this.rcvNxt + 1) >>> 0;
      } else {
        break;
      }
    }
  }
}
