export {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type ImportValidationErrorCode,
  type LocaleCode,
  type LocaleDirection,
  type LocaleMeta,
  type MessageLeaf,
  type PluralMessage,
} from './types';
export { LOCALE_LIST, LOCALE_MESSAGES, type Messages } from './locales';
export {
  createTranslator,
  formatDateTime,
  formatNumber,
  formatPluralMessage,
  formatShortDate,
  formatTemplate,
  getLocaleDirection,
  getMessages,
  isSupportedLocale,
  resolveLocale,
  resolveMessageValue,
  type Translator,
} from './format';
export {
  applyDocumentLocale,
  getCurrentLocale,
  getTranslator,
  initLocaleFromStorage,
  setCurrentLocale,
  subscribeLocale,
} from './store';
export { useI18n, type UseI18nResult } from './react';

import { getTranslator } from './store';

/**
 * Convenience getter for non-React callers; always returns the current locale's message tree.
 */
export const t = new Proxy({} as import('./locales').Messages, {
  get(_target, prop) {
    return Reflect.get(getTranslator().m, prop);
  },
});
