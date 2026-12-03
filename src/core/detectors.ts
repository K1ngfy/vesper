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
import { en } from '../i18n/locales/en';
import type { Detector, BuiltinDetectorId } from './types';

const detectorText = en.detectors;

function passesLuhn(value: string): boolean {
  const digits = value.replace(/[ -]/g, '');
  if (digits.length < 16 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const digit = Number(digits[i]);
    const weighted = (digits.length - i) % 2 === 0 ? digit * 2 : digit;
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

const IGNORED_HOME_USERS = new Set([
  'shared',
  'public',
  'default',
  'all users',
  'guest',
  'root',
  'nobody',
]);

function isHomeUsername(value: string): boolean {
  if (value.length < 2 || value.length > 64) return false;
  if (IGNORED_HOME_USERS.has(value.toLowerCase())) return false;
  return !value.startsWith('.') && !value.endsWith('.');
}

function isValidMacAddress(value: string): boolean {
  const hasColon = value.includes(':');
  const hasDash = value.includes('-');
  if (hasColon && hasDash) return false;
  const norm = value.toLowerCase().replace(/-/g, ':');
  return norm !== '00:00:00:00:00:00' && norm !== 'ff:ff:ff:ff:ff:ff';
}

function isValidCloudBucket(value: string): boolean {
  return (
    value.length >= 3 &&
    value.length <= 63 &&
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value) &&
    !/^\d+(?:\.\d+){3}$/.test(value)
  );
}

function isPublicIpv4(value: string): boolean {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function isValidIpv6(value: string): boolean {
  const lower = value.toLowerCase();
  if (lower === '::' || lower === '::1') return false;
  const doubleColons = lower.split('::');
  if (doubleColons.length > 2) return false;
  const groups =
    doubleColons.length === 2
      ? [
          ...(doubleColons[0] ? doubleColons[0].split(':') : []),
          ...(doubleColons[1] ? doubleColons[1].split(':') : []),
        ]
      : lower.split(':');
  if (doubleColons.length === 2) {
    if (groups.length === 0 || groups.length > 7) return false;
  } else if (groups.length !== 8) {
    return false;
  }
  return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g));
}

function isValidIban(value: string): boolean {
  const compact = value.replace(/\s+/g, '').toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      const val = code - 55; // A=10 .. Z=35
      remainder = (remainder * 100 + val) % 97;
    }
  }
  return remainder === 1;
}

function isValidUsSsn(value: string): boolean {
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(digits)) return false;
  const area = Number(digits.slice(0, 3));
  const group = Number(digits.slice(3, 5));
  const serial = Number(digits.slice(5, 9));
  return area > 0 && area !== 666 && area < 900 && group > 0 && serial > 0;
}

const IGNORED_PLACEHOLDER_SECRETS = new Set([
  'null',
  'none',
  'true',
  'false',
  'undefined',
  'placeholder',
  'changeme',
  'your_api_key',
  'your_password',
  'your_secret',
  'your_token',
  'example',
  'sample',
  'test',
  'password',
  'secret',
  'token',
]);

function isRealSecretValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  if (/^\*{3,}$|^x{3,}$|^\.{3,}$/i.test(trimmed)) return false;
  if (/^<[^>]+>$|^\$\{[^}]+\}$|^\{\{[^}]+\}\}$/.test(trimmed)) return false;
  return !IGNORED_PLACEHOLDER_SECRETS.has(trimmed.toLowerCase());
}

function isValidPassport(value: string): boolean {
  const v = value.trim().toUpperCase();
  if (v.length < 6 || v.length > 10) return false;
  const digits = (v.match(/\d/g) ?? []).length;
  return digits >= 4 && /^[A-Z0-9]+$/.test(v);
}

function isValidBirthday(value: string): boolean {
  const m =
    /^(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})日?$/.exec(value.trim()) ??
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());
  if (!m) return false;
  const isMdy = value.includes('/') && m[3]!.length === 4;
  const year = Number(isMdy ? m[3] : m[1]);
  const month = Number(isMdy ? m[1] : m[2]);
  const day = Number(isMdy ? m[2] : m[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day &&
    dt.getTime() <= Date.now()
  );
}

function isValidDeviceSerial(value: string): boolean {
  const v = value.trim();
  if (v.length < 8 || v.length > 24) return false;
  return /[A-Za-z]/.test(v) && /\d/.test(v) && /^[A-Za-z0-9-]+$/.test(v);
}

function isValidSeedPhrase(value: string): boolean {
  const words = value.trim().split(/\s+/);
  return (words.length === 12 || words.length === 24) && words.every((w) => /^[a-z]{3,8}$/.test(w));
}

function isValidUserHost(value: string): boolean {
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [user, host] = parts as [string, string];
  if (user.length < 2 || host.length < 2) return false;
  if (/^\d+$/.test(user)) return false;
  return true;
}

export const DETECTORS: Record<BuiltinDetectorId, Detector> = {
  email: {
    id: 'email',
    category: 'personal',
    ...detectorText.email,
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
    category: 'personal',
    ...detectorText.phone_cn,
    // 前后断言防止误匹配更长数字串（如 18 位身份证号）的片段
    patterns: [
      { source: '(?<!\\d)(?:\\+86[\\s-]?)?1[3-9]\\d[\\s-]?\\d{4}[\\s-]?\\d{4}(?!\\d)', flags: 'g' },
    ],
    defaultReplacement: '[PHONE_n]',
  },

  ipv4: {
    id: 'ipv4',
    category: 'network',
    ...detectorText.ipv4,
    patterns: [
      {
        source:
          '(?<![\\d.])(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}(?![\\d.])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[IP_n]',
  },

  public_ipv4: {
    id: 'public_ipv4',
    category: 'network',
    ...detectorText.public_ipv4,
    patterns: [
      {
        source:
          '(?<![\\d.])(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}(?![\\d.])',
        flags: 'g',
      },
    ],
    validator: isPublicIpv4,
    defaultReplacement: '[PUBLIC_IP_n]',
    stableKind: 'PUBLIC_IP',
  },

  ipv6: {
    id: 'ipv6',
    category: 'network',
    ...detectorText.ipv6,
    patterns: [
      {
        source: '(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![0-9A-Fa-f:])',
        flags: 'g',
      },
    ],
    validator: isValidIpv6,
    defaultReplacement: '[IPV6_n]',
    stableKind: 'IPV6',
  },

  mac_address: {
    id: 'mac_address',
    category: 'network',
    ...detectorText.mac_address,
    patterns: [
      {
        source: '(?<![0-9A-Fa-f:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])',
        flags: 'g',
      },
    ],
    validator: isValidMacAddress,
    defaultReplacement: '[MAC_n]',
    stableKind: 'MAC',
  },

  home_username: {
    id: 'home_username',
    category: 'network',
    ...detectorText.home_username,
    patterns: [
      {
        source:
          '((?:^|[\\s"\'=(,:])/(?:Users|home)/)([^/\\\\\\s"\')\\],;:$#%>❯\\uE000-\\uE019]+)(?=/|$|[\\s"\')\\],;:$#%>❯])',
        flags: 'g',
        group: 2,
      },
      {
        source:
          '((?<![A-Za-z0-9_])[A-Za-z]:[/\\\\]Users[/\\\\])([^/\\\\\\s"\')\\],;:$#%>❯\\uE000-\\uE019]+)(?=[/\\\\]|$|[\\s"\')\\],;:$#%>❯])',
        flags: 'g',
        group: 2,
      },
    ],
    validator: isHomeUsername,
    defaultReplacement: '[USER_n]',
    stableKind: 'HOME_USER',
  },

  cloud_bucket: {
    id: 'cloud_bucket',
    category: 'network',
    ...detectorText.cloud_bucket,
    patterns: [
      {
        source:
          '(\\b(?:s3|gs|oss|cos)://)([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(?=/|$|[\\s"\')\\],;:])',
        flags: 'g',
        group: 2,
      },
      {
        source:
          '(https?://)([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(?=\\.(?:s3(?:[.-][a-z0-9-]+)?\\.amazonaws\\.com|oss-[a-z0-9-]+\\.aliyuncs\\.com|cos\\.[a-z0-9-]+\\.myqcloud\\.com)\\b)',
        flags: 'g',
        group: 2,
      },
      {
        source:
          '(https?://storage\\.googleapis\\.com/)([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(?=/|$|[\\s"\')\\],;:])',
        flags: 'g',
        group: 2,
      },
    ],
    validator: isValidCloudBucket,
    defaultReplacement: '[BUCKET_n]',
    stableKind: 'BUCKET',
  },

  iban: {
    id: 'iban',
    category: 'personal',
    ...detectorText.iban,
    patterns: [
      {
        source:
          '(?<![A-Za-z0-9])[A-Z]{2}\\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])',
        flags: 'g',
      },
    ],
    validator: isValidIban,
    defaultReplacement: '[IBAN_n]',
    stableKind: 'IBAN',
  },

  us_ssn: {
    id: 'us_ssn',
    category: 'personal',
    ...detectorText.us_ssn,
    patterns: [
      { source: '(?<![\\d-])\\d{3}-\\d{2}-\\d{4}(?![\\d-])', flags: 'g' },
      {
        source:
          '((?:\\bssn|\\bsocial\\s+security(?:\\s+(?:number|no\\.?|#))?)\\s*[:=]?\\s*(?:is\\s+)?["\']?)(\\d{9}|\\d{3} \\d{2} \\d{4})(?![\\d])',
        flags: 'gi',
        group: 2,
      },
    ],
    validator: isValidUsSsn,
    defaultReplacement: '[SSN_n]',
    stableKind: 'SSN',
  },

  user_host: {
    id: 'user_host',
    category: 'network',
    ...detectorText.user_host,
    patterns: [
      {
        source:
          '(?<![A-Za-z0-9._%+-])([A-Za-z_][A-Za-z0-9._-]{1,31}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.(?:local|lan|internal|home|corp|localdomain))?)(?=[:/$#%>❯~]|\\s+[~/$#%>❯])',
        flags: 'g',
      },
      {
        source:
          '(\\b(?:ssh|scp|rsync|sftp)\\s+(?:-[^\\s]+\\s+)*)([A-Za-z_][A-Za-z0-9._-]{1,31}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,61}[A-Za-z0-9])?)(?=\\s|$)',
        flags: 'g',
        group: 2,
      },
    ],
    validator: isValidUserHost,
    defaultReplacement: '[USER_HOST_n]',
    stableKind: 'USER_HOST',
  },

  passport: {
    id: 'passport',
    category: 'personal',
    ...detectorText.passport,
    patterns: [
      {
        source:
          '((?:护照号?码?|passport(?:\\s*(?:no\\.?|number|#))?)\\s*[:：=]?\\s*["\']?)([A-Z]{1,2}\\d{7,8}|[A-Z0-9]{6,9})(?![A-Za-z0-9])',
        flags: 'gi',
        group: 2,
      },
    ],
    validator: isValidPassport,
    defaultReplacement: '[PASSPORT_n]',
    stableKind: 'PASSPORT',
  },

  birthday: {
    id: 'birthday',
    category: 'personal',
    ...detectorText.birthday,
    patterns: [
      {
        source:
          '((?:生日|出生日期|出生于|\\bdob\\b|\\bbirthday\\b|\\bdate\\s+of\\s+birth\\b)\\s*[:：=]?\\s*["\']?)(\\d{4}[-/年.]\\d{1,2}[-/月.]\\d{1,2}日?|\\d{1,2}/\\d{1,2}/\\d{4})(?![\\d-])',
        flags: 'gi',
        group: 2,
      },
    ],
    validator: isValidBirthday,
    defaultReplacement: '[BIRTHDAY_n]',
    stableKind: 'BIRTHDAY',
  },

  device_serial: {
    id: 'device_serial',
    category: 'network',
    ...detectorText.device_serial,
    patterns: [
      {
        source:
          '((?:序列号|设备号|\\bS/N\\b|\\bSN\\b|\\bserial(?:\\s*(?:no\\.?|number|#))?\\b)\\s*[:：=]?\\s*["\']?)([A-Z0-9][A-Z0-9-]{7,23})(?![A-Za-z0-9-])',
        flags: 'gi',
        group: 2,
      },
    ],
    validator: isValidDeviceSerial,
    defaultReplacement: '[SERIAL_n]',
    stableKind: 'SERIAL',
  },

  openai_key: {
    id: 'openai_key',
    category: 'credentials',
    ...detectorText.openai_key,
    patterns: [
      {
        source: '\\bsk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{8,}\\b',
        flags: 'g',
      },
    ],
    defaultReplacement: '[API_KEY_n]',
  },

  cloud_dev_token: {
    id: 'cloud_dev_token',
    category: 'credentials',
    ...detectorText.cloud_dev_token,
    patterns: [
      {
        source:
          '(?<![\\w-])(?:' +
          '(?:sk|rk)_live_[0-9A-Za-z]{20,}|' +
          'hf_[A-Za-z0-9]{30,}|' +
          'gsk_[A-Za-z0-9]{40,}|' +
          'xai-[A-Za-z0-9]{40,}|' +
          'npm_[A-Za-z0-9]{36}|' +
          'pypi-[A-Za-z0-9_-]{50,}|' +
          'dop_v1_[a-f0-9]{64}|' +
          'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}|' +
          'cf(?:ut|at|k|oat)_[A-Za-z0-9_-]{40,}|' +
          'ark-[A-Za-z0-9][A-Za-z0-9_-]{15,}|' +
          '[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}|' +
          'v1\\.0-[A-Za-z0-9]{16,}-[A-Za-z0-9]{40,}|' +
          'eyJhIjoi[A-Za-z0-9+/_-]{40,}={0,2}' +
          ')(?![\\w-])',
        flags: 'g',
      },
    ],
    defaultReplacement: '[DEV_TOKEN_n]',
    stableKind: 'DEV_TOKEN',
  },

  crypto_key: {
    id: 'crypto_key',
    category: 'credentials',
    ...detectorText.crypto_key,
    patterns: [
      {
        source:
          '(?<![A-Za-z0-9])(?:' +
          '(?:xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]{90,115}|' +
          'ed25519:[1-9A-HJ-NP-Za-km-z]{43,88}|' +
          'suiprivkey1[0-9a-z]{50,80}|' +
          'ed25519-priv-0x[0-9a-fA-F]{64}|' +
          'nsec1[0-9a-z]{58}|' +
          'AGE-SECRET-KEY-1[0-9A-Z]{58}|' +
          'secret-extended-key-[0-9a-z]{50,}|' +
          '[5KL][1-9A-HJ-NP-Za-km-z]{50,51}' +
          ')(?![A-Za-z0-9])',
        flags: 'g',
      },
      {
        source:
          '((?:private[_\\s-]?key|wallet[_\\s-]?key|eth[_\\s-]?key|私钥)\\s*[:：=]\\s*["\']?)((?:0x)?[0-9a-fA-F]{64})(?![0-9a-fA-F])',
        flags: 'gi',
        group: 2,
      },
    ],
    defaultReplacement: '[CRYPTO_KEY_n]',
    stableKind: 'CRYPTO_KEY',
  },

  seed_phrase: {
    id: 'seed_phrase',
    category: 'credentials',
    ...detectorText.seed_phrase,
    patterns: [
      {
        source:
          '((?:助记词|恢复短语|seed\\s+phrase|mnemonic(?:\\s+phrase)?|recovery\\s+phrase)\\s*[:：=]\\s*["\']?)([a-z]{3,8}(?:\\s+[a-z]{3,8}){11}(?:(?:\\s+[a-z]{3,8}){12})?)(?![a-z])',
        flags: 'gi',
        group: 2,
      },
    ],
    validator: isValidSeedPhrase,
    defaultReplacement: '[SEED_PHRASE_n]',
    stableKind: 'SEED_PHRASE',
  },

  aws_ak: {
    id: 'aws_ak',
    category: 'credentials',
    ...detectorText.aws_ak,
    patterns: [{ source: '\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b', flags: 'g' }],
    defaultReplacement: '[AWS_KEY_n]',
  },

  github_token: {
    id: 'github_token',
    category: 'credentials',
    ...detectorText.github_token,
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
    category: 'credentials',
    ...detectorText.google_key,
    patterns: [{ source: '(?<![\\w-])AIza[\\w-]{35}(?![\\w-])', flags: 'g' }],
    defaultReplacement: '[GOOGLE_KEY_n]',
    stableKind: 'GOOGLE_KEY',
  },

  slack_token: {
    id: 'slack_token',
    category: 'credentials',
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
    category: 'credentials',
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
    category: 'credentials',
    ...detectorText.jwt,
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
    category: 'credentials',
    ...detectorText.private_key,
    patterns: [
      {
        source:
          '-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----',
        flags: 'g',
      },
    ],
    defaultReplacement: '[PRIVATE_KEY]',
  },

  id_card_cn: {
    id: 'id_card_cn',
    category: 'personal',
    ...detectorText.id_card_cn,
    patterns: [{ source: '(?<!\\d)\\d{17}[\\dXx](?!\\d)', flags: 'g' }],
    defaultReplacement: '[ID_n]',
  },

  id_card_cn_strict: {
    id: 'id_card_cn_strict',
    category: 'personal',
    ...detectorText.id_card_cn_strict,
    patterns: [{ source: '(?<![\\w-])\\d{17}[\\dXx](?![\\w-])', flags: 'g' }],
    validator: isValidChineseId,
    defaultReplacement: '[ID_CARD_n]',
    stableKind: 'ID_CARD',
  },

  bank_card_luhn: {
    id: 'bank_card_luhn',
    category: 'personal',
    ...detectorText.bank_card_luhn,
    patterns: [
      {
        source:
          '(?<![\\w-])(?<!\\d\\.)[1-9]\\d{3}(?:(?: \\d{4}){3}(?: \\d{1,3})?|(?:\\-\\d{4}){3}(?:\\-\\d{1,3})?|\\d{12,15})(?![\\w-]|\\.\\d)',
        flags: 'g',
      },
    ],
    validator: passesLuhn,
    defaultReplacement: '[BANK_CARD_n]',
    stableKind: 'BANK_CARD',
  },

  db_conn: {
    id: 'db_conn',
    category: 'credentials',
    ...detectorText.db_conn,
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
    category: 'credentials',
    ...detectorText.bearer,
    patterns: [
      {
        source: '(Authorization[\'"]?\\s*:\\s*[\'"]?Bearer\\s+)([A-Za-z0-9._~+/=\\-]+)',
        flags: 'gi',
        group: 2,
      },
    ],
    defaultReplacement: '[TOKEN_n]',
  },

  cookie_auth: {
    id: 'cookie_auth',
    category: 'credentials',
    ...detectorText.cookie_auth,
    patterns: [
      {
        source:
          '(^\\s*(?:set-cookie|cookie|x-auth-(?:user-service-)?key)\\s*:\\s*)(\\S[^\\r\\n\\uE000-\\uE019]{7,})',
        flags: 'gim',
        group: 2,
      },
      {
        source: '(^\\s*authorization\\s*:\\s*(?!bearer\\s))(\\S[^\\r\\n\\uE000-\\uE019]{7,})',
        flags: 'gim',
        group: 2,
      },
    ],
    defaultReplacement: '[AUTH_HEADER_n]',
    stableKind: 'AUTH_HEADER',
  },

  cjk_secret: {
    id: 'cjk_secret',
    category: 'credentials',
    ...detectorText.cjk_secret,
    patterns: [
      {
        source:
          '((?:登录密码|数据库密码|管理员密码|初始密码|密码|口令|密钥|秘钥|访问令牌|令牌)\\s*[:：=]\\s*["\'「『]?)([^\\s"\'」』,;，；。\\uE000-\\uE019]{4,})',
        flags: 'g',
        group: 2,
      },
    ],
    validator: isRealSecretValue,
    defaultReplacement: '[CJK_SECRET_n]',
    stableKind: 'CJK_SECRET',
  },

  generic_secret: {
    id: 'generic_secret',
    category: 'credentials',
    ...detectorText.generic_secret,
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
