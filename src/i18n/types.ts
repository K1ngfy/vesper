export const SUPPORTED_LOCALES = [
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'pt',
  'ru',
] as const;

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: LocaleCode = 'en';

export type LocaleDirection = 'ltr' | 'rtl';

export interface LocaleMeta {
  code: LocaleCode;
  nativeName: string;
  dir: LocaleDirection;
}

export interface PluralMessage {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export type MessageLeaf = string | PluralMessage;

export type ImportValidationErrorCode =
  | 'invalidJsonObject'
  | 'notVesperFile'
  | 'unsupportedVersion'
  | 'invalidSettings'
  | 'missingSchemes'
  | 'invalidScheme'
  | 'invalidRule'
  | 'unknownBuiltin'
  | 'invalidRegex'
  | 'missingSites'
  | 'invalidSite';
