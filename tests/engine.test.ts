/**
 * 引擎单测（VESPEER.md 第 9 节 fixture 必须全过）。
 */
import { describe, expect, it } from 'vitest';
import { applyRuleModeChange, desensitize, maskValue, testRule } from '../src/core/engine';
import { createRestorer, restore } from '../src/core/restore';
import {
  acceptedStableTokens,
  applyCommittedTokens,
  createTokenAllocator,
  isStableToken,
} from '../src/core/tokenization';
import { DETECTORS } from '../src/core/detectors';
import type { BuiltinDetectorId, Rule, Scheme } from '../src/core/types';

const FIXTURE_INPUT = `联系张三（zhangsan@acme-tech.com，13812345678），
服务器 10.0.3.15 上的服务报错，key=sk-proj-abcdef123456，
张三的邮箱还是 zhangsan@acme-tech.com。`;

function builtinRule(id: BuiltinDetectorId): Rule {
  const det = DETECTORS[id];
  return {
    id: `r_${id}`,
    type: 'builtin',
    enabled: true,
    name: det.name,
    pattern: det.id,
    replacement: det.defaultReplacement,
    mode: 'numbered',
  };
}

/** 文档 fixture 方案：builtin email/phone/ipv4/openai_key 开启，numbered 模式 */
function fixtureScheme(): Scheme {
  return {
    id: 's_fixture',
    name: 'fixture',
    isDefault: true,
    enabled: true,
    rules: ['email', 'phone_cn', 'ipv4', 'openai_key'].map((id) =>
      builtinRule(id as BuiltinDetectorId),
    ),
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('文档第 9 节 fixture', () => {
  it('两处同一邮箱得到同一编号，各检测器命中正确，hits=5', () => {
    const res = desensitize(FIXTURE_INPUT, fixtureScheme());
    expect(res.hits.length).toBe(5);

    // 同值一致：两处邮箱同为 [EMAIL_1]
    const emailHits = res.hits.filter((h) => h.ruleId === 'r_email');
    expect(emailHits.length).toBe(2);
    expect(emailHits[0]!.replaced).toBe('[EMAIL_1]');
    expect(emailHits[1]!.replaced).toBe('[EMAIL_1]');

    expect(res.output).toContain('[PHONE_1]');
    expect(res.output).toContain('[IP_1]');
    expect(res.output).toContain('[API_KEY_1]');

    // 普通中文不误伤
    expect(res.output).toContain('联系张三（');
    expect(res.output).toContain('上的服务报错');

    // 占位符不被二次替换：输出中不再有原始敏感值
    expect(res.output).not.toContain('zhangsan@acme-tech.com');
    expect(res.output).not.toContain('13812345678');
    expect(res.output).not.toContain('sk-proj-abcdef123456');

    // 映射可用于还原
    expect(res.mapping['[EMAIL_1]']).toBe('zhangsan@acme-tech.com');
    expect(res.mapping['[PHONE_1]']).toBe('13812345678');
  });

  it('restore 往返一致', () => {
    const res = desensitize(FIXTURE_INPUT, fixtureScheme());
    expect(restore(res.output, res.mapping)).toBe(FIXTURE_INPUT);
  });
});

describe('还原占位符', () => {
  it('使用最长的字面匹配并保留还原后的位置，不递归替换原值', () => {
    const restoreText = createRestorer({
      '[A].💬': '原值',
      '[A]': '[B]',
      '[B]': '另一个值',
      '': '忽略空占位符',
    });
    expect(restoreText('前[A].💬/[A][B]')).toEqual({
      output: '前原值/[B]另一个值',
      marks: [
        { index: 1, length: 2, placeholder: '[A].💬', original: '原值' },
        { index: 4, length: 3, placeholder: '[A]', original: '[B]' },
        { index: 7, length: 4, placeholder: '[B]', original: '另一个值' },
      ],
    });
  });

  it('大量编号占位符仍能准确还原首尾映射', () => {
    const mapping = Object.fromEntries(
      Array.from({ length: 50_000 }, (_, i) => [`[EMAIL_${i + 1}]`, `示例${i + 1}`]),
    );
    expect(restore('回复 [EMAIL_1] 和 [EMAIL_50000]', mapping)).toBe('回复 示例1 和 示例50000');
  });
});

describe('引擎通用行为', () => {
  it('空文本原样返回', () => {
    const res = desensitize('', fixtureScheme());
    expect(res.output).toBe('');
    expect(res.hits).toEqual([]);
  });

  it('纯英文无命中不干预', () => {
    const res = desensitize('hello world, nothing sensitive here.', fixtureScheme());
    expect(res.output).toBe('hello world, nothing sensitive here.');
    expect(res.hits.length).toBe(0);
  });

  it('停用规则不生效', () => {
    const scheme = fixtureScheme();
    scheme.rules[0]!.enabled = false; // 关掉 email
    const res = desensitize(FIXTURE_INPUT, scheme);
    expect(res.output).toContain('zhangsan@acme-tech.com');
  });

  it('方案整体停用时直接放行', () => {
    const scheme = { ...fixtureScheme(), enabled: false };
    const res = desensitize(FIXTURE_INPUT, scheme);
    expect(res.output).toBe(FIXTURE_INPUT);
  });

  it('非法正则被拦（testRule 抛错）', () => {
    const bad: Rule = {
      id: 'bad',
      type: 'regex',
      enabled: true,
      name: 'bad',
      pattern: '([a-z',
      replacement: 'x',
      mode: 'fixed',
    };
    expect(() => testRule('sample', bad)).toThrow();
  });

  it('desensitize 对非法正则兜底跳过、不中断', () => {
    const scheme = fixtureScheme();
    scheme.rules.unshift({
      id: 'bad',
      type: 'regex',
      enabled: true,
      name: 'bad',
      pattern: '([a-z',
      replacement: 'x',
      mode: 'fixed',
    });
    const res = desensitize(FIXTURE_INPUT, scheme);
    expect(res.hits.length).toBe(5);
  });

  it('keyword 规则：大小写不敏感 + 全词匹配', () => {
    const rule: Rule = {
      id: 'k1',
      type: 'keyword',
      enabled: true,
      name: '公司名',
      pattern: 'acme',
      replacement: '星辰科技',
      mode: 'fixed',
      wholeWord: true,
    };
    const res = testRule('ACME corp, xacme, acmex, acme', rule);
    // 全词（标准 \b 语义）：xacme/acmex 中粘连字母数字的不匹配；独立的两个 acme 被替换
    expect(res.output).toBe('星辰科技 corp, xacme, acmex, 星辰科技');
  });

  it('regex 规则：捕获组模板 $1', () => {
    const rule: Rule = {
      id: 'r1',
      type: 'regex',
      enabled: true,
      name: '工号',
      pattern: '工号(\\d+)',
      replacement: '工号***',
      mode: 'fixed',
      regexFlags: 'g',
    };
    const res = testRule('工号12345 和 工号999', rule);
    expect(res.output).toBe('工号*** 和 工号***');
  });

  it('numbered：不同值递增编号，同值复用', () => {
    const res = desensitize('a@x.com b@x.com a@x.com', {
      ...fixtureScheme(),
      rules: [builtinRule('email')],
    });
    expect(res.output).toBe('[EMAIL_1] [EMAIL_2] [EMAIL_1]');
    expect(Object.keys(res.mapping).length).toBe(2);
  });

  it('防二次替换：占位符文本不会被后续 keyword 规则吃掉', () => {
    const scheme: Scheme = {
      ...fixtureScheme(),
      rules: [
        builtinRule('email'),
        {
          id: 'k2',
          type: 'keyword',
          enabled: true,
          name: '误伤测试',
          pattern: 'EMAIL_1',
          replacement: 'XXX',
          mode: 'fixed',
        },
      ],
    };
    const res = desensitize('mail: a@x.com', scheme);
    expect(res.output).toBe('mail: [EMAIL_1]');
  });

  it('宽泛规则不包住具体规则的替换产物', () => {
    // generic_secret 在 openai_key 之后执行，不得二次处理已替换的 key
    const scheme: Scheme = {
      ...fixtureScheme(),
      rules: [builtinRule('openai_key'), builtinRule('generic_secret')],
    };
    const res = desensitize('key=sk-proj-abcdef123456', scheme);
    expect(res.output).toBe('key=[API_KEY_1]');
    expect(res.hits.length).toBe(1);
  });

  it('mask 模式输出格式且不可逆（不入映射）', () => {
    const rule = builtinRule('phone_cn');
    rule.mode = 'mask';
    rule.maskKeep = { head: 3, tail: 4 };
    const res = testRule('电话 13812345678 完毕', rule);
    expect(res.output).toBe('电话 138****5678 完毕');
    expect(Object.keys(res.mapping).length).toBe(0);
  });

  it('maskValue：邮箱保留域名', () => {
    // 本地部分 zhangsan 隐藏 6 位 → 6 个星号，域名完整保留
    expect(maskValue('zhangsan@acme.com', { head: 1, tail: 1 }, true)).toBe('z******n@acme.com');
  });

  it('fixed 模式同替换文本对应多原值时视为不可逆', () => {
    const scheme: Scheme = {
      ...fixtureScheme(),
      rules: [
        {
          id: 'k3',
          type: 'keyword',
          enabled: true,
          name: '人名',
          pattern: '张三',
          replacement: '某人',
          mode: 'fixed',
        },
        {
          id: 'k4',
          type: 'keyword',
          enabled: true,
          name: '人名2',
          pattern: '李四',
          replacement: '某人',
          mode: 'fixed',
        },
      ],
    };
    const res = desensitize('张三和李四和李四', scheme);
    expect(res.output).toBe('某人和某人和某人');
    expect(res.mapping['某人']).toBeUndefined();
  });

  it('保留输入中的私用区令牌并按输出位置排列命中', () => {
    const literal = '\uE000\uE010\uE001';
    const res = desensitize(literal + ' 13812345678 zhangsan@acme-tech.com', fixtureScheme());
    expect(res.output).toBe(literal + ' [PHONE_1] [EMAIL_1]');
    expect(res.hits.map((hit) => hit.index)).toEqual([4, 14]);
  });

  it('数据库密码与用户名相同时只替换密码', () => {
    const rule = builtinRule('db_conn');
    const res = testRule('postgres://same:same@example.test/db', rule);
    expect(res.output).toBe('postgres://same:[PASSWORD_1]@example.test/db');
  });

  it('db_conn 不误报带端口且路径包含 @ 的普通 URL', () => {
    const rule = builtinRule('db_conn');
    const url = 'https://example.com:8080/users/alice@acme.com';
    const res = testRule(url, rule);
    expect(res.hits).toHaveLength(0);
    expect(res.output).toBe(url);
  });

  it('testRule 可测试处于停用状态的规则', () => {
    const disabledRule: Rule = {
      id: 'k_disabled',
      type: 'keyword',
      enabled: false,
      name: '停用规则',
      pattern: '星辰科技',
      replacement: '公司A',
      mode: 'fixed',
    };
    const res = testRule('星辰科技项目', disabledRule);
    expect(res.output).toBe('公司A项目');
    expect(res.hits).toHaveLength(1);
  });

  it('regex 规则替换模板支持 $$ 字面美元符与捕获组共存', () => {
    const rule: Rule = {
      id: 'r_dollar',
      type: 'regex',
      enabled: true,
      name: '金额脱敏',
      pattern: 'ID-(\\d+)',
      replacement: '$$100-$1',
      mode: 'fixed',
      regexFlags: 'g',
    };
    const res = testRule('订单 ID-42 完成', rule);
    expect(res.output).toBe('订单 $100-42 完成');
  });

  it('regex 规则模板 $0 不泄露原敏感值，且支持 $1 后紧接数字与命名捕获组', () => {
    const zeroRule: Rule = {
      id: 'r_zero',
      type: 'regex',
      enabled: true,
      name: '价格置零',
      pattern: '\\$\\d+(?:\\.\\d+)?',
      replacement: '$0.00',
      mode: 'fixed',
    };
    expect(testRule('报价 $999.99', zeroRule).output).toBe('报价 $0.00');

    const digitSuffixRule: Rule = {
      id: 'r_suffix',
      type: 'regex',
      enabled: true,
      name: '手机号保留号段',
      pattern: '(1[3-9]\\d)\\d{8}',
      replacement: '$100000000',
      mode: 'fixed',
    };
    expect(testRule('电话 13812345678', digitSuffixRule).output).toBe('电话 13800000000');

    const namedRule: Rule = {
      id: 'r_named',
      type: 'regex',
      enabled: true,
      name: '命名组脱敏',
      pattern: '(?<prefix>EMP-)\\d+',
      replacement: '$<prefix>***',
      mode: 'fixed',
    };
    expect(testRule('员工 EMP-9527', namedRule).output).toBe('员工 EMP-***');
  });

  it('空 regex pattern 安全跳过，不产生空匹配遍历', () => {
    const scheme: Scheme = {
      ...fixtureScheme(),
      rules: [
        {
          id: 'r_empty',
          type: 'regex',
          enabled: true,
          name: '空正则',
          pattern: '',
          replacement: 'X',
          mode: 'fixed',
        },
      ],
    };
    const res = desensitize('abc', scheme, true);
    expect(res.output).toBe('abc');
    expect(res.hits).toHaveLength(0);
  });

  it('JSON 键值与含分号引号密码、+86 手机号、JSON Bearer 头可准确脱敏', () => {
    const scheme: Scheme = {
      ...fixtureScheme(),
      rules: [
        builtinRule('phone_cn'),
        builtinRule('db_conn'),
        builtinRule('bearer'),
        builtinRule('generic_secret'),
      ],
    };
    const sample =
      '{"password": "p@ss;word,123", "api_key": "sec_val", "Authorization": "Bearer tok_xyz"} 电话 +8613812345678';
    const res = desensitize(sample, scheme, true);
    expect(res.output).toBe(
      '{"password": "[PASSWORD_1]", "api_key": "[SECRET_1]", "Authorization": "Bearer [TOKEN_1]"} 电话 [PHONE_1]',
    );
  });

  it('applyRuleModeChange 行内切换替换方式时智能同步默认占位符且保留自定义替换词', () => {
    const email = builtinRule('email'); // numbered, [EMAIL_n]
    const asFixed = applyRuleModeChange(email, 'fixed');
    expect(asFixed.mode).toBe('fixed');
    expect(asFixed.replacement).toBe('[EMAIL]');

    const backToNumbered = applyRuleModeChange(asFixed, 'numbered');
    expect(backToNumbered.mode).toBe('numbered');
    expect(backToNumbered.replacement).toBe('[EMAIL_n]');

    // mask 创建的空替换词规则切到 fixed / numbered 自动补全，防止空串误删原文
    const maskKeyword: Rule = {
      id: 'k_mask',
      type: 'keyword',
      enabled: true,
      name: '机密词',
      pattern: '星辰科技',
      replacement: '',
      mode: 'mask',
    };
    expect(applyRuleModeChange(maskKeyword, 'fixed').replacement).toBe('[MASKED]');
    expect(applyRuleModeChange(maskKeyword, 'numbered').replacement).toBe('[MASKED_n]');

    // 用户自定义替换文本不被覆盖
    const custom: Rule = { ...maskKeyword, mode: 'fixed', replacement: '某公司' };
    expect(applyRuleModeChange(custom, 'numbered').replacement).toBe('某公司');
  });

  it('性能基线：100KB 文本 + 默认多规则 < 100ms', () => {
    const big = FIXTURE_INPUT.repeat(3000); // ~450KB 级文本
    const res = desensitize(big, fixtureScheme());
    expect(res.durationMs).toBeLessThan(100);
  });
});

describe('stable random tokenization', () => {
  const scheme = {
    ...fixtureScheme(),
    rules: [{ ...builtinRule('email'), mode: 'stable' as const }],
  };

  it('reuses an assigned value across jobs while isolating distinct originals and scopes', () => {
    const text = 'a@example.com b@example.com a@example.com';
    const first = desensitize(text, scheme);
    const entries = acceptedStableTokens(first.hits);
    expect(entries).toHaveLength(2);
    expect(first.mapping).toEqual({});
    expect(first.hits.map((hit) => hit.replaced)).toEqual([
      entries[0]!.token,
      entries[1]!.token,
      entries[0]!.token,
    ]);

    const next = 'b@example.com a@example.com';
    const reused = desensitize(next, scheme, true, false, createTokenAllocator(next, entries));
    expect(reused.output).toBe(entries[1]!.token + ' ' + entries[0]!.token);
    const isolated = desensitize(next, scheme);
    expect(isolated.output).not.toContain(entries[0]!.token);
    expect(isolated.output).not.toContain(entries[1]!.token);
    expect(entries.every(({ token }) => isStableToken(token))).toBe(true);
  });

  it('retries source literals and collisions with existing or job-local tokens', () => {
    const literal = '{{VSP_EMAIL_' + '0'.repeat(32) + '}}';
    const existing = '{{VSP_EMAIL_' + '1'.repeat(32) + '}}';
    const first = '{{VSP_EMAIL_' + '2'.repeat(32) + '}}';
    const second = '{{VSP_EMAIL_' + '3'.repeat(32) + '}}';
    const text = literal + ' a@example.com b@example.com';
    const candidates = [literal, existing, first, first, second];
    const allocator = createTokenAllocator(
      text,
      [{ ruleId: 'other', original: 'a@example.com', token: existing }],
      () => candidates.shift()!,
    );
    const result = desensitize(text, scheme, true, false, allocator);
    expect(result.output).toBe([literal, first, second].join(' '));
    expect(candidates).toEqual([]);
  });

  it('rebinds only emitted hits without touching identical literals or cascading replacements', () => {
    const text = 'a@example.com b@example.com';
    const result = desensitize(text, scheme);
    const [first, second] = acceptedStableTokens(result.hits);
    const output = result.output + ' ' + first!.token;
    expect(
      applyCommittedTokens(output, result.hits, {
        [first!.token]: second!.token,
        [second!.token]: first!.token,
      }),
    ).toBe([second!.token, first!.token, first!.token].join(' '));
  });

  it('rule-test jobs use fresh temporary allocation and leave legacy modes unchanged', () => {
    const sample = 'a@example.com a@example.com';
    const rule = scheme.rules[0]!;
    expect(testRule(sample, rule).output).not.toBe(testRule(sample, rule).output);
    expect(testRule(sample, { ...rule, mode: 'fixed', replacement: 'EMAIL' }).output).toBe(
      'EMAIL EMAIL',
    );
    expect(testRule(sample, { ...rule, mode: 'numbered' }).output).toBe('[EMAIL_1] [EMAIL_1]');
    expect(testRule(sample, { ...rule, mode: 'mask', maskKeepDomain: true }).output).toBe(
      '***@example.com ***@example.com',
    );
  });
});
