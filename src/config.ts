export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ServerConfig {
  publicHost: string;
  bindHost: string;
  httpPort: number;
  tcpPort: number;
  kcpPort: number;
  dbPath: string;
  serverId: number;
  serverName: string;
  regionName: string;
  resVersion: string;
  gameVersion: string;
  frameIntervalMs: number;
  heartbeatIntervalSec: number;
  kcpContinueWaitSec: number;
  matchAiTimeoutMs: number;
  adminToken: string;
  logLevel: LogLevel;
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseLogLevel(value: string | undefined): LogLevel {
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') {
    return value;
  }
  return 'info';
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const env = process.env;
  return {
    publicHost: overrides.publicHost ?? env.PUBLIC_HOST ?? '127.0.0.1',
    bindHost: overrides.bindHost ?? env.BIND_HOST ?? '0.0.0.0',
    httpPort: overrides.httpPort ?? parseIntEnv(env.HTTP_PORT, 8080),
    tcpPort: overrides.tcpPort ?? parseIntEnv(env.TCP_PORT, 3010),
    kcpPort: overrides.kcpPort ?? parseIntEnv(env.KCP_PORT, 3020),
    dbPath: overrides.dbPath ?? env.DB_PATH ?? './data/gado.db',
    serverId: overrides.serverId ?? parseIntEnv(env.SERVER_ID, 1),
    serverName: overrides.serverName ?? env.SERVER_NAME ?? '鬼斗自建服 1区',
    regionName: overrides.regionName ?? env.REGION_NAME ?? '自建服',
    resVersion: overrides.resVersion ?? env.RES_VERSION ?? '0',
    gameVersion: overrides.gameVersion ?? env.GAME_VERSION ?? '62',
    frameIntervalMs: overrides.frameIntervalMs ?? parseIntEnv(env.FRAME_INTERVAL_MS, 50),
    heartbeatIntervalSec: overrides.heartbeatIntervalSec ?? parseIntEnv(env.HEARTBEAT_INTERVAL_SEC, 30),
    kcpContinueWaitSec: overrides.kcpContinueWaitSec ?? parseIntEnv(env.KCP_CONTINUE_WAIT_SEC, 10),
    matchAiTimeoutMs: overrides.matchAiTimeoutMs ?? parseIntEnv(env.MATCH_AI_TIMEOUT_MS, 8000),
    adminToken: overrides.adminToken ?? env.ADMIN_TOKEN ?? '',
    logLevel: overrides.logLevel ?? parseLogLevel(env.LOG_LEVEL),
  };
}

const LOG_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export function createLogger(level: LogLevel, scope?: string): Logger {
  const threshold = LOG_PRIORITY[level];
  const emit = (lvl: LogLevel, msg: string, meta?: Record<string, unknown>): void => {
    if (LOG_PRIORITY[lvl] < threshold) return;
    const prefix = scope ? `[${lvl.toUpperCase()}][${scope}]` : `[${lvl.toUpperCase()}]`;
    const ts = new Date().toISOString();
    const line = meta ? `${ts} ${prefix} ${msg} ${JSON.stringify(meta)}` : `${ts} ${prefix} ${msg}`;
    if (lvl === 'error') {
      console.error(line);
    } else if (lvl === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  };
  return {
    debug: (m, meta) => emit('debug', m, meta),
    info: (m, meta) => emit('info', m, meta),
    warn: (m, meta) => emit('warn', m, meta),
    error: (m, meta) => emit('error', m, meta),
  };
}
