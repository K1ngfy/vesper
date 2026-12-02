/**
 * 内置检测器注册表。
 * 正则集中维护在本文件，便于审计与站点无关性验证。
 *
 * 设计要点：
 * - 每个检测器可含多条 pattern；`group` 表示"只替换该捕获组"（部分替换），
 *   用于 db_conn / bearer / generic_secret 这类只需抹掉值、保留上下文的场景。
 * - 所有正则均在 value 字符类中排除 \uE000/\uE001（引擎内部令牌），
 *   与引擎的"含令牌即跳过"双保险，杜绝二次替换。
 * - 可选的 validator 在本地校验正则匹配出的值。
 */
import { zhCN } from '../i18n/zh-CN';
import type { Detector, BuiltinDetectorId } from './types';

const detectorText = zhCN.detectors;

function passesLuhn(value: string): boolean {
  if (/^(\d)\1+$/.test(value)) return false;
  let sum = 0;
  for (let i = value.length - 1; i >= 0; i -= 1) {
    const digit = Number(value[i]);
    const weighted = (value.length - i) % 2 === 0 ? digit * 2 : digit;
    sum += weighted > 9 ? weighted - 9 : weighted;
  }
  return sum % 10 === 0;
}

// GB/T 2260 的省级地区前缀。历史县级代码可能随区划调整变化。
const ID_REGION_PREFIX = /^(?:1[1-5]|2[1-3]|3[1-7]|4[1-6]|5[0-4]|6[1-5]|71|8[12])/;
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_DIGITS = '10X98765432';

function isValidChineseId(value: string): boolean {
  if (!ID_REGION_PREFIX.test(value)) return false;
  const birth = value.slice(6, 14);
  const date = new Date(birth.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'));
  if (
    birth.startsWith('0000') ||
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10).replace(/-/g, '') !== birth ||
    date.getTime() > Date.now()
  ) {
    return false;
  }
  const sum = ID_WEIGHTS.reduce((total, weight, i) => total + Number(value[i]) * weight, 0);
  return ID_CHECK_DIGITS[sum % 11] === value[17]?.toUpperCase();
}

const NON_SECRET_LITERALS = new Set(['null', 'true', 'false', 'undefined', 'none', 'nil', 'nan']);

function isValidAssignedSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || !/[A-Za-z0-9]/.test(trimmed)) return false;
  if (/^\*{3,}$|^x{3,}$|^\.{3,}$/i.test(trimmed)) return false;
  if (/^<[^>]+>$|^\$\{[^}]+\}$|^\{\{[^}]+\}\}$/.test(trimmed)) return false;
  return !NON_SECRET_LITERALS.has(trimmed.toLowerCase());
}

export const DETECTORS: Record<BuiltinDetectorId, Detector> = {
  email: {
    id: 'email',
    name: '邮箱',
    description: '识别 name@company.com 形式的邮箱地址',
    patterns: [
      {
        source:
          '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\\.[A-Za-z]{2,63}(?![A-Za-z0-9-])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[EMAIL_n]',
  },

  phone_cn: {
    id: 'phone_cn',
    name: '中国手机号',
    description: '1 开头的 11 位手机号，支持 +86 前缀及空格/连字符分隔',
    // 前后断言防止误匹配更长数字串（如 18 位身份证号）的片段
    patterns: [
      { source: '(?<!\\d)(?:\\+86[\\s-]?)?1[3-9]\\d[\\s-]?\\d{4}[\\s-]?\\d{4}(?!\\d)', flags: 'g' },
    ],
    defaultReplacement: '[PHONE_n]',
  },

  ipv4: {
    id: 'ipv4',
    name: 'IPv4 地址',
    description: '点分十进制 IPv4，含 0-255 范围约束',
    patterns: [
      {
        source:
          '(?<![\\d.])(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}(?![\\d.])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[IP_n]',
  },

  openai_key: {
    id: 'openai_key',
    name: 'OpenAI 风格 Key',
    description: 'sk-... / sk-proj-... 形式的 API Key',
    patterns: [{ source: '\\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\\b', flags: 'g' }],
    defaultReplacement: '[API_KEY_n]',
  },

  aws_ak: {
    id: 'aws_ak',
    name: 'AWS Access Key',
    description: 'AKIA/ASIA 开头 + 16 位大写字母数字',
    patterns: [{ source: '\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b', flags: 'g' }],
    defaultReplacement: '[AWS_KEY_n]',
  },

  github_token: {
    id: 'github_token',
    name: 'GitHub Token',
    description: 'ghp_/gho_ 等经典 Token 与 github_pat_ 细粒度 Token',
    patterns: [
      {
        source: '\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\\b|\\bgithub_pat_[A-Za-z0-9_]{16,}\\b',
        flags: 'g',
      },
    ],
    defaultReplacement: '[TOKEN_n]',
  },

  google_key: {
    id: 'google_key',
    ...detectorText.google_key,
    patterns: [{ source: '(?<![\\w-])AIza[\\w-]{35}(?![\\w-])', flags: 'g' }],
    defaultReplacement: '[GOOGLE_KEY_n]',
    stableKind: 'GOOGLE_KEY',
  },

  slack_token: {
    id: 'slack_token',
    ...detectorText.slack_token,
    patterns: [
      {
        source:
          '(?<![\\w-])(?:' +
          'xoxb-\\d{8,14}(?:-\\d{8,14})?-[A-Za-z0-9]{18,34}|' +
          'xoxp(?:-\\d{8,14}){3}-[A-Za-z0-9-]{28,34}|' +
          'xox[ar]-(?:\\d-)?[A-Za-z0-9]{8,48}|' +
          'xox[os](?:-\\d{8,14}){3}-[A-Fa-f0-9]{16,64}' +
          ')(?![\\w-])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[SLACK_TOKEN_n]',
    stableKind: 'SLACK_TOKEN',
  },

  gitlab_token: {
    id: 'gitlab_token',
    ...detectorText.gitlab_token,
    patterns: [
      {
        source:
          '(?<![\\w-])(?:glpat-[\\w-]{27,300}\\.[0-9a-z]{9}|(?:glpat|gldt)-[\\w-]{20}|glptt-[0-9a-f]{40})(?![\\w-])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[GITLAB_TOKEN_n]',
    stableKind: 'GITLAB_TOKEN',
  },

  jwt: {
    id: 'jwt',
    name: 'JWT',
    description: 'eyJ 开头的三段式 JSON Web Token',
    patterns: [
      {
        source: '\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}\\b',
        flags: 'g',
      },
    ],
    defaultReplacement: '[JWT_n]',
  },

  private_key: {
    id: 'private_key',
    name: '私钥块',
    description: '-----BEGIN ... PRIVATE KEY----- 整块（含多行）',
    patterns: [
      {
        source:
          '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----',
        flags: 'g',
      },
    ],
    defaultReplacement: '[PRIVATE_KEY]',
  },

  id_card_cn: {
    id: 'id_card_cn',
    name: '中国身份证号',
    description: '18 位身份证号（末位可为 X），宽松匹配不校验校验码',
    patterns: [{ source: '(?<!\\d)\\d{17}[\\dXx](?!\\d)', flags: 'g' }],
    defaultReplacement: '[ID_n]',
  },

  id_card_cn_strict: {
    id: 'id_card_cn_strict',
    ...detectorText.id_card_cn_strict,
    patterns: [{ source: '(?<![\\w-])\\d{17}[\\dXx](?![\\w-])', flags: 'g' }],
    validator: isValidChineseId,
    defaultReplacement: '[ID_CARD_n]',
    stableKind: 'ID_CARD',
  },

  bank_card_luhn: {
    id: 'bank_card_luhn',
    ...detectorText.bank_card_luhn,
    patterns: [{ source: '(?<![\\w-])(?<!\\d\\.)[1-9]\\d{15,18}(?![\\w-]|\\.\\d)', flags: 'g' }],
    validator: passesLuhn,
    defaultReplacement: '[BANK_CARD_n]',
    stableKind: 'BANK_CARD',
  },

  db_conn: {
    id: 'db_conn',
    name: '连接串密码',
    description: 'password=... 与 ://user:pass@host 中的密码段（仅替换密码）',
    patterns: [
      // 无引号 key=value / "password": value 形式：仅替换值（第 2 组），排除换行及对象/数组/括号结构定界符
      {
        source: '(password[\'"]?[ \\t]*[=:][ \\t]*)([^\\s\'",;{}\\[\\]()\\uE000-\\uE019]+)',
        flags: 'gi',
        group: 2,
      },
      // 带引号 key="value" / "password": "value" 形式：允许值内含分号、逗号、空格（第 3 组）
      {
        source:
          '(password[\'"]?[ \\t]*[=:][ \\t]*)([\'"])((?:\\\\.|(?!\\2)[^\\r\\n\\uE000-\\uE019])+)\\2',
        flags: 'gi',
        group: 3,
      },
      // URL 形式：仅替换 user:pass@ 中的 pass（第 2 组）；排除 / 避免带端口 URL 路径含 @ 误报
      {
        source: '(://[^:\\s/@]+:)([^@/\\s\\uE000-\\uE019]+)(@)',
        flags: 'g',
        group: 2,
      },
    ],
    validator: isValidAssignedSecret,
    defaultReplacement: '[PASSWORD_n]',
  },

  bearer: {
    id: 'bearer',
    name: 'Bearer Token',
    description: 'Authorization: Bearer ... 的 token 段（仅替换 token）',
    patterns: [
      {
        source: '(Authorization[\'"]?\\s*:\\s*[\'"]?Bearer\\s+)([A-Za-z0-9._~+/=\\-]+)',
        flags: 'gi',
        group: 2,
      },
    ],
    defaultReplacement: '[TOKEN_n]',
  },

  generic_secret: {
    id: 'generic_secret',
    name: '通用密钥赋值',
    description: 'api_key|secret|token|passwd 等键的值部分（仅替换值）',
    // 注意：按文档定义不含裸 "key"，避免与 openai_key 等具体检测器冲突；
    // 值字符类排除内部令牌字符及 JSON/YAML 结构定界符，防止包住已替换产物或对象/数组括号。
    patterns: [
      {
        source:
          '\\b(api[_-]?key|secret|token|passwd|password|pwd)\\b([\'"]?[ \\t]*[:=][ \\t]*)([\'"])((?:\\\\.|(?!\\3)[^\\r\\n\\uE000-\\uE019])+)\\3',
        flags: 'gi',
        group: 4,
      },
      {
        source:
          '\\b(api[_-]?key|secret|token|passwd|password|pwd)\\b([\'"]?[ \\t]*[:=][ \\t]*)([^\\s\'",;{}\\[\\]()\\uE000-\\uE019]+)',
        flags: 'gi',
        group: 3,
      },
    ],
    validator: isValidAssignedSecret,
    defaultReplacement: '[SECRET_n]',
  },
};

export const DETECTOR_LIST: Detector[] = Object.values(DETECTORS);

export function getDetector(id: string): Detector | undefined {
  return Object.hasOwn(DETECTORS, id) ? (DETECTORS as Record<string, Detector>)[id] : undefined;
}
