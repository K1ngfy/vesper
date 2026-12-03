/**
 * Vesper 核心类型定义（依据 VESPEER.md 第 5 节）。
 * 本文件为纯 TS，禁止引入任何浏览器 / WXT API，保证可单测。
 */

export interface Scheme {
  id: string;
  name: string;
  isDefault: boolean;
  enabled: boolean;
  rules: Rule[];
  createdAt: number;
  updatedAt: number;
}

export type RuleType = 'keyword' | 'regex' | 'builtin';
export type ReplaceMode = 'fixed' | 'numbered' | 'mask' | 'stable';

export interface Rule {
  id: string;
  type: RuleType;
  enabled: boolean;
  name: string;
  /** keyword=原文; regex=正则源; builtin=检测器 ID */
  pattern: string;
  /** fixed 模式的替换文本; 正则模板可含 $1; numbered 模式下 `n` 会被编号替换 */
  replacement: string;
  mode: ReplaceMode;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regexFlags?: string;
  /** mask 模式保留首尾位数，默认首 1 尾 1 */
  maskKeep?: { head: number; tail: number };
  /** 扩展（文档 4.1 邮箱场景）：mask 模式下对邮箱保留域名，默认关 */
  maskKeepDomain?: boolean;
  /** 简单模式：快速脱敏词（自动命名为词本身并默认采用稳定令牌） */
  quickWord?: boolean;
}

export interface Hit {
  ruleId: string;
  ruleName: string;
  original: string;
  replaced: string;
  index: number;
  /** 原文中的 UTF-16 位置，用于实例撤销和滚动映射。 */
  sourceIndex: number;
  /** 可接替命中的完整替换是否支持还原。 */
  reversible?: boolean;
  /** This hit has an independently scoped stable token. */
  stable?: true;
}

export interface DesensitizeResult {
  output: string;
  hits: Hit[];
  /** 交互预览中被默认优先级压制的命中，保留供撤销时接替。 */
  alternatives?: Hit[];
  /** 占位符 → 原值；仅 numbered/fixed 且可逆的规则产生；mask 不可逆（文档 4.7） */
  mapping: Record<string, string>;
  durationMs: number;
  /** 有效命中总数。仅回传计数或一处命中拆成多个高亮时使用。 */
  hitCount?: number;
  /** 按 ruleId 汇总的命中次数（供 Worker 非预览模式在裁剪 hits 后仍能准确记录匿名本地统计）。 */
  ruleHitCounts?: Record<string, number>;
}

export type SiteMode = 'auto' | 'preview' | 'warn-only';

export type SiteScope = 'list' | 'global';

/** 站点分类（文档 4.4）：预置站点按用途分组，便于用户查找与一键启用 */
export type SiteCategory = 'ai' | 'search' | 'translate' | 'custom';

export interface SiteRule {
  id: string;
  /** 域名匹配模式：精确域名（chatgpt.com，自动覆盖子域）、通配（*.chatgpt.com）或 *（全部站点） */
  host: string;
  /** @deprecated v3 起改用 host；迁移期保留兼容，新数据为空 */
  matchPattern?: string;
  /** 显示名称（可选）；为空时回退到 SITE_DISPLAY_NAMES 或 host */
  name?: string;
  /** 站点分类；预置站点按用途标注，用户新建默认 'custom' */
  category?: SiteCategory;
  schemeId: string;
  enabled: boolean;
  mode: SiteMode;
  selector?: string;
}

/** 内置检测器 ID */
export type BuiltinDetectorId =
  | 'email'
  | 'phone_cn'
  | 'ipv4'
  | 'public_ipv4'
  | 'ipv6'
  | 'mac_address'
  | 'home_username'
  | 'user_host'
  | 'cloud_bucket'
  | 'iban'
  | 'us_ssn'
  | 'passport'
  | 'birthday'
  | 'device_serial'
  | 'openai_key'
  | 'aws_ak'
  | 'github_token'
  | 'google_key'
  | 'slack_token'
  | 'gitlab_token'
  | 'cloud_dev_token'
  | 'crypto_key'
  | 'seed_phrase'
  | 'jwt'
  | 'private_key'
  | 'id_card_cn'
  | 'id_card_cn_strict'
  | 'bank_card_luhn'
  | 'db_conn'
  | 'bearer'
  | 'cookie_auth'
  | 'cjk_secret'
  | 'generic_secret';

export interface DetectorPattern {
  source: string;
  flags: string;
  /**
   * 部分替换：仅替换该捕获组内容（如 db_conn 只换密码段）。
   * 缺省表示替换整个匹配。
   */
  group?: number;
}

export type DetectorCategory = 'credentials' | 'personal' | 'network';

export interface Detector {
  id: BuiltinDetectorId;
  category: DetectorCategory;
  name: string;
  description: string;
  patterns: DetectorPattern[];
  /** 校验实际替换的值，有捕获组时只接收指定组。 */
  validator?: (value: string) => boolean;
  /** 新检测器可显式指定稳定令牌的类型段。 */
  stableKind?: string;
  /** numbered 模式默认占位符模板（`n` 会被编号替换） */
  defaultReplacement: string;
}
