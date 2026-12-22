import type {
  BattleRecordRepository,
  ChatRepository,
  RankingRepository,
  UserMetaRepository,
  UserRepository,
} from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import { buildRankingTops, serializeRankingRecord } from '../payloads.js';
import type { RoomManager } from '../roomManager.js';
import type { LobbyServer } from '../session.js';
import { broadcastWorldRoomInvite } from './chatHandler.js';

export function registerMatchHandlers(
  lobby: LobbyServer,
  rooms: RoomManager,
  users: UserRepository,
  chats: ChatRepository,
  rankings: RankingRepository,
  meta: UserMetaRepository,
  battles: BattleRecordRepository,
): void {
  lobby.registerHandler(ROUTES.createRoom, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const mode =
      typeof msg.body.battleMode === 'number'
        ? msg.body.battleMode
        : typeof msg.body.mode === 'number'
          ? msg.body.mode
          : 1;
    const type = typeof msg.body.type === 'number' ? msg.body.type : 5; // Friend_Match
    const scene = typeof msg.body.scene === 'string' ? msg.body.scene : 'huoyanshan';
    const room = rooms.createRoom(session.userId, mode, type, scene);
    if (!room) return { code: 1, errMsg: '创建房间失败' };
    return { code: 0, roomId: room.roomId, ...rooms.serializeRoom(room) };
  });

  lobby.registerHandler(ROUTES.joinRoom, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const roomId =
      typeof msg.body.roomId === 'number'
        ? msg.body.roomId
        : Number.parseInt(String(msg.body.roomId ?? '0'), 10);
    const { room, error } = rooms.joinRoom(session.userId, roomId);
    if (error || !room) return { code: 1, errMsg: error ?? '加入房间失败' };
    return { code: 0, ...rooms.serializeRoom(room) };
  });

  lobby.registerHandler(ROUTES.leaveRoom, (session) => {
    if (session.userId !== null) {
      rooms.leaveRoom(session.userId);
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.findMatch, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const battleType = typeof msg.body.battleType === 'number' ? msg.body.battleType : 4;
    const mode = typeof msg.body.mode === 'number' ? msg.body.mode : 1;
    const room = rooms.enqueueMatch(session.userId, battleType, mode);
    return { code: 0, matched: room !== null, roomId: room?.roomId ?? 0 };
  });

  lobby.registerHandler(ROUTES.cancelMatch, (session) => {
    if (session.userId !== null) {
      rooms.cancelMatch(session.userId);
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.chooseHero, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const rawIds = Array.isArray(msg.body.heroSkinIds)
      ? msg.body.heroSkinIds.map((x) => Number(x) || 0)
      : typeof msg.body.heroSkinId === 'number'
        ? [msg.body.heroSkinId, 0, 0]
        : [0, 0, 0];
    const rawColors = Array.isArray(msg.body.heroSkinColors)
      ? msg.body.heroSkinColors.map((x) => Number(x) || 1)
      : undefined;
    rooms.chooseHero(session.userId, rawIds, rawColors);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.ready, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const isReady = msg.body.isReady === undefined ? true : Boolean(msg.body.isReady);
    rooms.setReady(session.userId, isReady);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.updateLoadingState, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const progress =
      typeof msg.body.progress === 'number'
        ? msg.body.progress
        : typeof msg.body.loadingProgress === 'number'
          ? msg.body.loadingProgress
          : 100;
    rooms.updateLoadingState(session.userId, progress);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.tcpPing, () => ({
    code: 0,
    ts: Date.now(),
  }));

  lobby.registerHandler(ROUTES.sendBattleEmoji, (session, msg) => {
    if (session.userId === null) return { code: 0 };
    const room = rooms.getRoomByUser(session.userId);
    if (room) {
      rooms.broadcastRoom(room, 'onBattleEmoji', {
        userId: session.userId,
        emojiId: msg.body.emojiId ?? 0,
      });
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.widelyInvite, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const room = rooms.getRoomByUser(session.userId);
    if (!room) return { code: 1, errMsg: '不在房间内' };
    broadcastWorldRoomInvite(lobby, users, chats, session.userId, room.roomId, room.mode);
    return { code: 0, roomId: room.roomId };
  });
  lobby.registerHandler(ROUTES.showNewSeason, () => ({ code: 0, isNewSeason: false }));
  lobby.registerHandler(ROUTES.initRankingInfo, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const rec = rankings.getOrCreate(session.userId);
    const rankingInfo = [serializeRankingRecord(rec)];
    const tops = buildRankingTops([1, 2, 3, 4, 5], users, rankings, meta, session.userId);
    session.push(PUSH_EVENTS.onRankingInfoUpdate, { tops });
    return { code: 0, rankingInfo, rankingTopInfo: tops, tops };
  });
  lobby.registerHandler(ROUTES.getRankingTop, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const tops = buildRankingTops([1, 2, 3, 4, 5], users, rankings, meta, session.userId);
    return { code: 0, rankingTopInfo: tops, tops };
  });
  lobby.registerHandler(ROUTES.matchAiEnd, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const room = rooms.getRoomByUser(session.userId);
    const roomId = room?.roomId ?? 0;
    const matchType = room?.type ?? 4;
    const userId = session.userId;
    const grsArr = Array.isArray(msg.body.grsArr) ? msg.body.grsArr : [];
    // Client GameResultState enum (FightResultManager.WIN_TYPE):
    // LeftWin = 2 (red/human), RightWin = 3 (blue/AI), Drawgame = 4, Invalid = 5
    let redWins = 0;
    let blueWins = 0;
    for (const r of grsArr) {
      const val = Number(r);
      if (val === 2) redWins++;
      else if (val === 3) blueWins++;
    }
    const gameResultState =
      msg.body.gameResultState !== undefined
        ? Number(msg.body.gameResultState)
        : redWins > blueWins
          ? 2
          : blueWins > redWins
            ? 3
            : 4;
    const redWon = gameResultState === 2;
    const winnerUserId = redWon ? userId : gameResultState === 3 ? (room?.blue.userId ?? 0) : 0;

    try {
      battles.save({
        roomId,
        conv: room?.conv ?? 0,
        matchType,
        scene: room?.scene ?? 'huoyanshan',
        redUserId: userId,
        blueUserId: room?.blue.userId ?? 0,
        winnerUserId,
        gameResultState,
        summary: { isAiBattle: true, ...msg.body },
        frames: [],
      });
      users.recordMatchOutcome(userId, room?.red.heroSkinIds ?? [], redWon);
      if (matchType === 6) {
        rankings.recordMatch(userId, redWon);
      }
    } catch {
      // avoid blocking client result screen
    }

    const redBody = (msg.body.red && typeof msg.body.red === 'object' ? msg.body.red : {}) as Record<string, unknown>;
    const battleHighlightIds = Array.isArray(redBody.battleHighlightIds) ? redBody.battleHighlightIds : [];
    const rankingRec = rankings.getOrCreate(userId);
    const endPayload = {
      code: 0,
      gameResultState,
      winnerUserId,
      red: redBody,
      blue: msg.body.blue ?? {},
      battleHighlightIds,
      rankingInfo: [serializeRankingRecord(rankingRec)],
      weeklyInfo: { matchGold: 0 },
    };
    session.push(PUSH_EVENTS.onBattleEnd, endPayload);

    if (room) {
      rooms.leaveRoom(userId);
    }

    // Workaround for a client bug in UIQualifyResultView:OnEnable() which unconditionally calls
    // KcpNetworkManager:send('battleContinue') even for AI ranked matches where kcpNetWork is nil,
    // leaving NetWaitViewManager's spinner stuck forever. FightMatchManager:onLeaveBattle clears it
    // without closing UIQualifyResult when UIQualifyResult is open.
    if (matchType === 6) {
      const clearTimer = setTimeout(() => {
        if (!rooms.getRoomByUser(userId)) {
          lobby.pushToUser(userId, PUSH_EVENTS.onLeaveBattle, { roomId, userId, to: 1 });
        }
      }, 600);
      clearTimer.unref?.();
    }
    return endPayload;
  });
}
