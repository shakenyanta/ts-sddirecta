const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const bindings = {};
new Function('exports', ts.transpileModule(readFileSync('src/utils/sourceAccess.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(bindings);
const { resolveSourceAccess } = bindings;

test('source access retries once with a shared deadline and async pause', async () => {
  let elapsed = 0, retries = 0;
  const budgets = [];
  const result = await resolveSourceAccess(['C:\\folder'], {
    isActive: () => true, now: () => elapsed,
    pause: async milliseconds => { assert.equal(milliseconds, 200); elapsed += milliseconds; },
    onRetry: () => { retries++; },
    resolve: async (paths, timeout) => {
      assert.deepEqual(paths, ['C:\\folder']);
      budgets.push(timeout);
      if (budgets.length === 1) { elapsed += 1900; throw { message: 'temporary', retryable: true }; }
      return 'C:\\folder';
    },
  });
  assert.equal(result, 'C:\\folder');
  assert.deepEqual(budgets, [2000, 900]);
  assert.equal(retries, 1);
});

test('source access never retries permanent errors or unfinished timed-out workers', async () => {
  for (const reason of ['old error', Error('denied'), { message: 'not found', retryable: false },
    { message: 'worker still pending', retryable: false }]) {
    let calls = 0;
    await assert.rejects(resolveSourceAccess([], {
      resolve: async () => { calls++; throw reason; }, isActive: () => true,
      onRetry: () => assert.fail('unexpected retry'), pause: async () => assert.fail('unexpected pause'),
    }));
    assert.equal(calls, 1);
  }
});

test('source access cancels retries on a new selection and does not exceed two attempts', async () => {
  for (const cancel of ['before-pause', 'during-pause', 'none', 'deadline']) {
    let active = true, elapsed = 0, calls = 0;
    await assert.rejects(resolveSourceAccess([], {
      isActive: () => active, now: () => elapsed,
      onRetry: () => {},
      pause: async milliseconds => {
        elapsed += cancel === 'deadline' ? 3000 : milliseconds;
        if (cancel === 'during-pause') active = false;
      },
      resolve: async () => {
        calls++;
        if (cancel === 'before-pause') active = false;
        throw { message: 'temporary failure', retryable: true };
      },
    }));
    assert.equal(calls, cancel === 'none' ? 2 : 1);
  }
});
