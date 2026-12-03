import { createTranslator, getLocaleDirection, resolveLocale, type Translator } from './format';
import { DEFAULT_LOCALE, type LocaleCode } from './types';

let currentLocale: LocaleCode = DEFAULT_LOCALE;
let currentTranslator: Translator = createTranslator(DEFAULT_LOCALE);
const listeners = new Set<() => void>();

let storageInitialized = false;

export function getCurrentLocale(): LocaleCode {
  return currentLocale;
}

export function getTranslator(locale?: LocaleCode): Translator {
  if (!locale) return currentTranslator;
  if (locale === currentLocale) return currentTranslator;
  return createTranslator(resolveLocale(locale));
}

export function setCurrentLocale(next: unknown): LocaleCode {
  const resolved = resolveLocale(next);
  if (resolved === currentLocale) return resolved;
  currentLocale = resolved;
  currentTranslator = createTranslator(resolved);
  for (const listener of listeners) {
    listener();
  }
  return resolved;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyDocumentLocale(locale: LocaleCode, pageTitle?: string): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = locale;
  root.dir = getLocaleDirection(locale);
  if (pageTitle) {
    document.title = pageTitle;
  }
}

export function initLocaleFromStorage(): void {
  if (storageInitialized) return;
  storageInitialized = true;
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  void chrome.storage.local
    .get('vesper:settings')
    .then((obj) => {
      const settings = obj['vesper:settings'] as { locale?: unknown } | undefined;
      setCurrentLocale(resolveLocale(settings?.locale));
    })
    .catch(() => {});

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !changes['vesper:settings']) return;
    const nextSettings = changes['vesper:settings'].newValue as { locale?: unknown } | undefined;
    setCurrentLocale(resolveLocale(nextSettings?.locale));
  });
}
