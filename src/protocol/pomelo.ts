/**
 * Spec-compliant Pomelo v0.3.0 wire codec matching Gado Fight's Pomelo.DotNetClient
 * (PackageProtocol + MessageProtocol + LEB128 varint Encoder/Decoder).
 */

export const PackageType = {
  HANDSHAKE: 1,
  HANDSHAKE_ACK: 2,
  HEARTBEAT: 3,
  DATA: 4,
  KICK: 5,
  TEST: 6,
} as const;
export type PackageTypeValue = (typeof PackageType)[keyof typeof PackageType];

export const MessageType = {
  REQUEST: 0,
  NOTIFY: 1,
  RESPONSE: 2,
  PUSH: 3,
} as const;
export type MessageTypeValue = (typeof MessageType)[keyof typeof MessageType];

export const PKG_HEAD_BYTES = 4;
export const PKG_MAX_BODY_SIZE = 1024 * 1024; // 1 MiB safety limit

export interface PomeloPackage {
  type: PackageTypeValue;
  body: Buffer;
}

export interface PomeloMessage {
  id: number;
  type: MessageTypeValue;
  route: string;
  body: Record<string, unknown>;
  compressRoute: boolean;
}

export function encodeVarint(value: number): Buffer {
  let n = value >>> 0;
  const bytes: number[] = [];
  do {
    let tmp = n % 128;
    const next = n >>> 7;
    if (next !== 0) {
      tmp += 128;
    }
    bytes.push(tmp);
    n = next;
  } while (n !== 0);
  return Buffer.from(bytes);
}

export function decodeVarint(buf: Buffer, offset: number): { value: number; bytesRead: number } {
  let value = 0;
  let bytesRead = 0;
  for (let i = offset; i < buf.length; i++) {
    const b = buf[i];
    value += (b & 0x7f) * Math.pow(2, 7 * bytesRead);
    bytesRead++;
    if (b < 0x80) {
      return { value: value >>> 0, bytesRead };
    }
    if (bytesRead > 5) {
      throw new Error('Malformed Pomelo varint: exceeds 5 bytes');
    }
  }
  throw new Error('Truncated Pomelo varint');
}

export function encodePackage(type: PackageTypeValue, body: Buffer = Buffer.alloc(0)): Buffer {
  const len = body.length;
  const out = Buffer.allocUnsafe(PKG_HEAD_BYTES + len);
  out[0] = type;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  if (len > 0) {
    body.copy(out, PKG_HEAD_BYTES);
  }
  return out;
}

export function encodeHandshakeResponse(heartbeatSec: number): Buffer {
  const payload = JSON.stringify({
    code: 200,
    sys: {
      heartbeat: heartbeatSec,
      dict: {},
      protos: {
        client: {},
        server: {},
      },
    },
  });
  return encodePackage(PackageType.HANDSHAKE, Buffer.from(payload, 'utf8'));
}

export function encodeKick(reason: string): Buffer {
  return encodePackage(PackageType.KICK, Buffer.from(JSON.stringify({ reason }), 'utf8'));
}

export function encodeMessage(
  type: MessageTypeValue,
  route: string,
  body: Record<string, unknown>,
  id = 0,
): Buffer {
  const parts: Buffer[] = [];
  const flag = (type << 1) & 0xff; // compressRoute = 0
  parts.push(Buffer.from([flag]));

  if (type === MessageType.REQUEST || type === MessageType.RESPONSE) {
    parts.push(encodeVarint(id));
  }

  if (type === MessageType.REQUEST || type === MessageType.NOTIFY || type === MessageType.PUSH) {
    const routeBuf = Buffer.from(route, 'utf8');
    if (routeBuf.length > 255) {
      throw new Error(`Pomelo route is too long (${routeBuf.length} > 255): ${route}`);
    }
    parts.push(Buffer.from([routeBuf.length]));
    parts.push(routeBuf);
  }

  const bodyBuf = Buffer.from(JSON.stringify(body), 'utf8');
  parts.push(bodyBuf);
  return Buffer.concat(parts);
}

export function decodeMessage(buf: Buffer): PomeloMessage {
  if (buf.length < 1) {
    throw new Error('Empty Pomelo message buffer');
  }
  let offset = 0;
  const flag = buf[offset++];
  const compressRoute = (flag & 0x01) === 1;
  const type = ((flag >>> 1) & 0x07) as MessageTypeValue;

  let id = 0;
  if (type === MessageType.REQUEST || type === MessageType.RESPONSE) {
    const decoded = decodeVarint(buf, offset);
    id = decoded.value;
    offset += decoded.bytesRead;
  }

  let route = '';
  if (type === MessageType.REQUEST || type === MessageType.NOTIFY || type === MessageType.PUSH) {
    if (compressRoute) {
      if (offset + 2 > buf.length) {
        throw new Error('Truncated compressed route');
      }
      route = String(buf.readUInt16BE(offset));
      offset += 2;
    } else {
      if (offset + 1 > buf.length) {
        throw new Error('Truncated route length');
      }
      const routeLen = buf[offset++];
      if (offset + routeLen > buf.length) {
        throw new Error('Truncated route bytes');
      }
      route = buf.toString('utf8', offset, offset + routeLen);
      offset += routeLen;
    }
  }

  const rawBody = offset < buf.length ? buf.toString('utf8', offset) : '';
  let body: Record<string, unknown> = {};
  if (rawBody.length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      } else {
        body = { value: parsed };
      }
    } catch {
      body = { raw: rawBody };
    }
  }

  return { id, type, route, body, compressRoute };
}

export function encodeDataPackage(
  type: MessageTypeValue,
  route: string,
  body: Record<string, unknown>,
  id = 0,
): Buffer {
  return encodePackage(PackageType.DATA, encodeMessage(type, route, body, id));
}

/**
 * Streaming package decoder for TCP sockets and KCP streams.
 * Handles partial headers, split bodies, and coalesced multi-package buffers.
 */
export class PackageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): PomeloPackage[] {
    if (chunk.length === 0) return [];
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);

    const packets: PomeloPackage[] = [];
    while (this.buffer.length >= PKG_HEAD_BYTES) {
      const type = this.buffer[0] as PackageTypeValue;
      const bodyLen = (this.buffer[1] << 16) | (this.buffer[2] << 8) | this.buffer[3];
      if (bodyLen > PKG_MAX_BODY_SIZE) {
        throw new Error(`Pomelo package body exceeds max size (${bodyLen} > ${PKG_MAX_BODY_SIZE})`);
      }
      const totalLen = PKG_HEAD_BYTES + bodyLen;
      if (this.buffer.length < totalLen) {
        break;
      }
      const body = bodyLen > 0 ? Buffer.from(this.buffer.subarray(PKG_HEAD_BYTES, totalLen)) : Buffer.alloc(0);
      packets.push({ type, body });
      this.buffer = totalLen === this.buffer.length ? Buffer.alloc(0) : this.buffer.subarray(totalLen);
    }
    return packets;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}
