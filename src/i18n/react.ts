import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { updateSettings } from '../storage';
import type { Messages } from './locales';
import {
  applyDocumentLocale,
  getCurrentLocale,
  getTranslator,
  initLocaleFromStorage,
  setCurrentLocale,
  subscribeLocale,
} from './store';
import { resolveLocale, type Translator } from './format';
import type { LocaleCode } from './types';

export interface UseI18nResult extends Translator {
  setLocale: (next: LocaleCode) => Promise<void>;
}

export function useI18n(pageTitleKey?: keyof Messages['pages']): UseI18nResult {
  initLocaleFromStorage();
  const locale = useSyncExternalStore(subscribeLocale, getCurrentLocale, getCurrentLocale);
  const translator = getTranslator(locale);

  useEffect(() => {
    const title = pageTitleKey ? translator.m.pages[pageTitleKey] : undefined;
    applyDocumentLocale(locale, title);
  }, [locale, pageTitleKey, translator]);

  const setLocale = useCallback(async (next: LocaleCode) => {
    const resolved = resolveLocale(next);
    setCurrentLocale(resolved);
    await updateSettings({ locale: resolved });
  }, []);

  return {
    ...translator,
    setLocale,
  };
}
