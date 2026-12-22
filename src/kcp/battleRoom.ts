import type { Logger } from '../config.js';
import type {
  BattleRecordRepository,
  RankingRepository,
  UserRepository,
} from '../db/repositories/types.js';
import { PUSH_EVENTS } from '../protocol/routes.js';

export interface BattleRoomMeta {
  roomId: number;
  conv: number;
  matchType: number;
  scene: string;
  redUserId: number;
  blueUserId: number;
  redHeroIds?: number[];
  blueHeroIds?: number[];
}

export interface BattlePeer {
  userId: number;
  side: 'red' | 'blue';
  ping: number;
  netType: number;
  continueState: boolean | null;
  push(route: string, body: Record<string, unknown>): void;
}

export interface FrameSnapshot {
  i: number;
  k: Array<{ f: number[] }>;
}

const MAX_REPLAY_FRAMES = 60 * 60 * 5; // safety cap (~15 min at 20Hz)

export class BattleRoom {
  public readonly meta: BattleRoomMeta;
  private readonly peers = new Map<number, BattlePeer>();
  private readonly pendingInputs = new Map<number, number[]>();
  private readonly history: FrameSnapshot[] = [];
  private frameIndex = 0;
  private timer: NodeJS.Timeout | null = null;
  private prepared = false;
  private ended = false;

  constructor(
    meta: BattleRoomMeta,
    private readonly frameIntervalMs: number,
    private readonly logger: Logger,
    private readonly users: UserRepository,
    private readonly battles: BattleRecordRepository,
    private readonly rankings?: RankingRepository,
  ) {
    this.meta = meta;
  }

  public get currentFrame(): number {
    return this.frameIndex;
  }

  public get isEnded(): boolean {
    return this.ended;
  }

  public get peerCount(): number {
    return this.peers.size;
  }

  public addPeer(peer: BattlePeer): void {
    this.peers.set(peer.userId, peer);
    if (!this.prepared && this.peers.size >= 2) {
      this.prepared = true;
      this.broadcast(PUSH_EVENTS.onBattlePrepare, { code: 0, conv: this.meta.conv });
      this.startTicking();
      this.logger.info('BattleRoom started lockstep sync', {
        roomId: this.meta.roomId,
        conv: this.meta.conv,
        frameIntervalMs: this.frameIntervalMs,
      });
    }
  }

  public removePeer(userId: number): void {
    this.peers.delete(userId);
    if (this.peers.size === 0) {
      this.stop();
    }
  }

  public updatePing(userId: number, ping: number, netType: number): { enemyPing: number; netType: number } {
    const self = this.peers.get(userId);
    if (self) {
      self.ping = ping;
      self.netType = netType;
    }
    for (const peer of this.peers.values()) {
      if (peer.userId !== userId) {
        return { enemyPing: peer.ping, netType: peer.netType };
      }
    }
    return { enemyPing: 0, netType: 2 };
  }

  public submitInput(userId: number, keys: number[]): void {
    if (this.ended) return;
    const prev = this.pendingInputs.get(userId) ?? [];
    for (const k of keys) {
      if (typeof k === 'number' && Number.isFinite(k)) {
        prev.push(k >>> 0);
      }
    }
    this.pendingInputs.set(userId, prev);
  }

  public getMissedFrames(fromFrame: number, toFrame?: number): FrameSnapshot[] {
    const start = Math.max(1, fromFrame);
    const end = toFrame !== undefined ? Math.min(this.frameIndex, toFrame) : this.frameIndex;
    if (start > end) return [];
    return this.history.filter((snap) => snap.i >= start && snap.i <= end);
  }

  public finishBattle(reporterUserId: number, payload: Record<string, unknown>): void {
    if (this.ended) return;
    this.ended = true;
    this.stop();

    const gameResultState = Number(payload.gameResultState ?? 0);
    // Convention: 1 = red win, 2 = blue win, 0 = draw/unknown
    const winnerUserId =
      gameResultState === 1
        ? this.meta.redUserId
        : gameResultState === 2
          ? this.meta.blueUserId
          : 0;

    try {
      this.battles.save({
        roomId: this.meta.roomId,
        conv: this.meta.conv,
        matchType: this.meta.matchType,
        scene: this.meta.scene,
        redUserId: this.meta.redUserId,
        blueUserId: this.meta.blueUserId,
        winnerUserId,
        gameResultState,
        summary: {
          reporterUserId,
          ...payload,
        },
        frames: this.history,
      });

      if (winnerUserId > 0) {
        const redWon = winnerUserId === this.meta.redUserId;
        const blueWon = winnerUserId === this.meta.blueUserId;
        this.users.recordMatchOutcome(this.meta.redUserId, this.meta.redHeroIds ?? [], redWon);
        this.users.recordMatchOutcome(this.meta.blueUserId, this.meta.blueHeroIds ?? [], blueWon);
        if (this.rankings && this.meta.matchType === 6) {
          this.rankings.recordMatch(this.meta.redUserId, redWon);
          this.rankings.recordMatch(this.meta.blueUserId, blueWon);
        }
      }
    } catch (err) {
      this.logger.error('Failed to persist battle record', {
        roomId: this.meta.roomId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this.broadcast(PUSH_EVENTS.onBattleEnd, {
      code: 0,
      gameResultState,
      winnerUserId,
      red: payload.red ?? {},
      blue: payload.blue ?? {},
    });
    this.logger.info('BattleRoom ended', {
      roomId: this.meta.roomId,
      conv: this.meta.conv,
      totalFrames: this.frameIndex,
      winnerUserId,
    });
  }

  public setContinueState(userId: number, isContinue: boolean): void {
    const peer = this.peers.get(userId);
    if (peer) peer.continueState = isContinue;

    let redContinue = false;
    let blueContinue = false;
    for (const p of this.peers.values()) {
      if (p.side === 'red') redContinue = p.continueState === true;
      if (p.side === 'blue') blueContinue = p.continueState === true;
    }

    this.broadcast(PUSH_EVENTS.onBattleContinueState, {
      red: { isContinue: redContinue },
      blue: { isContinue: blueContinue },
    });
  }

  public startTicking(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.frameIntervalMs);
  }

  public tick(): void {
    if (this.ended) return;
    this.frameIndex++;

    const redKeys = this.pendingInputs.get(this.meta.redUserId) ?? [];
    const blueKeys = this.pendingInputs.get(this.meta.blueUserId) ?? [];
    this.pendingInputs.clear();

    const frame: FrameSnapshot = {
      i: this.frameIndex,
      k: [{ f: redKeys }, { f: blueKeys }],
    };

    if (this.history.length < MAX_REPLAY_FRAMES) {
      this.history.push(frame);
    }

    this.broadcast(PUSH_EVENTS.onFrameRolesKeyData, {
      i: frame.i,
      k: frame.k,
    });
  }

  public broadcast(route: string, body: Record<string, unknown>): void {
    for (const peer of this.peers.values()) {
      peer.push(route, body);
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
