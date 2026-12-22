import type {
  ChatMessageRecord,
  ChatRepository,
  ReportRepository,
  UserRepository,
} from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';
import { buildClientUserSummary, type ClientUserSummary } from '../userSummary.js';

export function friendChannelKey(a: number, b: number): string {
  return `${Math.min(a, b)}_${Math.max(a, b)}`;
}

interface ChatChannelPayload {
  chId: number;
  chKey: string;
  userArr: ClientUserSummary[];
  chatArr: Array<{
    userId: number;
    users: number[];
    chat: {
      chatMsgId: number;
      chatTypeId: number;
      content: string;
      params: Array<string | number>;
      timestamp: number;
    };
  }>;
}

function buildChannelPayload(
  chId: number,
  chKey: string,
  messages: ChatMessageRecord[],
  users: UserRepository,
  lobby: LobbyServer,
  extraUserIds: number[] = [],
): ChatChannelPayload {
  const userIds = new Set<number>(extraUserIds);
  for (const m of messages) {
    if (m.senderId > 0) userIds.add(m.senderId);
    if (m.receiverId > 0) userIds.add(m.receiverId);
  }

  const userArr: ClientUserSummary[] = [];
  for (const uid of userIds) {
    const u = users.findById(uid);
    if (u) {
      userArr.push(buildClientUserSummary(u, lobby.getSessionByUserId(uid) !== undefined));
    }
  }

  return {
    chId,
    chKey,
    userArr,
    chatArr: messages.map((m) => ({
      userId: m.senderId,
      users: m.receiverId > 0 ? [m.senderId, m.receiverId] : [],
      chat: {
        chatMsgId: m.msgId,
        chatTypeId: m.chatTypeId,
        content: m.content,
        params: m.params,
        timestamp: Math.floor(m.createdAt / 1000),
      },
    })),
  };
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function broadcastWorldRoomInvite(
  lobby: LobbyServer,
  users: UserRepository,
  chats: ChatRepository,
  hostUserId: number,
  roomId: number,
  mode: number,
): void {
  const chatTypeId = mode === 3 ? 4 : 2;
  const content = mode === 3 ? `我在房间${roomId}发起了3V3的挑战邀请！` : `我在房间${roomId}发起了1V1的挑战邀请！`;
  const msg = chats.append({
    chId: 1,
    chKey: '1',
    senderId: hostUserId,
    chatTypeId,
    content,
    params: [roomId, roomId],
  });
  const channel = buildChannelPayload(1, '1', [msg], users, lobby, [hostUserId]);
  const payload = {
    timestamp: nowSeconds(),
    chatInfo: [channel],
  };
  lobby.forEachOnlineSession((s) => {
    if (msg.msgId > s.lastWorldChatMsgId) {
      s.lastWorldChatMsgId = msg.msgId;
    }
    s.push(PUSH_EVENTS.onChatInfo, payload);
  });
}

export function registerChatHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  chats: ChatRepository,
  reports: ReportRepository,
): void {
  lobby.registerHandler(ROUTES.getLatestChatMsgId, () => {
    const latest = chats.getLatestWorldMsgId();
    return {
      code: 0,
      chatMsgId: latest,
      latestMsgId: latest,
    };
  });

  lobby.registerHandler(ROUTES.getChatInfo, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };

    const requested = new Set<number>();
    if (typeof msg.body.chId === 'number') {
      requested.add(msg.body.chId);
    }
    if (Array.isArray(msg.body.chIds)) {
      for (const id of msg.body.chIds) {
        if (typeof id === 'number') requested.add(id);
      }
    }
    if (requested.size === 0) {
      requested.add(1);
    }

    const channels: ChatChannelPayload[] = [];
    if (requested.has(1)) {
      const worldMsgs = chats
        .listWorld(50)
        .filter((m) => m.msgId > session.lastWorldChatMsgId);
      if (worldMsgs.length > 0) {
        const maxId = worldMsgs[worldMsgs.length - 1].msgId;
        session.lastWorldChatMsgId = Math.max(session.lastWorldChatMsgId, maxId);
        channels.push(buildChannelPayload(1, '1', worldMsgs, users, lobby));
      }
    }
    if (requested.has(2)) {
      const friendMsgs = chats
        .listFriendChannelsForUser(session.userId, 30)
        .filter((m) => m.msgId > session.lastFriendChatMsgId);
      if (friendMsgs.length > 0) {
        const maxId = friendMsgs.reduce((max, m) => Math.max(max, m.msgId), session.lastFriendChatMsgId);
        session.lastFriendChatMsgId = maxId;
        const grouped = new Map<string, ChatMessageRecord[]>();
        for (const m of friendMsgs) {
          const list = grouped.get(m.chKey) ?? [];
          list.push(m);
          grouped.set(m.chKey, list);
        }
        for (const [chKey, msgs] of grouped.entries()) {
          channels.push(buildChannelPayload(2, chKey, msgs, users, lobby));
        }
      }
    }

    if (channels.length > 0) {
      session.push(PUSH_EVENTS.onChatInfo, {
        timestamp: nowSeconds(),
        chatInfo: channels,
      });
    }
    return { code: 0, chatList: [] };
  });

  lobby.registerHandler(ROUTES.sendChatInfo, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const chId = Number(msg.body.chId) || 1;
    const rawContent = typeof msg.body.content === 'string' ? msg.body.content.trim() : '';
    if (!rawContent) return { code: 1, errMsg: '消息不能为空' };
    const content = rawContent.slice(0, 200);

    if (chId === 2) {
      const receiverUid = Number(msg.body.receiverUid ?? msg.body.receiverId ?? msg.body.userId) || 0;
      if (receiverUid <= 0 || !users.findById(receiverUid)) {
        return { code: 1, errMsg: '接收者不存在' };
      }
      const chKey = friendChannelKey(session.userId, receiverUid);
      const saved = chats.append({
        chId: 2,
        chKey,
        senderId: session.userId,
        receiverId: receiverUid,
        chatTypeId: 1,
        content,
        params: [content],
      });
      const payload = {
        timestamp: nowSeconds(),
        chatInfo: [buildChannelPayload(2, chKey, [saved], users, lobby, [session.userId, receiverUid])],
      };
      session.lastFriendChatMsgId = Math.max(session.lastFriendChatMsgId, saved.msgId);
      session.push(PUSH_EVENTS.onChatInfo, payload);
      if (receiverUid !== session.userId) {
        const peer = lobby.getSessionByUserId(receiverUid);
        if (peer) {
          peer.lastFriendChatMsgId = Math.max(peer.lastFriendChatMsgId, saved.msgId);
          peer.push(PUSH_EVENTS.onChatInfo, payload);
        }
      }
      return { code: 0, chatMsgId: saved.msgId };
    }

    // Default: World channel (chId === 1)
    const saved = chats.append({
      chId: 1,
      chKey: '1',
      senderId: session.userId,
      chatTypeId: 1,
      content,
      params: [content],
    });
    const payload = {
      timestamp: nowSeconds(),
      chatInfo: [buildChannelPayload(1, '1', [saved], users, lobby, [session.userId])],
    };
    lobby.forEachOnlineSession((s) => {
      if (saved.msgId > s.lastWorldChatMsgId) {
        s.lastWorldChatMsgId = saved.msgId;
      }
      s.push(PUSH_EVENTS.onChatInfo, payload);
    });
    return { code: 0, chatMsgId: saved.msgId };
  });

  lobby.registerHandler(ROUTES.tipOff, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.userId ?? msg.body.targetUserId) || 0;
    const reason = String(msg.body.reason ?? msg.body.content ?? 'in-game report');
    if (targetId > 0) {
      reports.create(session.userId, targetId, reason);
    }
    return { code: 0 };
  });
}
