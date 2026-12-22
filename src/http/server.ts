import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import type { Logger, ServerConfig } from '../config.js';
import type {
  AnnouncementRepository,
  ReportRepository,
  UserRepository,
} from '../db/repositories/types.js';

export interface HttpGatewayDeps {
  config: ServerConfig;
  logger: Logger;
  users: UserRepository;
  announcements?: AnnouncementRepository;
  reports?: ReportRepository;
  getStats: () => {
    onlineUsers: number;
    activeRooms: number;
    activeBattles: number;
  };
}

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const SAFE_AVATAR_RE = /^[a-zA-Z0-9_-]{1,64}\.(png|jpg|jpeg)$/i;

async function readRequestBytes(req: IncomingMessage, maxBytes = MAX_AVATAR_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Payload too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, statusCode: number, data: Record<string, unknown>): void {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(payload);
}

function formatHostPort(host: string, port: number): string {
  return port === 80 ? host : `${host}:${port}`;
}

async function drainRequestBody(req: IncomingMessage, maxBytes = 65536): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (total < maxBytes) {
      const slice = buf.subarray(0, maxBytes - total);
      chunks.push(slice);
      total += slice.length;
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class HttpGateway {
  public readonly server: http.Server;
  private readonly startedAt = Date.now();
  private lastLoginUser = new Map<string, boolean>();

  constructor(private readonly deps: HttpGatewayDeps) {
    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err: unknown) => {
        this.deps.logger.error('HTTP handler error', {
          path: req.url,
          error: err instanceof Error ? err.message : String(err),
        });
        if (!res.headersSent) {
          sendJson(res, 500, { code: 500, errMsg: 'Internal server error' });
        }
      });
    });
  }

  public async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.deps.config.httpPort, this.deps.config.bindHost, () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = this.server.address() as AddressInfo;
    this.deps.logger.info('HTTP gateway listening', {
      host: this.deps.config.bindHost,
      port: addr.port,
      publicHost: this.deps.config.publicHost,
    });
    return addr.port;
  }

  public async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    const url = new URL(rawUrl, `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;
    const params = url.searchParams;
    const { config, users, logger } = this.deps;

    const actualPort = (this.server.address() as AddressInfo | null)?.port ?? config.httpPort;
    const httpHost = formatHostPort(config.publicHost, actualPort);
    const baseUrl = `http://${httpHost}`;

    logger.debug('HTTP request', { method: req.method, pathname, query: url.search });

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    switch (pathname) {
      case '/health': {
        const stats = this.deps.getStats();
        sendJson(res, 200, {
          status: 'ok',
          uptime: Math.floor((Date.now() - this.startedAt) / 1000),
          ...stats,
        });
        return;
      }

      case '/region': {
        sendJson(res, 200, {
          code: 0,
          platArr: [
            {
              plat: 16,
              host: httpHost,
              name: config.regionName,
            },
          ],
        });
        return;
      }

      case '/': {
        sendJson(res, 200, {
          code: 0,
          authUrl: baseUrl,
          iapUrl: baseUrl,
          isReview: false,
        });
        return;
      }

      case '/gameUpdate': {
        sendJson(res, 200, {
          code: 0,
          resVersion: config.resVersion,
          gameVersion: config.gameVersion,
          enterGameVersion: config.gameVersion,
          isGM: false,
          resUrl: `${baseUrl}/res`,
        });
        return;
      }

      case '/announcement': {
        const list = this.deps.announcements ? this.deps.announcements.listEnabled() : [];
        sendJson(res, 200, {
          code: 0,
          announcement: list,
        });
        return;
      }

      case '/uploadAvatar': {
        if (req.method !== 'POST') {
          sendJson(res, 405, { code: 405, errMsg: 'Method not allowed' });
          return;
        }
        const userId = Number.parseInt(params.get('userId') ?? '0', 10) || 0;
        const body = await readRequestBytes(req);
        if (body.length === 0) {
          sendJson(res, 400, { code: 400, errMsg: 'Empty avatar payload' });
          return;
        }
        const avatarDir =
          config.dbPath === ':memory:'
            ? join(process.cwd(), 'data', 'avatars')
            : join(dirname(config.dbPath), 'avatars');
        mkdirSync(avatarDir, { recursive: true });
        const rawName = params.get('name') ?? `u${userId}_${Date.now()}.png`;
        const fileName = SAFE_AVATAR_RE.test(rawName) ? rawName : `u${userId}_${Date.now()}.png`;
        writeFileSync(join(avatarDir, fileName), body);
        sendJson(res, 200, {
          code: 0,
          customAvatarName: fileName,
          url: `${baseUrl}/avatars/${fileName}`,
        });
        return;
      }

      case '/errorLog': {
        await drainRequestBody(req);
        logger.debug('HTTP /errorLog received');
        sendJson(res, 200, { code: 0 });
        return;
      }

      case '/iapVerify': {
        await drainRequestBody(req);
        sendJson(res, 200, { code: 0 });
        return;
      }

      case '/register': {
        const deviceId = params.get('deviceId') ?? 'unknown-device';
        const accName = params.get('accName') ?? '';
        const passwd = params.get('passwd') ?? '';
        const accType = Number.parseInt(params.get('accType') ?? '4', 10) || 4;
        const channelId = Number.parseInt(params.get('channelId') ?? '1', 10) || 1;

        if (!accName.trim()) {
          sendJson(res, 200, { code: 1, errMsg: '账号名不能为空' });
          return;
        }
        const { user, error } = users.register({ deviceId, accName, passwd, accType, channelId });
        if (error) {
          sendJson(res, 200, { code: 2, errMsg: '账号已存在' });
          return;
        }
        this.lastLoginUser.set(String(user.userId), true);
        logger.info('HTTP /register', { userId: user.userId, deviceId, accType });
        sendJson(res, 200, {
          code: 0,
          userId: user.userId,
          accType: user.accType,
          isBindingPhone: false,
        });
        return;
      }

      case '/login': {
        const deviceId = params.get('deviceId') ?? 'unknown-device';
        const userIdRaw = params.get('userId');
        const userId = userIdRaw ? Number.parseInt(userIdRaw, 10) : undefined;
        const accName = params.get('accName') ?? undefined;
        const passwd = params.get('passwd') ?? undefined;
        const accType = Number.parseInt(params.get('accType') ?? '1', 10) || 1;
        const channelId = Number.parseInt(params.get('channelId') ?? '1', 10) || 1;
        let displayName: string | undefined;
        const platdataRaw = params.get('platdata');
        if (platdataRaw) {
          try {
            const parsed = JSON.parse(platdataRaw) as Record<string, unknown>;
            if (typeof parsed.userName === 'string' && parsed.userName.trim() !== '') {
              displayName = parsed.userName.trim();
            }
          } catch {
            // ignore malformed platdata
          }
        }

        const { user, isCreate } = users.loginOrCreate({
          deviceId,
          userId: userId && userId > 0 ? userId : undefined,
          accName,
          passwd,
          accType,
          channelId,
          displayName,
        });
        if (this.deps.reports?.isBanned(user.userId)) {
          sendJson(res, 200, { code: 403, errMsg: '账号已被封禁' });
          return;
        }
        this.lastLoginUser.set(String(user.userId), isCreate);
        logger.info('HTTP /login', { userId: user.userId, deviceId, accType, isCreate });
        sendJson(res, 200, {
          code: 0,
          userId: user.userId,
          accType: user.accType,
          isBindingPhone: false,
        });
        return;
      }

      case '/serverList': {
        const userId = Number.parseInt(params.get('userId') ?? '0', 10);
        const user = userId > 0 ? users.findById(userId) : null;
        const stats = this.deps.getStats();
        sendJson(res, 200, {
          code: 0,
          serverList: [
            {
              serverId: config.serverId,
              serverName: config.serverName,
              state: 3, // FREE
              onlineNum: stats.onlineUsers,
              recommanded: true,
              loginTs: Math.floor(Date.now() / 1000),
              userInfo: {
                level: user?.level ?? 1,
              },
              avatarInfo: user?.avatarInfo ?? {
                avatar: {
                  type: 1,
                  avatarId: 30001,
                  frameId: 40001,
                  customAvatar: '',
                },
              },
            },
          ],
        });
        return;
      }

      case '/selectServer': {
        const userId = params.get('userId') ?? '';
        const isCreate = this.lastLoginUser.get(userId) ?? false;
        this.lastLoginUser.delete(userId);
        logger.info('HTTP /selectServer', { userId, isCreate, connectorIp: config.publicHost, connectorPort: config.tcpPort });
        sendJson(res, 200, {
          code: 0,
          allow: true,
          isCreate,
          connectorIp: config.publicHost,
          connectorPort: config.tcpPort,
          tcpEncrypt: false,
        });
        return;
      }

      default: {
        if (pathname.startsWith('/avatars/')) {
          const fileName = pathname.slice('/avatars/'.length);
          if (!SAFE_AVATAR_RE.test(fileName)) {
            sendJson(res, 400, { code: 400, errMsg: 'Invalid avatar filename' });
            return;
          }
          const avatarDir =
            config.dbPath === ':memory:'
              ? join(process.cwd(), 'data', 'avatars')
              : join(dirname(config.dbPath), 'avatars');
          const filePath = join(avatarDir, fileName);
          if (!existsSync(filePath)) {
            sendJson(res, 404, { code: 404, errMsg: 'Avatar not found' });
            return;
          }
          const data = readFileSync(filePath);
          const contentType = fileName.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': data.length,
            'Access-Control-Allow-Origin': '*',
          });
          res.end(data);
          return;
        }
        if (pathname.endsWith('/ABMD5FileName.bytes')) {
          sendJson(res, 200, {});
          return;
        }
        logger.warn('HTTP 404 unknown endpoint', { method: req.method, pathname, query: url.search });
        sendJson(res, 404, { code: 404, errMsg: `Unknown endpoint: ${pathname}` });
      }
    }
  }
}
