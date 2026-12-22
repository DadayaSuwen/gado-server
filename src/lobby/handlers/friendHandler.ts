import type { FriendRepository, UserRepository } from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { RoomManager } from '../roomManager.js';
import type { LobbyServer } from '../session.js';

export function registerFriendHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  friends: FriendRepository,
  rooms: RoomManager,
): void {
  lobby.registerHandler(ROUTES.getFriendInfo, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    return {
      code: 0,
      friends: friends.getFriends(session.userId).map((f) => ({
        ...f,
        isOnline: lobby.getSessionByUserId(f.userId) !== undefined,
      })),
      applications: friends.getPendingApplications(session.userId),
      blackList: friends.getBlackList(session.userId),
    };
  });

  lobby.registerHandler(ROUTES.searchFriend, (_session, msg) => {
    const query = String(msg.body.query ?? msg.body.userName ?? msg.body.userId ?? '');
    const results = users.searchByNameOrId(query).map((u) => ({
      userId: u.userId,
      userName: u.userName,
      level: u.level,
      avatarInfo: u.avatarInfo,
      isOnline: lobby.getSessionByUserId(u.userId) !== undefined,
    }));
    return { code: 0, list: results };
  });

  lobby.registerHandler(ROUTES.applyForFriend, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    const ok = targetId > 0 && friends.apply(session.userId, targetId);
    if (ok) {
      lobby.pushToUser(targetId, PUSH_EVENTS.onFriendApply, { fromUserId: session.userId });
    }
    return { code: ok ? 0 : 1 };
  });

  lobby.registerHandler(ROUTES.approveFriendApplication, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const applicantId = Number(msg.body.applicantUserId ?? msg.body.userId) || 0;
    const accept = msg.body.accept === undefined ? true : Boolean(msg.body.accept);
    friends.approve(session.userId, applicantId, accept);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.deleteFriend, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0) friends.removeFriend(session.userId, targetId);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.addToBlackList, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0) friends.setBlocked(session.userId, targetId, true);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.removeFromBlackList, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    if (targetId > 0) friends.setBlocked(session.userId, targetId, false);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.sendInvitation, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const targetId = Number(msg.body.targetUserId ?? msg.body.userId) || 0;
    const room = rooms.getRoomByUser(session.userId);
    if (!room) return { code: 1, errMsg: '不在房间内' };
    const pushed = lobby.pushToUser(targetId, PUSH_EVENTS.onInviteFriend, {
      fromUserId: session.userId,
      roomId: room.roomId,
      mode: room.mode,
    });
    return { code: pushed ? 0 : 1, errMsg: pushed ? undefined : '对方不在线' };
  });

  lobby.registerHandler(ROUTES.replyInvitation, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const accept = Boolean(msg.body.accept);
    const roomId = Number(msg.body.roomId) || 0;
    if (accept && roomId > 0) {
      const { room, error } = rooms.joinRoom(session.userId, roomId);
      if (error || !room) return { code: 1, errMsg: error ?? '加入失败' };
      return { code: 0, ...rooms.serializeRoom(room) };
    }
    return { code: 0 };
  });
}
