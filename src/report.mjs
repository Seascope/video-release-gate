// Report formats: text for terminals, JSON for tooling, JUnit XML for CI test views,
// and Markdown for GitHub job summaries.

const SYMBOL = { pass: '✓', fail: '✗', warn: '!', skip: '-' };

const count = (results, status) => results.reduce((n, r) => n + r.checks.filter((c) => c.status === status).length, 0);

export function verdict(result, strict) {
  const warned = result.checks.some((c) => c.status === 'warn');
  return result.passed && !(strict && warned);
}

export function toText(results, { policyName, strict = false } = {}) {
  const lines = [];
  for (const result of results) {
    const ok = verdict(result, strict);
    lines.push(`${ok ? 'PASS' : 'FAIL'}  ${result.file}  (${policyName}, ${(result.elapsedMs / 1000).toFixed(1)} s)`);
    for (const check of result.checks) {
      lines.push(`  ${SYMBOL[check.status]} ${check.id.padEnd(18)} ${check.message}`);
    }
    lines.push('');
  }
  const failed = results.filter((r) => !verdict(r, strict)).length;
  lines.push(`${results.length - failed}/${results.length} file(s) passed, ${count(results, 'warn')} warning(s)${strict ? ' (strict: warnings fail)' : ''}`);
  return lines.join('\n') + '\n';
}

export function toJson(results, { policyName, policy, strict = false, version }) {
  return JSON.stringify({
    tool: 'video-release-gate',
    version,
    policy: { name: policyName, rules: policy },
    strict,
    passed: results.every((r) => verdict(r, strict)),
    files: results.map((r) => ({ ...r, passed: verdict(r, strict) })),
  }, null, 2) + '\n';
}

const xml = (text) => String(text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // XML 1.0 forbids most control characters, which can appear in ffmpeg error text.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

export function toJunit(results, { policyName, strict = false }) {
  const failing = (c) => c.status === 'fail' || (strict && c.status === 'warn');
  const suites = results.map((r) => {
    const failures = r.checks.filter(failing).length;
    const skipped = r.checks.filter((c) => c.status === 'skip').length;
    const cases = r.checks.map((c) => {
      const open = `    <testcase classname="${xml(r.file)}" name="${xml(c.id)}" time="0">`;
      if (failing(c)) return `${open}\n      <failure message="${xml(c.message)}" type="${c.status}">${xml(c.message)}</failure>\n    </testcase>`;
      if (c.status === 'skip') return `${open}\n      <skipped message="${xml(c.message)}"/>\n    </testcase>`;
      if (c.status === 'warn') return `${open}\n      <system-out>${xml(`warning: ${c.message}`)}</system-out>\n    </testcase>`;
      return `${open}</testcase>`;
    });
    return `  <testsuite name="${xml(r.file)}" tests="${r.checks.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${(r.elapsedMs / 1000).toFixed(3)}">\n`
      + `    <properties>\n      <property name="policy" value="${xml(policyName)}"/>\n      <property name="sha256" value="${xml(r.sha256 ?? '')}"/>\n    </properties>\n`
      + `${cases.join('\n')}\n  </testsuite>`;
  });
  const tests = results.reduce((n, r) => n + r.checks.length, 0);
  const failures = results.reduce((n, r) => n + r.checks.filter(failing).length, 0);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="video-release-gate" tests="${tests}" failures="${failures}">\n${suites.join('\n')}\n</testsuites>\n`;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function toMarkdown(results, { policyName, strict = false }) {
  const passed = results.filter((r) => verdict(r, strict)).length;
  const lines = [
    `### video-release-gate: ${passed}/${results.length} passed`,
    '',
    `Policy: \`${policyName}\`${strict ? ' (strict)' : ''}`,
    '',
    '| File | Result | Failed checks | Warnings |',
    '| --- | --- | --- | --- |',
  ];
  for (const r of results) {
    const failed = r.checks.filter((c) => c.status === 'fail' || (strict && c.status === 'warn')).map((c) => c.id);
    const warned = r.checks.filter((c) => c.status === 'warn').map((c) => c.id);
    lines.push(`| \`${cell(r.file)}\` | ${verdict(r, strict) ? '✅ pass' : '❌ fail'} | ${failed.join(', ') || '–'} | ${warned.join(', ') || '–'} |`);
  }
  for (const r of results) {
    lines.push('', `<details><summary>${cell(r.file)}</summary>`, '', '| Check | Status | Detail |', '| --- | --- | --- |');
    for (const c of r.checks) lines.push(`| ${c.id} | ${c.status} | ${cell(c.message)} |`);
    lines.push('', '</details>');
  }
  return lines.join('\n') + '\n';
}
