import { ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';

/**
 * Phase C extension stubs for Shop and Admin domains.
 * Returning code: 0 prevents client errors until full business logic is implemented.
 */
export function registerStubHandlers(lobby: LobbyServer): void {
  // Shop (Phase C: catalog validation & currency deduction)
  lobby.registerHandler(ROUTES.buyItem, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.buyItems, () => ({ code: 0 }));

  // Admin (Phase C: RBAC-protected moderation tools)
  lobby.registerHandler(ROUTES.forbidManageAdd, () => ({ code: 403, errMsg: 'Admin API disabled' }));
}
