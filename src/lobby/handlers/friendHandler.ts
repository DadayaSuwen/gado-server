import type { FriendEntry, FriendRepository, UserRepository } from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { RoomManager } from '../roomManager.js';
import type { LobbyServer } from '../session.js';
import { buildClientUserSummary, type ClientUserSummary } from '../userSummary.js';

export interface FriendBundle {
  friendInfo: ClientUserSummary[];
  applyInfo: ClientUserSummary[];
  blackListInfo: ClientUserSummary[];
  recentChatInfo: ClientUserSummary[];
  recentBattleInfo: ClientUserSummary[];
}

function hydrateFriendEntries(
  entries: FriendEntry[],
  users: UserRepository,
  lobby: LobbyServer,
): ClientUserSummary[] {
  const list: ClientUserSummary[] = [];
  for (const e of entries) {
    const u = users.findById(e.userId);
    if (u) {
      list.push(buildClientUserSummary(u, lobby.getSessionByUserId(e.userId) !== undefined));
    }
  }
  return list;
}

export function buildFriendBundle(
  userId: number,
  users: UserRepository,
  friends: FriendRepository,
  lobby: LobbyServer,
): FriendBundle {
  return {
    friendInfo: hydrateFriendEntries(friends.getFriends(userId), users, lobby),
    applyInfo: hydrateFriendEntries(friends.getPendingApplications(userId), users, lobby),
    blackListInfo: hydrateFriendEntries(friends.getBlackList(userId), users, lobby),
    recentChatInfo: [],
    recentBattleInfo: [],
  };
}

export function notifyFriendsStatusChange(
  lobby: LobbyServer,
  users: UserRepository,
  friends: FriendRepository,
  userId: number,
  isOnline: boolean,
): void {
  const selfUser = users.findById(userId);
  if (!selfUser) return;
  const summary = buildClientUserSummary(selfUser, isOnline);
  const friendList = friends.getFriends(userId);
  for (const f of friendList) {
    lobby.pushToUser(f.userId, PUSH_EVENTS.onFriendInfo, {
      friendInfo: [summary],
    });
  }
}

export function registerFriendHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  friends: FriendRepository,
  rooms: RoomManager,
): void {
  const pendingInvites = new Map<string, number>();

  const buildSummary = (userId: number): ClientUserSummary | null => {
    const u = users.findById(userId);
    if (!u) return null;
    return buildClientUserSummary(u, lobby.getSessionByUserId(userId) !== undefined);
  };

  lobby.registerHandler(ROUTES.getFriendInfo, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    return {
      code: 0,
      ...buildFriendBundle(session.userId, users, friends, lobby),
    };
  });

  lobby.registerHandler(ROUTES.searchFriend, (_session, msg) => {
    const query = String(msg.body.query ?? msg.body.userName ?? msg.body.userId ?? '');
    const list = users
      .searchByNameOrId(query)
      .map((u) => buildClientUserSummary(u, lobby.getSessionByUserId(u.userId) !== undefined));
    return { code: 0, list };
  });

  lobby.registerHandler(ROUTES.applyForFriend, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId <= 0 || targetId === session.userId) {
      return { code: 1, errMsg: '无法添加自己' };
    }
    const targetUser = users.findById(targetId);
    if (!targetUser) {
      return { code: 1, errMsg: '用户不存在' };
    }
    const ok = friends.apply(session.userId, targetId);
    if (ok) {
      const selfSummary = buildSummary(session.userId);
      if (selfSummary) {
        lobby.pushToUser(targetId, PUSH_EVENTS.onFriendApply, {
          applyInfo: [selfSummary],
        });
      }
    }
    return { code: ok ? 0 : 1 };
  });

  lobby.registerHandler(ROUTES.approveFriendApplication, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const applicantId = Number(msg.body.applicantUserId ?? msg.body.userId) || 0;
    const accept =
      msg.body.isAccept !== undefined
        ? Boolean(msg.body.isAccept)
        : msg.body.accept !== undefined
          ? Boolean(msg.body.accept)
          : true;
    if (applicantId <= 0) return { code: 1, errMsg: '参数错误' };

    friends.approve(session.userId, applicantId, accept);

    const applicantSummary = buildSummary(applicantId);
    const selfSummary = buildSummary(session.userId);

    if (applicantSummary) {
      session.push(PUSH_EVENTS.onRemoveFriendInfo, {
        applyInfo: [applicantSummary],
      });
    }
    if (accept) {
      if (applicantSummary) {
        session.push(PUSH_EVENTS.onFriendInfo, {
          friendInfo: [applicantSummary],
        });
      }
      if (selfSummary) {
        lobby.pushToUser(applicantId, PUSH_EVENTS.onFriendInfo, {
          friendInfo: [selfSummary],
        });
      }
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.deleteFriend, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0) {
      friends.removeFriend(session.userId, targetId);
      const targetSummary = buildSummary(targetId);
      const selfSummary = buildSummary(session.userId);
      if (targetSummary) {
        session.push(PUSH_EVENTS.onRemoveFriendInfo, { friendInfo: [targetSummary] });
      }
      if (selfSummary) {
        lobby.pushToUser(targetId, PUSH_EVENTS.onRemoveFriendInfo, { friendInfo: [selfSummary] });
      }
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.addToBlackList, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0 && users.findById(targetId)) {
      friends.removeFriend(session.userId, targetId);
      friends.setBlocked(session.userId, targetId, true);
      const targetSummary = buildSummary(targetId);
      const selfSummary = buildSummary(session.userId);
      if (targetSummary) {
        session.push(PUSH_EVENTS.onRemoveFriendInfo, { friendInfo: [targetSummary] });
        session.push(PUSH_EVENTS.onFriendInfo, { blackListInfo: [targetSummary] });
      }
      if (selfSummary) {
        lobby.pushToUser(targetId, PUSH_EVENTS.onRemoveFriendInfo, { friendInfo: [selfSummary] });
      }
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.removeFromBlackList, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0) {
      friends.setBlocked(session.userId, targetId, false);
      const targetSummary = buildSummary(targetId);
      if (targetSummary) {
        session.push(PUSH_EVENTS.onRemoveFriendInfo, { blackListInfo: [targetSummary] });
      }
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.sendInvitation, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId <= 0 || !users.findById(targetId)) {
      return { code: 1, errMsg: '用户不存在' };
    }
    if (!lobby.getSessionByUserId(targetId)) {
      return { code: 1, errMsg: '对方不在线' };
    }

    let room = rooms.getRoomByUser(session.userId);
    if (!room) {
      room = rooms.createRoom(session.userId, 1, 5) ?? undefined;
    }
    if (!room) {
      return { code: 1, errMsg: '创建房间失败' };
    }

    pendingInvites.set(`${session.userId}:${targetId}`, room.roomId);

    const senderSummary = buildSummary(session.userId);
    const targetSummary = buildSummary(targetId);

    if (senderSummary) {
      lobby.pushToUser(targetId, PUSH_EVENTS.onInvitation, {
        senderArr: [{ ...senderSummary, roomId: room.roomId, mode: room.mode }],
      });
    }
    if (targetSummary) {
      session.push(PUSH_EVENTS.onInvitation, {
        receiverArr: [{ ...targetSummary, roomId: room.roomId, mode: room.mode }],
      });
    }
    return { code: 0, roomId: room.roomId };
  });

  lobby.registerHandler(ROUTES.replyInvitation, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const senderId = Number(msg.body.userId ?? msg.body.fromUserId ?? msg.body.senderUserId) || 0;
    const accept =
      msg.body.isAccept !== undefined ? Boolean(msg.body.isAccept) : Boolean(msg.body.accept);

    const inviteKey = `${senderId}:${session.userId}`;
    const storedRoomId = pendingInvites.get(inviteKey);
    pendingInvites.delete(inviteKey);

    const senderSummary = senderId > 0 ? buildSummary(senderId) : null;
    const selfSummary = buildSummary(session.userId);

    if (senderSummary) {
      session.push(PUSH_EVENTS.onRemoveInvitation, { senderArr: [senderSummary] });
    }
    if (selfSummary && senderId > 0) {
      lobby.pushToUser(senderId, PUSH_EVENTS.onRemoveInvitation, { receiverArr: [selfSummary] });
    }

    if (!accept) {
      return { code: 0 };
    }

    const roomId =
      storedRoomId ??
      (senderId > 0 ? rooms.getRoomByUser(senderId)?.roomId : undefined) ??
      (Number(msg.body.roomId) || 0);

    if (!roomId || roomId <= 0) {
      return { code: 1, errMsg: '房间已解散' };
    }

    const { room, error } = rooms.joinRoom(session.userId, roomId);
    if (error || !room) {
      return { code: 1, errMsg: error ?? '加入失败' };
    }
    return { code: 0, ...rooms.serializeRoom(room) };
  });
}
