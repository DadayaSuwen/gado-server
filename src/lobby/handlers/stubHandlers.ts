import type { ServerConfig } from '../../config.js';
import type {
  ReportRepository,
  UserMetaRepository,
  UserRepository,
} from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';

export function registerStubHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  meta: UserMetaRepository,
  reports: ReportRepository,
  config: ServerConfig,
): void {
  // Shop: persist owned items and deduct currency
  lobby.registerHandler(ROUTES.buyItem, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const itemId = Number(msg.body.itemId) || 0;
    const currencyId = Number(msg.body.currencyId) || 50002;
    const price = Math.max(0, Number(msg.body.price ?? msg.body.count) || 0);
    if (itemId <= 0) return { code: 1, errMsg: '无效商品' };
    if (price > 0) {
      const currency = users.spendCurrency(session.userId, currencyId, price);
      if (!currency) return { code: 2, errMsg: '货币不足' };
      session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
    }
    const updated = meta.addOwnedItem(session.userId, itemId);
    return {
      code: 0,
      itemId,
      heroSkinInfo: updated.ownedSkins,
      heroAnimInfo: updated.ownedAnims,
      emojiInfo: updated.ownedEmojis,
      uiAnimInfo: updated.ownedUiAnims,
    };
  });

  lobby.registerHandler(ROUTES.buyItems, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const items = Array.isArray(msg.body.items) ? msg.body.items : [];
    for (const raw of items) {
      const obj = raw as Record<string, unknown>;
      const itemId = Number(obj.itemId ?? obj.id) || 0;
      const currencyId = Number(obj.currencyId) || 50002;
      const price = Math.max(0, Number(obj.price ?? obj.currencyCount) || 0);
      if (itemId <= 0) continue;
      if (price > 0) {
        const currency = users.spendCurrency(session.userId, currencyId, price);
        if (!currency) return { code: 2, errMsg: '货币不足' };
        session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
      meta.addOwnedItem(session.userId, itemId);
    }
    const updated = meta.getOrCreate(session.userId);
    return {
      code: 0,
      heroSkinInfo: updated.ownedSkins,
      heroAnimInfo: updated.ownedAnims,
      emojiInfo: updated.ownedEmojis,
      uiAnimInfo: updated.ownedUiAnims,
    };
  });

  // Admin: strictly gated by ADMIN_TOKEN env var
  lobby.registerHandler(ROUTES.forbidManageAdd, (_session, msg) => {
    const token = String(msg.body.adminToken ?? msg.body.token ?? '');
    if (!config.adminToken || token !== config.adminToken) {
      return { code: 403, errMsg: 'Admin API disabled' };
    }
    const targetId = Number(msg.body.userId ?? msg.body.targetUserId) || 0;
    const action = String(msg.body.action ?? 'ban');
    const reason = String(msg.body.reason ?? 'moderation');
    const durationSec = Math.max(0, Number(msg.body.durationSec) || 0);
    if (targetId <= 0) return { code: 1, errMsg: 'Invalid userId' };
    if (action === 'unban') {
      reports.unbanUser(targetId);
    } else {
      reports.banUser(targetId, reason, durationSec);
      const peer = lobby.getSessionByUserId(targetId);
      peer?.close();
    }
    return { code: 0 };
  });
}
