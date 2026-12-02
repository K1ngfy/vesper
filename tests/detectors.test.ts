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
  public_ipv4: {
    positive: ['出口 IP 为 8.8.8.8', '访问来源 1.1.1.1 和外网'],
    negative: ['内网 10.0.0.1', '本地 127.0.0.1', '局域网 192.168.1.10', 'CGNAT 100.64.1.2'],
  },
  ipv6: {
    positive: [
      '节点 2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      '地址 fe80::1ff:fe23:4567:890a',
      '服务 2400:3200::1',
    ],
    negative: ['回环 ::1', '全零 ::', '时间 12:34:56', 'MAC aa:bb:cc:dd:ee:ff'],
  },
  mac_address: {
    positive: ['网卡 00:1A:2B:3C:4D:5E', '设备 aa-bb-cc-dd-ee-ff'],
    negative: ['全零 00:00:00:00:00:00', '广播 FF:FF:FF:FF:FF:FF', '混用 aa:bb-cc:dd:ee:ff'],
  },
  home_username: {
    positive: [
      '路径 /Users/alice.chen/project/app.ts',
      '日志 /home/devuser/.config/app',
      'Windows C:\\Users\\bob_wang\\Desktop\\a.txt',
      'dev@ubuntu:/Users/steve.jobs$ cd ~',
    ],
    negative: ['共享目录 /Users/Shared/data', '系统 /home/root/bin', '普通路径 /var/log/app'],
  },
  cloud_bucket: {
    positive: [
      '备份到 s3://acme-prod-logs/2026/a.log',
      '读取 gs://my-data-lake-01/export.csv',
      '地址 https://corp-assets.s3.us-east-1.amazonaws.com/a.png',
      '阿里云 https://internal-files.oss-cn-hangzhou.aliyuncs.com/k',
      '腾讯云 https://backup-01.cos.ap-shanghai.myqcloud.com/db',
    ],
    negative: ['普通链接 https://example.com/s3/foo', 'IP https://1.2.3.4/bucket'],
  },
  iban: {
    positive: ['收款账户 DE89 3704 0044 0532 0130 00', 'GB29NWBK60161331926819'],
    negative: ['校验失败 DE00 3704 0044 0532 0130 00', '太短 DE8912345'],
  },
  us_ssn: {
    positive: [
      'SSN: 123-45-6789',
      '编号 456-78-9012',
      'SSN: 123456789',
      'Social Security Number: 123 45 6789',
    ],
    negative: ['非法区段 000-12-3456', '保留号 666-12-3456', '非法组 123-00-4567'],
  },
  user_host: {
    positive: [
      'dev@ubuntu:/Users/steve.jobs$ cd ~',
      'alice@MacBook-Pro ~',
      'ssh ops@prod-db-01',
      'scp -P 2222 admin@gateway.internal:/tmp/a .',
    ],
    negative: ['联系 alice@example.com 获取帮助', '纯文本 123@host:80'],
  },
  cloud_dev_token: {
    positive: [
      'stripe sk_live_' + 'A1b2C3d4E5f6G7h8I9j0K1',
      'hf_' + 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6',
      'npm_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
      'cfut_' + 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1',
      'ark-9a8b7c6d5e4f3g2h1i0j',
    ],
    negative: ['sk_test_1234567890', 'hf_short', '普通文本 npm_install'],
  },
  cookie_auth: {
    positive: [
      'Cookie: session_id=abc123456789; theme=dark',
      'X-Auth-Key: 9f8e7d6c5b4a3210fedcba',
      'Authorization: Basic dXNlcjpwYXNzMTIz',
    ],
    negative: ['Authorization: Bearer abc123456', '今天吃了 cookie 很好吃'],
  },
  cjk_secret: {
    positive: ['登录密码：MyS3cret!99', '密钥：a1b2c3d4e5f6', '数据库密码=db_pass_2026'],
    negative: ['密码：***', '密码：placeholder', '密码：123'],
  },
  passport: {
    positive: ['护照号：E12345678', 'Passport No: G98765432'],
    negative: ['订单号：E12345678', '护照号：ABCDEF'],
  },
  birthday: {
    positive: ['生日：1995-08-16', '出生日期: 1990年12月5日', 'DOB: 07/21/1988'],
    negative: ['日志时间 2026-12-02', '生日：1995-02-30'],
  },
  device_serial: {
    positive: ['序列号：C02Z91ABCD12', 'S/N: SN-98A7B6C5D4'],
    negative: ['序列号：12345678', '序列号：ABCDEFGH', '普通编号 C02Z91ABCD12'],
  },
  crypto_key: {
    positive: [
      'suiprivkey1' + 'q'.repeat(55),
      'nsec1' + 'a'.repeat(58),
      'AGE-SECRET-KEY-1' + 'A'.repeat(58),
      'private_key: 0x' + 'a1b2c3d4'.repeat(8),
    ],
    negative: ['0x123456', '普通 commit ' + 'a1b2c3d4'.repeat(8)],
  },
  seed_phrase: {
    positive: [
      '助记词：abandon ability able about above absent absorb abstract absurd abuse access accident',
      'seed phrase: ' + Array(12).fill('apple').join(' '),
    ],
    negative: ['普通英文句子 one two three four five six seven eight nine ten eleven twelve'],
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
