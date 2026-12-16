// Used by check-dashboard-conversion.sh: compares the converter with Grafana's
// own classic -> v2 conversion (elements, layout, title, tags, time) and the
// round trip v2 -> classic -> v2. Exit code 1 on any difference.
const fs = require('fs');
const path = require('path');
const { classicToV2, v2ToClassic } = require('./dashboardJson.js');
const dir = process.argv[2];
const types = Object.fromEntries(
  JSON.parse(fs.readFileSync(path.join(dir, 'datasources.json'))).map((d) => [d.uid, d.type])
);
const prune = (v) => {
  if (v === null || v === undefined) {
    return undefined;
  }
  if (Array.isArray(v)) {
    const a = v.map(prune).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) {
      const x = prune(v[k]);
      if (x !== undefined) {
        o[k] = x;
      }
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
};
const same = (a, b) => JSON.stringify(prune(a) ?? {}) === JSON.stringify(prune(b) ?? {});
const firstDiff = (a, b, p = '') => {
  if (same(a, b)) {
    return null;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) {
    return `${p}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = firstDiff(a[k], b[k], `${p}.${k}`);
    if (d) {
      return d;
    }
  }
  return null;
};
let ok = 0;
const failures = [];
for (const f of fs.readdirSync(path.join(dir, 'v1'))) {
  const v1 = JSON.parse(fs.readFileSync(path.join(dir, 'v1', f)));
  const srv = JSON.parse(fs.readFileSync(path.join(dir, 'v2', f)));
  const typeOf = (u) => types[u];
  const mine = classicToV2(JSON.parse(JSON.stringify(v1)), typeOf).spec;
  const back = classicToV2(v2ToClassic(srv), typeOf).spec;
  const problems = [
    firstDiff(mine.elements, srv.elements, 'elements'),
    firstDiff(mine.layout, srv.layout, 'layout'),
    ...['title', 'tags', 'cursorSync'].map((k) => firstDiff(mine[k], srv[k], k)),
    firstDiff(
      { from: mine.timeSettings.from, to: mine.timeSettings.to },
      { from: srv.timeSettings.from, to: srv.timeSettings.to },
      'time'
    ),
    firstDiff(back.elements, srv.elements, 'roundtrip elements'),
    firstDiff(back.layout, srv.layout, 'roundtrip layout'),
  ].filter(Boolean);
  if (problems.length) {
    failures.push(`${f}: ${problems[0]}`);
  } else {
    ok++;
  }
}
console.log(`${ok} of ${ok + failures.length} dashboards convert exactly like Grafana's own conversion`);
failures.slice(0, 20).forEach((x) => console.log(`  DIFF ${x}`));
process.exit(failures.length ? 1 : 0);
