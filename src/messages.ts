/**
 * 类型化消息契约（VESPEER.md 第 6 节）。
 * content script 不直接读 storage 中的敏感数据，一律经 background 路由。
 */
import type { DesensitizeResult, Scheme, SiteRule } from './core/types';
import type { UpdateState } from './core/update';
import type { LocaleCode } from './i18n/types';

import {
  acceptedStableTokens,
  applyCommittedTokens,
  stableTokensIn,
  type StableToken,
} from './core/tokenization';
import type { ScopeList, ScopeRestore, StableSnapshot } from './storage/stable-vault';

interface VaultResponses {
  PREPARE_STABLE: StableSnapshot;
  COMMIT_STABLE: Record<string, string>;
  NEW_RESTORE_SCOPE: string;
  LIST_RESTORE_SCOPES: ScopeList;
  RESTORE_SCOPE: ScopeRestore;
  CLEAR_RESTORE_SCOPE: boolean;
}

export interface PendingRestore {
  text: string;
  scopeId?: string;
}

export const ENGINE_PORT = 'vesper-engine';

export type Message =
  | { type: 'PREPARE_STABLE'; schemeId: string }
  | {
      type: 'COMMIT_STABLE';
      schemeId: string;
      scopeId: string;
      entries: StableToken[];
      blockedTokens: string[];
    }
  | { type: 'NEW_RESTORE_SCOPE'; schemeId: string; pageScopeId?: string }
  | { type: 'LIST_RESTORE_SCOPES'; schemeId: string }
  | { type: 'RESTORE_SCOPE'; scopeId: string; text: string }
  | { type: 'CLEAR_RESTORE_SCOPE'; scopeId: string }
  | { type: 'GET_ACTIVE_SCHEME' }
  | { type: 'GET_SCHEMES' }
  | { type: 'SET_ACTIVE_SCHEME'; schemeId: string }
  | { type: 'GET_SITE_STATE'; url: string }
  | { type: 'INCREMENT_COUNT'; by?: number }
  | { type: 'GET_DAILY_COUNT' }
  | { type: 'RECORD_MAPPING'; schemeId: string; mapping: Record<string, string> }
  | {
      type: 'RECORD_STATS';
      schemeId: string;
      site: string;
      ruleHitCounts: Record<string, number>;
    }
  | { type: 'REFRESH_SITE_REGISTRATIONS' }
  | { type: 'ENSURE_ENGINE' }
  | { type: 'CHECK_UPDATE' }
  | { type: 'OPEN_WORKBENCH' }
  | { type: 'OPEN_SIDE_PANEL_FALLBACK'; windowId?: number }
  | { type: 'VERIFY_SIDE_PANEL_OPENED'; windowId?: number }
  | { type: 'PING_NATIVE_SIDE_PANEL' };

export type VaultMessage = Extract<Message, { type: keyof VaultResponses }>;

export type SiteStatus = 'enabled' | 'unconfigured' | 'no-permission' | 'disabled';

export interface SiteStateResponse {
  status: SiteStatus;
  site?: SiteRule;
  scheme?: Scheme;
  showPasteTextPreview?: boolean;
  locale?: LocaleCode;
}

export type MessageResponse<M extends Message> = M['type'] extends keyof VaultResponses
  ? VaultResponses[M['type']] | undefined
  : M extends { type: 'GET_ACTIVE_SCHEME' }
    ? Scheme | null
    : M extends { type: 'GET_SCHEMES' }
      ? Scheme[]
      : M extends { type: 'GET_SITE_STATE' }
        ? SiteStateResponse
        : M extends { type: 'ENSURE_ENGINE' }
          ? boolean
          : M extends { type: 'CHECK_UPDATE' }
            ? UpdateState
            : M extends { type: 'PING_NATIVE_SIDE_PANEL' }
              ? { visible: boolean; isArc?: boolean }
              : M extends { type: 'INCREMENT_COUNT' } | { type: 'GET_DAILY_COUNT' }
                ? number
                : void;

export async function sendMessage<M extends Message>(msg: M): Promise<MessageResponse<M>> {
  return (await chrome.runtime.sendMessage(msg)) as MessageResponse<M>;
}

export async function prepareStable(schemeId: string): Promise<StableSnapshot> {
  const scope = await sendMessage({ type: 'PREPARE_STABLE', schemeId });
  if (!scope) throw new Error('stable-scope-unavailable');
  return scope;
}

export async function commitStableResult(
  original: string,
  result: DesensitizeResult,
  schemeId: string,
  scopeId?: string,
): Promise<string> {
  const entries = acceptedStableTokens(result.hits);
  if (!entries.length) return result.output;
  if (!scopeId) throw new Error('stable-scope-unavailable');
  const replacements = await sendMessage({
    type: 'COMMIT_STABLE',
    schemeId,
    scopeId,
    entries,
    blockedTokens: [...stableTokensIn(original)],
  });
  if (!replacements) throw new Error('stable-scope-commit-failed');
  return applyCommittedTokens(result.output, result.hits, replacements);
}
