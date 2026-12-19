// Calls every assistant tool through the dev-only window.__assistantTools hook
// and checks the result (see dev/compat-test.sh). Exit code 1 if any check fails.
//   node dev/compat-test.mjs <version> <datasourceUid> <dashboardUid> <ruleUid> <silenceId>
import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');

const [version, ds, dash, rule, silence, provisioned] = process.argv.slice(2);
const prefix = process.env.SUBPATH_PREFIX ?? '';
const base = process.env.GRAFANA_URL ?? 'http://127.0.0.1:3100';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(`${base}/login`);
await page.fill('input[name="user"]', 'admin');
await page.fill('input[name="password"]', 'admin');
await page.click('button[type="submit"]');
// admin/admin: Grafana asks for a new password on the login page; skip it.
await page
  .getByRole('button', { name: /^skip$/i })
  .click({ timeout: 8000 })
  .catch(() => {});
await page.waitForURL((u) => !u.pathname.startsWith('/login'));

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 160) });
const api = (p) => page.evaluate(async (u) => (await fetch(u)).json(), `${prefix}${p}`);
// Runs a tool; while it runs, answers Grafana's "Unsaved changes" dialog with
// Discard, as a user would (tools wait for the page to really change).
let discarded = 0;
const run = async (tool, args = {}) => {
  await page.evaluate(
    ([t, a]) => {
      window.__compat = { done: false };
      window.__assistantTools.run(t, a).then(
        (r) => (window.__compat = { done: true, r }),
        (e) => (window.__compat = { done: true, r: { text: String(e), isError: true } })
      );
    },
    [tool, args]
  );
  for (let i = 0; i < 600; i++) {
    const state = await page.evaluate(() => window.__compat);
    if (state.done) {
      await page.waitForTimeout(800);
      return state.r;
    }
    const discard = page.getByRole('button', { name: /^discard/i });
    if (await discard.count()) {
      await discard
        .first()
        .click()
        .catch(() => {});
      discarded++;
    }
    await page.waitForTimeout(250);
  }
  return { text: 'timed out', isError: true };
};
const formValues = () =>
  page.evaluate(() => {
    for (const form of document.querySelectorAll('form')) {
      const key = Object.keys(form).find((k) => k.startsWith('__reactFiber$'));
      let f = form[key];
      for (let d = 0; f && d < 200; d++, f = f.return) {
        for (const v of [f.memoizedProps?.value, f.memoizedProps]) {
          if (v?.getValues && v?.setValue && v?.control) {
            return v.getValues();
          }
        }
      }
    }
    return null;
  });
const path = () => new URL(page.url()).pathname.slice(prefix.length);

// Saved state before.
const before = {
  dashVersion: (await api(`/api/dashboards/uid/${dash}`)).dashboard.version,
  rule: JSON.stringify(await api(`/api/v1/provisioning/alert-rules/${rule}`), ['for', 'labels', 'title']),
  contactPoints: JSON.stringify(
    (await api('/api/v1/provisioning/contact-points')).map((c) => [c.name, c.disableResolveMessage])
  ),
  silence: (await api(`/api/alertmanager/grafana/api/v2/silence/${silence}`)).comment,
  dashboards: (await api('/api/search?type=dash-db')).length,
  rules: (await api('/api/v1/provisioning/alert-rules')).length,
};

// Open the side chat on the dashboard (mounts the tools hook).
await page.goto(`${base}/d/${dash}`);
await page.waitForTimeout(3000);
await page
  .getByRole('button', { name: /Grafana Assistant/ })
  .first()
  .click();
const hooked = await page
  .waitForFunction(() => window.__assistantTools?.names?.length > 0, null, { timeout: 30000 })
  .then(() => true)
  .catch(() => false);
check('side chat + tools load', hooked);
if (!hooked) {
  console.log(JSON.stringify({ version, results, pageErrors }, null, 1));
  process.exit(1);
}
const names = await page.evaluate(() => window.__assistantTools.names);
const expected = [
  'get_current',
  'open_dashboard',
  'create_dashboard',
  'edit_dashboard',
  'open_alert_rule',
  'create_alert_rule',
  'edit_alert_rule',
  'open_contact_point',
  'create_contact_point',
  'edit_contact_point',
  'open_silence',
  'create_silence',
  'edit_silence',
  'open_explore',
  'open_notification_policies',
];
check(
  'all tools offered',
  expected.every((n) => names.includes(n)),
  expected.filter((n) => !names.includes(n)).join(',')
);

let r = await run('get_current');
let cur = JSON.parse(r.text || '{}');
check('get_current: dashboard', cur.kind === 'dashboard' && cur.dashboard?.panels?.[0]?.title === 'Walk', r.text);

r = await run('edit_dashboard', {
  operations: [{ op: 'replace', path: '/panels/id=1/title', value: 'Walk (edited)' }],
});
const titles = await page
  .locator('[data-testid^="data-testid Panel header"]')
  .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
check('edit_dashboard (patch)', !r.isError && titles.some((t) => t.endsWith('Walk (edited)')), r.text);

r = await run('open_dashboard', { uid: dash });
check('open_dashboard', !r.isError && path().startsWith(`/d/${dash}`), path());

r = await run('create_dashboard', {
  dashboard: {
    title: 'Compat new',
    time: { from: 'now-6h', to: 'now' },
    panels: [
      {
        id: 1,
        type: 'timeseries',
        title: 'New walk',
        gridPos: { x: 0, y: 0, w: 12, h: 8 },
        datasource: { type: 'grafana-testdata-datasource', uid: ds },
        targets: [{ refId: 'A', scenarioId: 'random_walk' }],
      },
    ],
  },
});
const newPanels = await page.locator('[data-viz-panel-key]').count();
check(
  'create_dashboard',
  !r.isError && path().startsWith('/dashboard/new') && newPanels === 1,
  `${path()} panels=${newPanels} ${r.text}`
);

r = await run('open_alert_rule', { uid: rule });
await page.waitForTimeout(1500);
cur = JSON.parse((await run('get_current')).text || '{}');
check(
  'open_alert_rule + get_current (view)',
  !r.isError &&
    path().includes(`/alerting/grafana/${rule}/view`) &&
    cur.kind === 'alert_rule' &&
    cur.rule?.title === 'Compat rule',
  path()
);

const ruleData = JSON.parse(
  before.rule ? JSON.stringify((await api(`/api/v1/provisioning/alert-rules/${rule}`)).data) : '[]'
);
r = await run('create_alert_rule', {
  title: 'Compat new rule',
  data: ruleData,
  condition: 'C',
  folder_uid: (await api(`/api/v1/provisioning/alert-rules/${rule}`)).folderUID,
  group: 'g1',
  labels: { team: 'compat' },
});
let v = await formValues();
check(
  'create_alert_rule',
  !r.isError && v?.name === 'Compat new rule' && v?.queries?.length === 3,
  JSON.stringify({ name: v?.name, q: v?.queries?.length })
);

r = await run('edit_alert_rule', { uid: rule, pending_period: '10m', labels: { severity: 'warning' } });
v = await formValues();
check(
  'edit_alert_rule',
  !r.isError && v?.evaluateFor === '10m' && v?.labels?.some((l) => l.key === 'severity'),
  `${path()} ${r.text} ${JSON.stringify({ for: v?.evaluateFor, uid: v?.uid, labels: v?.labels })}`
);
cur = JSON.parse((await run('get_current')).text || '{}');
check('get_current (rule form)', cur.kind === 'alert_rule' && cur.form?.evaluateFor === '10m', cur.kind);

r = await run('open_contact_point', { name: 'Compat webhook' });
check('open_contact_point', !r.isError && path().includes('/alerting/notifications/receivers/'), r.text);

r = await run('create_contact_point', {
  name: 'Compat email',
  integrations: [{ type: 'email', settings: { addresses: 'ops@example.com' } }],
});
v = await formValues();
check(
  'create_contact_point',
  !r.isError && v?.name === 'Compat email' && v?.items?.[0]?.settings?.addresses === 'ops@example.com',
  JSON.stringify({ name: v?.name, items: v?.items?.length })
);

r = await run('edit_contact_point', {
  name: 'Compat webhook',
  integrations: [{ index: 0, disable_resolve_message: true }],
});
v = await formValues();
check(
  'edit_contact_point',
  !r.isError && v?.items?.[0]?.disableResolveMessage === true && v?.items?.[0]?.settings?.url,
  JSON.stringify(v?.items?.[0] ?? null)
);
cur = JSON.parse((await run('get_current')).text || '{}');
check(
  'get_current (contact point form)',
  cur.kind === 'contact_point' && cur.form?.integrations?.[0]?.type === 'webhook',
  cur.kind
);

r = await run('create_silence', {
  matchers: [{ name: 'alertname', value: 'Compat rule' }],
  comment: 'compat new',
  duration: '2h',
});
v = await formValues();
check(
  'create_silence',
  !r.isError && v?.comment === 'compat new' && v?.matchers?.[0]?.value === 'Compat rule',
  JSON.stringify({ c: v?.comment })
);

r = await run('edit_silence', { id: silence, comment: 'compat edited' });
v = await formValues();
check('edit_silence', !r.isError && v?.comment === 'compat edited', JSON.stringify({ c: v?.comment }));

r = await run('open_silence', { id: silence });
check('open_silence', !r.isError && path().includes(`/alerting/silence/${silence}/view`), path());

r = await run('open_explore', { datasource_uid: ds, queries: [{ scenarioId: 'random_walk' }], from: 'now-30m' });
await page.waitForTimeout(1500);
cur = JSON.parse((await run('get_current')).text || '{}');
check(
  'open_explore + get_current (explore)',
  !r.isError && path().startsWith('/explore') && cur.kind === 'explore',
  JSON.stringify(cur.panes ?? cur.kind).slice(0, 120)
);

r = await run('open_notification_policies');
check('open_notification_policies', !r.isError && path().startsWith('/alerting/routes'), path());

// Provisioned rules can't be saved from Grafana's editor: refused, no form opened.
if (provisioned) {
  r = await run('edit_alert_rule', { uid: provisioned, pending_period: '5m' });
  check(
    'edit_alert_rule refuses a provisioned rule',
    /provision/i.test(r.text ?? '') && !path().includes(`/${provisioned}/edit`),
    `${path()} ${r.text}`
  );
}

// Answers as the signed-in user (not the LLM app's service account).
r = await run('user_info');
check('user_info is the signed-in user', !r.isError && /"login":\s*"admin"|admin/.test(r.text ?? ''), r.text);
r = await run('list_snapshots');
check('list_snapshots', !r.isError, r.text);

// Search (command palette) has "Open Grafana Assistant"; the home page prompt renders where the slot exists.
await page.goto(`${base}/`);
await page.waitForTimeout(3000);
await page.keyboard.press('Control+k');
await page.waitForTimeout(800);
await page.keyboard.type('Open Grafana Assistant');
await page.waitForTimeout(1200);
const paletteItem = page.getByText('Open Grafana Assistant', { exact: false }).first();
const inPalette = (await paletteItem.count()) > 0;
if (inPalette) {
  await paletteItem.click().catch(() => {});
  await page.waitForTimeout(1500);
}
check('search: Open Grafana Assistant', inPalette, inPalette ? '' : 'not in the command palette');
await page.keyboard.press('Escape').catch(() => {});
await page.goto(`${base}/`);
await page.waitForTimeout(4000);
const homePrompt = await page.locator('textarea').count();
console.log(`(home page prompt ${homePrompt ? 'shown' : 'not shown: this Grafana has no home page assistant slot'})`);

// Nothing was saved.
const after = {
  dashVersion: (await api(`/api/dashboards/uid/${dash}`)).dashboard.version,
  rule: JSON.stringify(await api(`/api/v1/provisioning/alert-rules/${rule}`), ['for', 'labels', 'title']),
  contactPoints: JSON.stringify(
    (await api('/api/v1/provisioning/contact-points')).map((c) => [c.name, c.disableResolveMessage])
  ),
  silence: (await api(`/api/alertmanager/grafana/api/v2/silence/${silence}`)).comment,
  dashboards: (await api('/api/search?type=dash-db')).length,
  rules: (await api('/api/v1/provisioning/alert-rules')).length,
};
check('nothing saved', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
console.log(`(answered ${discarded} unsaved-changes dialogs with Discard)`);

await browser.close();
const failed = results.filter((x) => !x.ok);
console.log(`Grafana ${version}: ${results.length - failed.length}/${results.length} checks passed`);
for (const x of results) {
  console.log(`  ${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.ok ? '' : `  -- ${x.detail}`}`);
}
process.exit(failed.length ? 1 : 0);
