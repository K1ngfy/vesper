/**
 * 内置检测器单测（VESPEER.md 4.2：每个检测器至少 2 正例 + 2 反例）。
 * 直接验证检测器正则与校验函数，不经完整引擎。
 */
import { describe, expect, it } from 'vitest';
import { DETECTOR_LIST } from '../src/core/detectors';
import type { Detector } from '../src/core/types';

function matches(det: Detector, text: string): string[] {
  const out: string[] = [];
  for (const p of det.patterns) {
    const re = new RegExp(p.source, p.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const value = m[p.group ?? 0];
      if (value && det.validator?.(value) !== false) out.push(value);
    }
  }
  return out;
}

// 按格式构造的合成样本。
const googleKey = 'AIza' + 'Ab0_-'.repeat(7);
const slackBot = 'xoxb-1000000000-2000000000-' + 'Dummy0'.repeat(4);
const gitlabPat = 'glpat-' + 'Fake0'.repeat(4);

const CASES: Record<string, { positive: string[]; negative: string[] }> = {
  email: {
    positive: ['name@company.com', 'first.last+tag@sub.domain.cn'],
    negative: ['not-an-email', 'a@b（缺少顶级域）'],
  },
  phone_cn: {
    positive: [
      '13812345678',
      '138-1234-5678',
      '139 1234 5678',
      '+8613812345678',
      '+86 13812345678',
    ],
    negative: ['12345678901（第二位非 3-9）', '138123456789（12 位过长）'],
  },
  ipv4: {
    positive: ['10.0.3.15', '192.168.1.1'],
    negative: ['999.1.1.1（超范围）', '1.2.3（缺段）'],
  },
  openai_key: {
    positive: ['sk-abcdef1234567890', 'sk-proj-abcdef123456'],
    negative: ['sk-123（过短）', 'ask-proj-abcdefghijkl（前面粘连字母）'],
  },
  aws_ak: {
    positive: ['AKIAIOSFODNN7EXAMPLE', 'ASIA1234567890ABCDEF'],
    negative: ['AKIA123（过短）', 'akiaIOSFODNN7EXAMPLE（小写前缀）'],
  },
  github_token: {
    positive: [
      'ghp_16C7e42F292c6912E7710c838347Ae178B4a',
      'github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz',
    ],
    negative: ['ghp_short（过短）', 'ghx_aaaaaaaaaaaaaaaaaaaa（未知前缀）'],
  },
  google_key: {
    positive: [googleKey, '请求 ?key=' + googleKey + '&part=info'],
    negative: [
      googleKey.slice(0, -1),
      googleKey + 'Z',
      '_' + googleKey,
      'prefix-' + googleKey,
      'AIzB' + googleKey.slice(4),
    ],
  },
  slack_token: {
    positive: [
      'Authorization: Bearer ' + slackBot,
      'xoxb-1000000000-' + 'Dummy0'.repeat(4),
      'xoxp-1000000000-2000000000-3000000000-' + 'Dummy0'.repeat(5),
      'xoxa-2-' + 'Dummy0'.repeat(4),
      'xoxr-' + 'Dummy0'.repeat(4),
      'xoxs-1000000000-2000000000-3000000000-' + 'abcd1234'.repeat(4),
      'xoxo-1000000000-2000000000-3000000000-' + 'abcd1234'.repeat(4),
    ],
    negative: [
      'xoxb-short',
      'xoxb-' + 'Dummy0'.repeat(4),
      'prefix_' + slackBot,
      slackBot + '_suffix',
      'xoxz' + slackBot.slice(4),
      'xoxp-1000000000-2000000000-3000000000-short',
    ],
  },
  gitlab_token: {
    positive: [
      '{"access_token":"' + gitlabPat + '"}',
      'glpat-' + 'Fake0'.repeat(6) + '.00example',
      'gldt-' + 'Demo_'.repeat(4),
      'glptt-' + 'abcdef0123'.repeat(4),
    ],
    negative: [
      gitlabPat.slice(0, -1),
      gitlabPat + 'Z',
      'prefix-' + gitlabPat,
      'glrt-' + gitlabPat.slice(6),
      'glptt-' + 'abcdef0123'.repeat(2),
    ],
  },
  jwt: {
    positive: [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJ2ZXNwZXIifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    ],
    negative: ['eyJabc（段数不足）', 'aaa.bbb.ccc（非 eyJ 开头）'],
  },
  private_key: {
    positive: [
      '-----BEGIN PRIVATE KEY-----\nMIIEvwIBADANBg==\n-----END PRIVATE KEY-----',
      '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
    ],
    negative: [
      '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----（公钥不算）',
      '-----BEGIN PRIVATE KEY-----\nabc（无结束行）',
    ],
  },
  id_card_cn: {
    positive: ['11010119900307888X', '320311197006010011'],
    negative: ['110101199003077（17 位）', '1234567890123456789（19 位过长）'],
  },
  id_card_cn_strict: {
    positive: ['身份证：110101200002290018。', '11010120000229019X', '11010120000229019x'],
    negative: [
      '123456789012345678',
      '110101200002290019', // 校验位错误
      '110101190002290011', // 1900 年不是闰年
      '110101199904310019', // 4 月没有 31 日
      '110101200013010018', // 月份超范围
      '110101200002000017', // 日为 0
      '110101000001010014', // 年为 0
      '110101209902280019', // 出生日期在未来
      '990101200002290011', // 地区无效
      'id_110101200002290018',
      '11010120000229019X0',
    ],
  },
  bank_card_luhn: {
    positive: [
      '卡号：4111111111111111。',
      '40000000000000006',
      '400000000000000002',
      '4000000000000000006',
    ],
    negative: [
      '4111111111111112',
      '订单号：1234567890123456',
      'ORDER-4111111111111111',
      'CARD4111111111111111',
      '4111111111111111_1',
      '0.4111111111111111',
      '4111111111111111.0',
      '04111111111111111',
      '41111111111111110000',
      '55555555555555555555',
      '8888888888888888', // 重复数字恰好通过 Luhn，仍视为占位值。
    ],
  },
  db_conn: {
    positive: [
      'password=secret123',
      'password="p@ss;word,123"',
      '{"password": "json_secret"}',
      'postgres://user:passw0rd@10.0.0.1/db',
    ],
    negative: [
      'username=foo（非密码键）',
      '普通文本没有连接串',
      'https://example.com:8080/users/alice@acme.com',
      'password=""',
      '"user.password": {',
      '"password": null',
    ],
  },
  bearer: {
    positive: [
      'Authorization: Bearer abc.def.ghi',
      'authorization: bearer token123',
      '{"Authorization": "Bearer json_tok_123"}',
    ],
    negative: ['Authorization: Basic xyz（非 Bearer）', 'Bearer 后面没有内容\n'],
  },
  generic_secret: {
    positive: [
      'api_key=abc123',
      'secret: xyz789',
      '{"api_key": "val,with;chars"}',
      '"process.Ext.token": "tok_live_987654"',
      'fn(token=abc123)',
    ],
    negative: [
      'monkey=abc（key 非独立词）',
      '今天天气不错',
      '{"api_key": ""}',
      '"process.Ext.token": {\n  "object": {\n    "type": "object"\n  }\n},',
      '"api_key": [',
      '"token": {}',
      '"token": null',
      '"token": true',
      '"secret": false',
      'token:\n  type: object',
      '"token": "${API_TOKEN}"',
      '"token": "***"',
    ],
  },
};

describe('内置检测器（每器 2 正例 2 反例）', () => {
  for (const det of DETECTOR_LIST) {
    const c = CASES[det.id]!;
    it(`${det.id} ${det.name}：正例命中`, () => {
      for (const text of c.positive) {
        const found = matches(det, text);
        expect(found, `应命中: ${text}`).toHaveLength(1);
      }
    });
    it(`${det.id} ${det.name}：反例不命中`, () => {
      for (const text of c.negative) {
        expect(matches(det, text).length, `不应命中: ${text}`).toBe(0);
      }
    });
  }

  it('db_conn 部分替换只抹掉密码段', () => {
    const det = DETECTOR_LIST.find((d) => d.id === 'db_conn')!;
    const p = det.patterns[0]!;
    const re = new RegExp(p.source, p.flags);
    const out = 'password=secret123'.replace(re, (...args) =>
      (args[0] as string).replace(args[p.group!] as string, '***'),
    );
    expect(out).toBe('password=***');
  });

  it('bearer 部分替换只抹掉 token 段', () => {
    const det = DETECTOR_LIST.find((d) => d.id === 'bearer')!;
    const p = det.patterns[0]!;
    const re = new RegExp(p.source, p.flags);
    const out = 'Authorization: Bearer abc123'.replace(re, (...args) =>
      (args[0] as string).replace(args[p.group!] as string, '***'),
    );
    expect(out).toBe('Authorization: Bearer ***');
  });

  it('generic_secret 忽略 JSON 对象起始花括号并精确截断括号包裹的赋值', () => {
    const det = DETECTOR_LIST.find((d) => d.id === 'generic_secret')!;
    const schema =
      '{\n  "process.Ext.token": {\n    "object": {\n      "type": "object"\n    }\n  }\n}';
    expect(matches(det, schema)).toEqual([]);
    expect(matches(det, 'fn(token=abc123)')).toEqual(['abc123']);
  });
});
