/**
 * No packages, browser profile, network or scratch files. Run node verify_v2.mjs.
 * Test the actual builder on controlled in-memory inputs, and the actual v2
 * bundle when available. Preview results never count as real-data acceptance.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('./', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const { createEngine, initialState, searchIndex, searchShips, fmtSign, mount, roundRatioHalfUp, validateBundle } =
  createRequire(import.meta.url)('./app.js');
const metaFile = read('data.js').trim();
assert.match(metaFile, /^window\.WOWS_DATA\s*=\s*\{/);
const local = JSON.parse(metaFile.slice(metaFile.indexOf('{'), metaFile.lastIndexOf('}') + 1));

function buildFixture() {
  // Exercise the CSV/JS contracts as well as KKT, tilting and aggregation.
  const py = String.raw`
import build_dataset as b
import numpy as np
import json, math
from copy import deepcopy
xx=[35.72,38.47,39.66,40.71,41.74,42.78,43.81,44.85,45.89,46.93,47.97,49.01,50.04,51.08,52.12,53.16,54.2,55.25,56.29,57.33,58.37,59.41,60.59,62.39,67.7]
def block(k,t):
    out=[]
    for i,w in enumerate(xx):
        p=1000+int(10000*math.exp(-((w-50)/6)**2))
        if k=='act':
            values=[(t+j)*(1+0.2*math.cos(j+.3*i)) for j in range(5)]
        else:
            values=[(w+.4*j+math.sin(w*.64+.4*t+j)*1.7)/100 for j in range(5)]
        out.append([str(i+1),str(p),str(w/100),*map(str,values)])
    return out
activity=[]
for tier in b.OBSERVED:
    activity.extend([[f'Tier {tier} average'],[],[],*block("act",tier),[]])
rows=[]
for k in b.METRICS:
    cells=[sum(row,[]) for row in zip(*(block(k,t) for t in b.OBSERVED))]
    rows.extend([[f'Tier 10 {k}:'],[],(['#']+['']*7)*3,*cells,[]])
x,wins,act=b.parse_bd(rows,activity)
q=chr(96)
names={}
items=[]
for tier in (6,8,10,11):
    for j,k in enumerate(b.CLASSES):
        if tier==8 and j==4: continue
        for i in range(4):
            sid=str(100000+tier*100+j*10+i)
            zh=f'测试{tier}-{j}-{i}'
            en=f'Test {tier}-{j}-{i}'
            if tier==10 and j==4:
                zh=['连枷','射水鱼','空档样本','低样本'][i]
                en=['Thrasher','Archerfish','Zero','Low'][i]
            if tier==10 and j==2:
                zh=['得梅因','布伦努斯','<b>文本</b>','测试船'][i]
                en=['Des Moines','Brennus','<script>alert(1)</script>','Test Ship'][i]
            names[sid]={'type':k,'tier':tier,'name_zh-cn':zh}
            items.append((sid,en,tier,j,i))
items.append(('9999','Excluded',3,2,2))

def ship(sid,name,tier,j,i,r):
    sub=[]
    for band in range(3):
        for z in range(3):
            g=600+band*83+r*50+j*60+z
            if i==2 and j==4 and band==0: g=0
            if i==3 and band==2: g=1
            w=round(g*(.445+.065*band+.002*j+.003*i+.0015*r))
            row=dict(games=g,wins=w,surv=g//4,players=10,xp='0xabc',cap=1,damage='17500.75',
                     pot='2e6',spot=50000,frags=i+1)
            row['def']=0
            sub.append('{'+','.join(f'{k}:{v}' for k,v in row.items())+'}')
    return '{name:'+q+name+q+',id:'+sid+',index:'+q+'idx'+sid+q+',tier:'+str(tier)+',brackets:['+','.join(sub)+']}'

def source(reg,r):
    body=','.join(ship(*s,r) for s in items)
    games=sum(map(int,b.re.findall(r'games:(\d+)',body)))
    return f'var e={q}0.15.10{q},t={q}{reg}{q},n={q}3{q},i={games},r=500,a=['+body+'];'
sources={reg:source(reg,r) for r,reg in enumerate(b.SERVERS)}
raw={r:b.parse_shiptool(text,r) for r,text in sources.items()}
d=b.make_bundle(x,wins,act,names,raw)
assert d["bd"]["10"] is not d["bd"]["11"]
assert d["bd"]["10"]["classes"]["SS"]["resid"] is not d["bd"]["11"]["classes"]["SS"]["resid"]
assert d["bd"]["5"]["classes"] is not d["bd"]["6"]["classes"]
assert d["regions"]["all"]["ships"]["101043"]["f7"]["high"] is None
assert d["regions"]["all"]["ships"]["101043"]["f7"]["mid"] is not None
assert d["regions"]["all"]["ships"]["101042"]["f7"]["low"] is None
record=d["regions"]["asia"]["ships"]["101040"]
assert math.isclose(record["f7"]["low"]["dmg"], float((b.Decimal("52502.25") / record["g"][0]).quantize(b.Decimal("0.1"), rounding=b.ROUND_HALF_UP)), abs_tol=1e-12)
assert math.isclose(record["f7"]["low"]["pot"], float((b.Decimal("6000000") / record["g"][0]).quantize(b.Decimal("0.1"), rounding=b.ROUND_HALF_UP)), abs_tol=1e-12)
assert d["meta"]["coverage"]["all"]["excluded_games"]>0
assert np.allclose(b.difference2(x) @ (x*x), 2, atol=1e-10)
assert np.allclose(b.difference2(x) @ x, 0, atol=1e-10)
for games in ([1,1,100000],[10,99999,1],[1,2,1],[200000,1,100000]):
    assert b.tilt(x,d['bd']['6']['classes']['CA'],games,'tail')[1]['max_error']<b.MASS_TOL
assert b.tilt(x,d['bd']['6']['classes']['CA'],[1,0,4],'fallback')[1]['mode']=='eu12'
def invalid(fn):
    try: fn()
    except (AssertionError,ValueError): return
    raise AssertionError("bad input was accepted")
for old,new in (('surv:150','surv:601'),('wins:267','wins:610'),('damage:17500.75','damage:-17500.75'),
                ('id:100601','id:100600'),('pot:2e6','pot:NaN')):
    assert old in sources["asia"]
    invalid(lambda:b.parse_shiptool(sources["asia"].replace(old,new,1),'asia'))
invalid(lambda:b.parse_shiptool(sources["com"],'eu'))
bad=deepcopy(raw)
bad['eu']['version']='0.15.9'
invalid(lambda:b.merge_servers(bad))
bad=deepcopy(raw)
bad['com']['games']+=42
invalid(lambda:b.make_bundle(x,wins,act,names,bad))
for idx,value in ((0,'0'),(2,'NaN'),(2,'0.97')):
    bad=deepcopy(activity)
    bad[3][idx]=value
    invalid(lambda:b.parse_bd(rows,bad))
bad=deepcopy(rows)
bad[3][8]='2'
invalid(lambda:b.parse_bd(bad,activity))
print(json.dumps(d,allow_nan=False,ensure_ascii=True))
`;
  const candidates = process.platform === 'win32'
    ? [['python', ['-B', '-X', 'utf8', '-c', py]], ['py', ['-3', '-B', '-X', 'utf8', '-c', py]], ['python3', ['-B', '-X', 'utf8', '-c', py]]]
    : [['python3', ['-B', '-X', 'utf8', '-c', py]], ['python', ['-B', '-X', 'utf8', '-c', py]]];
  let result = null;
  for (const [cmd, args] of candidates) {
    const r = spawnSync(cmd, args, {
      cwd: fileURLToPath(root), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
    });
    if (!r.error && r.status === 0) { result = r; break; }
    result = r;
  }
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const sum = a => a.reduce((s, x) => s + x, 0);
const avg = a => sum(a) / a.length;
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b} (${tol})`);
const vec = (a, b, tol) => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => close(v, b[i], tol));
};
const indices = [0, 1, 2];
const fields = ['low', 'mid', 'high'];
const fresh = (data, region = 'all', centroidMode = 'tilted', useEB = true) =>
  ({ ...initialState(data), region, centroidMode, useEB });
const samples = [40, 49.99, 50, 50.01, 57.83, 60];

function verifyBundle(data) {
  const { meta, bd, catalog, regions } = data, { W25: xs, thresholds: lim } = meta;
  const engine = createEngine(data);
  assert.equal(meta.schema, 2);
  assert.equal(xs.length, 25);
  assert.deepEqual(meta.support, [xs[0], xs.at(-1)]);
  assert.ok(xs.every((w, i) => Number.isFinite(w) && (!i || xs[i - 1] < w)));
  assert.deepEqual([lim.low, lim.high, lim.metricMin, lim.priorN, lim.rankMin], [47.5, 55, 10, 300, 500]);
  const branch = w => w < lim.low ? 0 : w < lim.high ? 1 : 2;
  assert.deepEqual([branch(47.499), branch(47.5), branch(55)], [0, 1, 2]);
  const masked = (values, i) => values.filter((_, j) => branch(xs[j]) === i);
  const expected = (weights, arr, i) => sum(masked(weights.map((v, j) => v * arr[j]), i)) / sum(masked(weights, i));
  let maxR = 0, maxP = 0, calibrated = 0, missing = 0, checks = 0;
  for (const [t, d] of Object.entries(bd)) {
    const source = [5, 11].includes(+t) ? 'borrowed' : [7, 9].includes(+t) ? 'interpolated' : 'observed';
    assert.equal(d.curvature_source, source);
    assert.equal(d.centroid_source, source);
    assert.ok(!('rts_wr' in d));
    for (const c of Object.values(d.classes)) {
      assert.ok(!('quad' in c) && !('top7' in c));
      assert.equal(c.weights.length, xs.length);
      assert.equal(c.resid.length, xs.length);
      assert.ok(c.weights.every(w => Number.isFinite(w) && w >= 0));
      for (const i of indices) {
        const mu = expected(c.weights, c.resid, i);
        close(mu, 0, 1e-8);
        close(mu, c.diagnostics.means[i]);
        close(c.centroids[i], expected(c.weights, xs, i));
        close(c.wr3[i], expected(c.weights, c.wr, i));
        maxR = Math.max(maxR, Math.abs(mu));
      }
      close(engine.interpolate(xs, c.resid, 50), c.diagnostics.r50);
    }
  }
  function checkStats(s) {
    assert.deepEqual(s.g, s.f7.g);
    for (const i of indices) {
      const g = s.g[i], w = s.w[i], metrics = s.f7[fields[i]];
      assert.ok(Number.isSafeInteger(w) && Number.isSafeInteger(g) && w >= 0 && g >= w);
      if (g < lim.metricMin) assert.equal(metrics, null);
      else {
        assert.deepEqual(Object.keys(metrics).sort(), ['cap', 'def', 'dmg', 'frags', 'pot', 'spot', 'surv']);
        assert.ok(Object.values(metrics).every(v => Number.isFinite(v) && v >= 0));
        assert.ok(metrics.surv <= 100);
      }
    }
    checks++;
  }
  for (const [r, region] of Object.entries(regions)) {
    const c = meta.coverage[r];
    assert.equal(meta.version, region.version);
    assert.ok(!('players' in region));
    assert.equal(c.header_games, region.games);
    assert.equal(c.header_games, c.parsed_games);
    assert.equal(c.parsed_games, c.valid_games + c.excluded_games);
    const ships = Object.entries(region.ships);
    assert.equal(c.valid_games, sum(ships.map(([, s]) => sum(s.g))));
    assert.equal(c.valid_ships, ships.length);
    assert.equal(c.rank_eligible, ships.filter(([, s]) => Math.min(...s.g) >= lim.rankMin).length);
    const aggs = {};
    for (const [id, s] of ships) {
      const m = catalog[id], key = `${m.tier}_${m.cls}`;
      const a = aggs[key] ??= { g: [0, 0, 0], w: [0, 0, 0] };
      checkStats(s);
      for (const k of ['g', 'w']) for (const i of indices) {
        a[k][i] += s[k][i];
        if (r === 'all') assert.equal(s[k][i], sum(['eu', 'asia', 'com'].map(n => regions[n].ships[id]?.[k][i] || 0)));
      }
    }
    for (const [k, s] of Object.entries(region.classes)) {
      checkStats(s);
      assert.deepEqual(aggs[k].g, s.g);
      assert.deepEqual(aggs[k].w, s.w);
      const [t, cls] = k.split('_'), c = bd[t].classes[cls], info = s.calibration;
      vec(c.centroids, s.centroids.eu12);
      if (info.mode !== 'tilted') {
        assert.ok(info.reason);
        vec(s.centroids.eu12, s.centroids.tilted);
        missing++;
        continue;
      }
      calibrated++;
      const [a, b] = info.coefficients;
      const log = xs.map((w, i) => {
        const u = (w - 50) / 10;
        return Math.log(c.weights[i]) + a * u + b * u * u;
      });
      const tilted = log.map(v => Math.exp(v - Math.max(...log)));
      for (const i of indices) {
        const p = sum(masked(tilted, i)) / sum(tilted);
        const target = s.g[i] / sum(s.g);
        close(p, target, 1e-7);
        close(p, info.achieved[i]);
        close(expected(tilted, xs, i), s.centroids.tilted[i]);
        maxP = Math.max(maxP, Math.abs(p - target));
      }
    }
  }
  assert.equal(calibrated, meta.diagnostics.tilted_count);
  assert.equal(missing, meta.diagnostics.fallback_count);
  console.log(`  数据校验  ${checks} 船/舰种记录  |max M(R)|=${maxR.toExponential(3)} pp  max Δp=${maxP.toExponential(3)}  倾斜/回退 ${calibrated}/${missing}`);
}

function verifyMath(data) {
  const model = createEngine(data), defaults = fresh(data);
  const { evaluate, available, analyze, prepare, inverse, compare, wilson } = model;
  const { meta } = data, xs = meta.W25;
  const initial = prepare(defaults), a = initial.ships[defaults.shipA], b = initial.ships[defaults.shipB];
  const cases = [];
  const modes = data.meta.preview ? ['eu12'] : ['eu12', 'tilted'];
  const mass = (row, i) => row.w[i] ?? avg(row.win_bounds[i]);
  for (const region of Object.keys(data.regions)) for (const mode of modes) for (const eb of [false, true]) {
    const s = { ...defaults, region, centroidMode: mode, useEB: eb };
    const fit = prepare(s);
    cases.push({ s, fit, list: Object.values(fit.ships).filter(available) });
  }
  const test = (i, label, body) => {
    const note = body();
    console.log(`  PASS ${String(i).padStart(2, '0')}  ${label}${note ? '  ·  ' + note : ''}`);
  };

  test(1, '关闭曲率还原三档直线，留一先验与独立回归一致', () => {
    let n = 0;
    for (const { s, list } of cases) for (const f of list) {
      const c = f.group.summary, row = f.stats, coords = c.centroids[s.centroidMode];
      const yy = indices.map(i => {
        const others = c.g[i] - row.g[i];
        const prior = others > 0 ? (mass(c, i) - mass(row, i)) / others : coords[i] / 100;
        const n = s.useEB ? 300 : 0;
        close(f.priorShare[i], n / (n + row.g[i]));
        return (mass(row, i) + n * prior) * 100 / (row.g[i] + n);
      });
      // Pairwise slope identity, independent of the centered implementation.
      const pairs = [[0, 1], [1, 2], [0, 2]];
      const dx = pairs.map(([i, j]) => coords[i] - coords[j]);
      const dy = pairs.map(([i, j]) => yy[i] - yy[j]);
      const beta = sum(dx.map((x, j) => x * dy[j])) / sum(dx.map(x => x * x));
      close(f.beta, beta);
      close(f.alpha, avg(yy) - 50 + beta * (50 - avg(coords)));
      const w = samples[n++ % samples.length];
      const pred = evaluate(f, w, 0);
      close(pred.composite, 50 + f.alpha + f.beta * (w - 50));
      assert.equal(pred.linear, pred.composite);
      assert.equal(f.effectiveMode, s.useEB ? 'eb' : 'raw');
    }
    return n + ' 次拟合';
  });

  test(2, '50% 复合底子、线性预期与 α 分离', () => {
    let distinct = 0;
    for (const { list } of cases) for (const f of list) {
      const p = evaluate(f, 50, .75);
      const r50 = data.bd[f.meta.tier].classes[f.meta.cls].diagnostics.r50;
      close(p.linear50, 50 + f.alpha);
      close(p.composite - p.linear50, .75 * r50);
      if (Math.abs(p.composite - p.linear50) > 1e-6) distinct++;
    }
    assert.ok(distinct > 0);
  });

  test(3, '同级同舰种曲率抵消、原始 α 与相对坐标同序', () => {
    for (const W of samples) for (const coord of ['abs', 'rel']) {
      const s = { ...defaults, W, coord, lambda: 1, scope: 'peer' };
      const pool = model.strengthPool(s, initial);
      assert.equal(pool.adjusted, false);
      assert.equal(pool.relative, coord === 'rel');
      for (const p of pool.points) {
        const linear = evaluate(p.fit, W, 0).composite - evaluate(a, W, 0).composite;
        close(linear, p.value - pool.origin.value);
        close(linear, model.strengthDelta(p, pool.origin, W));
        close(p.x, p.fit.alpha - (pool.relative ? initial.env[a.meta.tier].alpha : 0));
      }
      const result = compare(a, b, W, 1);
      for (const h of result.solutions) {
        close(evaluate(a, h.lo, 1).composite, evaluate(b, h.lo, 1).composite, 1e-6);
      }
    }
  });

  test(4, '跨舰种 α*(W) 反转、优势区、榜单与 KPI 同步', () => {
    let checked = 0, reversals = 0;
    for (const { s, fit } of cases) {
      for (const scope of ['custom', 'tier']) for (const W of samples) for (const lambda of [0, .35, 1]) {
        const result = analyze({ ...s, scope, W, lambda, coord: 'rel', task: 'compare' }, fit);
        const { pool, a: ref, ev } = result;
        assert.ok(ev);
        assert.equal(pool.adjusted, lambda !== 0);
        assert.equal(pool.relative, scope !== 'custom');
        close(pool.origin.value, ev.composite);
        assert.equal(pool.ranked.length, pool.points.filter(p => p.fit.rankEligible).length);
        for (let i = 1; i < pool.ranked.length; i++) {
          const p = pool.ranked[i], prev = pool.ranked[i - 1];
          assert.ok(prev.value >= p.value && prev.rank <= p.rank);
        }
        for (const p of pool.points) {
          const delta = p.value - ev.composite;
          close(model.strengthDelta(p, pool.origin, W), delta);
          if (!pool.relative) close(p.x, p.fit.alpha + p.correction);
          const straight = p.fit.alpha - ref.alpha + (W - 50) * (p.fit.beta - ref.beta);
          if (straight * delta < -1e-8) reversals++;
          checked++;
        }
        if (pool.rank) assert.equal(pool.rank, 1 + pool.ranked.filter(p => p.value > ev.composite + 1e-10).length);
      }
    }
    assert.ok(reversals > 0);
    const custom = analyze({ ...defaults, scope: 'custom', tiers: [6], classes: ['BB'], coord: 'rel' }, initial);
    assert.equal(custom.pool.rank, null);
    assert.equal(custom.pool.excludesA, true);
    assert.equal(custom.pool.relative, false);
    assert.ok(custom.pool.points.every(p => p.fit.meta.tier === 6 && p.fit.meta.cls === 'BB'));
    return `${checked} 次比较，${reversals} 次线性与复合异序`;
  });

  test(5, 'W = 40 / 49.99 / 50 / 50.01 / 60 的半平面、竖线与边界', () => {
    const rect = { xMin: -6, xMax: 6, yMin: 0, yMax: 2 }, origin = { x: .25, y: .9 };
    function inside(poly, p) {
      return poly.every((v, i) => {
        const n = poly[(i + 1) % poly.length];
        return (n.x - v.x) * (p.y - v.y) - (n.y - v.y) * (p.x - v.x) >= -1e-11;
      });
    }
    for (const W of samples) {
      const { polygon, line } = model.clipStrength(rect, origin, W);
      assert.equal(line.length, 2);
      for (const pt of line) {
        close(model.strengthDelta(pt, origin, W), 0);
        assert.ok(pt.x >= -6 && pt.x <= 6 && pt.y >= 0 && pt.y <= 2);
        if (W === 50) close(pt.x, origin.x);
      }
      for (const pt of polygon) assert.ok(model.strengthDelta(pt, origin, W) >= -1e-10);
      for (let i = -60; i <= 60; i++) for (let j = 0; j <= 40; j++) {
        const p = { x: i / 10, y: j / 20 };
        const delta = p.x + (W - 50) * p.y - (origin.x + (W - 50) * origin.y);
        assert.equal(inside(polygon, p), delta >= -1e-11);
      }
    }
    assert.equal(model.clipStrength(rect, { x: -6, y: .9 }, 50).line.length, 2);
    assert.equal(model.clipStrength(rect, { x: 7, y: .9 }, 50).polygon.length, 0);
    assert.equal(model.clipStrength(rect, { x: -7, y: .9 }, 50).polygon.length, 4);
  });

  test(6, '等权环境、四因子守恒与 D_skill(50) 严格为零', () => {
    let worst = 0, n = 0;
    for (const { fit, list } of cases) {
      const contexts = new Map();
      for (const f of list) {
        const t = f.meta.tier, env = fit.env[t], c = f.group;
        if (!available(c) || !available(env)) continue;
        for (const W of [xs[0], 49.99, 50, 50.01, 60, xs.at(-1)]) for (const lambda of [0, .67, 1]) {
          const key = [t, W, lambda].join('/');
          if (!contexts.has(key)) {
            const rows = ['CV', 'BB', 'CA', 'DD'].map(cls => fit.classes[`${t}_${cls}`]).filter(available);
            const H = w => avg(rows.map(g => evaluate(g, w, lambda).composite));
            const h = H(W);
            close(h, evaluate(env, W, lambda).composite);
            contexts.set(key, { h, h50: H(50) });
          }
          const { h, h50 } = contexts.get(key);
          const d = model.breakdown(f, env, W, lambda);
          const total = evaluate(f, W, lambda).composite;
          close(d.D_env, h - W);
          close(d.D_base, evaluate(c, 50, lambda).composite - h50);
          close(d.D_skill, evaluate(c, W, lambda).composite - h - d.D_base);
          close(d.D_skill, d.leverage + d.curvature);
          close(d.D_ship, total - evaluate(c, W, lambda).composite);
          if (W === 50) assert.equal(d.D_skill, 0);
          const error = Math.abs(W + d.D_env + d.D_base + d.D_skill + d.D_ship - total);
          worst = Math.max(worst, error);
          n++;
        }
      }
    }
    assert.ok(n > 0 && worst < 1e-8);
    return `${n} 次，最大 ${worst.toExponential(3)} pp`;
  });

  test(7, '原始缺档明确不可用，留一分母为零有标记', () => {
    let found = 0;
    for (const { fit, s } of cases) for (const f of Object.values(fit.ships)) {
      if (!f.stats || Math.min(...f.stats.g) !== 0) continue;
      found++;
      assert.equal(f.rankEligible, false);
      if (s.useEB) {
        assert.equal(f.effectiveMode, 'eb');
        assert.equal(f.priorShare[f.stats.g.indexOf(0)], 1);
      } else {
        assert.equal(f.effectiveMode, 'unavailable');
        assert.equal(evaluate(f, 50, 1), null);
        assert.equal(analyze({ ...s, shipA: f.id }, fit).pool.rank, null);
      }
    }
    assert.ok(found);
    const ownClass = { ...a.group, summary: { ...a.group.summary, g: a.stats.g, w: a.stats.w } };
    const alone = model.fitShip('all', 'tilted', true, a.id, ownClass);
    assert.deepEqual(alone.priorFallback, indices);
    assert.ok(available(alone) && Number.isFinite(alone.alpha));
    return found + ' 个缺档场景';
  });

  test(8, '500 场边界、未达标参照与缺档船不占名次', () => {
    const clone = structuredClone(data);
    const row = clone.regions.all.ships[a.id], engine = createEngine(clone);
    for (const n of [0, 1, 499, 500, 501]) {
      row.g = [n, 900, 1000];
      row.w = [Math.floor(n / 2), 450, 515];
      for (const eb of [true, false]) {
        const result = engine.analyze({ ...defaults, useEB: eb });
        assert.equal(result.a.minGames, n);
        assert.equal(result.a.rankEligible, n >= 500);
        assert.equal(result.pool.rank !== null, n >= 500);
        assert.equal(result.pool.ranked.some(p => p.id === a.id), n >= 500);
        assert.equal(!!result.ev, n > 0 || eb);
      }
    }
  });

  test(9, '分段逆算、倒 U、多解、水平解、无解、低斜率、反转与相切', () => {
    const fit = fn => ({ effectiveMode: 'raw', alpha: 0, beta: 0, resid: xs.map(x => fn(x) - 50) });
    const arch = fit(x => 65 - Math.abs(x - xs[12]));
    const flat = fit(() => 50);
    const multi = inverse(arch, 61, 1);
    assert.equal(multi.kind, 'multiple');
    vec(multi.solutions.map(e => e.lo), [xs[12] - 4, xs[12] + 4]);
    assert.equal(inverse(arch, 65, 1).kind, 'unique');
    assert.equal(inverse(arch, 70, 1).kind, 'none');
    assert.equal(inverse(flat, 50.000001, 1).kind, 'none');
    const horizontal = inverse(flat, 50, 1);
    assert.equal(horizontal.kind, 'interval');
    assert.equal(horizontal.solutions[0].lo, xs[0]);
    assert.equal(horizontal.solutions[0].hi, xs.at(-1));
    const plateau = fit(x => 51 + Math.min(0, x - xs[5]) + Math.max(0, x - xs[14]));
    const seg = inverse(plateau, 51, 1);
    assert.equal(seg.kind, 'interval');
    assert.equal(seg.solutions[0].lo, xs[5]);
    assert.equal(seg.solutions[0].hi, xs[14]);
    assert.ok(compare(plateau, fit(() => 51), 50, 1).solutions[0].reversal);
    assert.deepEqual(compare(arch, fit(() => 61), 50, 1).solutions.map(s => s.reversal), [true, true]);
    assert.equal(compare(arch, fit(() => 65), 50, 1).solutions[0].reversal, false);
    const tiny = inverse({ ...flat, beta: .00001 }, 50.00004, 1);
    assert.equal(tiny.kind, 'unique');
    assert.equal(tiny.unstable, true);
    close(tiny.solutions[0].lo, 54, 1e-6);
    const wave = fit(x => 50 + (xs.indexOf(x) % 2 ? 1 : -1));
    assert.equal(inverse(wave, 50, 1).solutions.length, xs.length - 1);
    let worst = 0, n = 0;
    for (const { list } of cases) for (let i = 0; i < list.length; i += 5) {
      const f = list[i];
      for (const w of [xs[0], 50, 57.83, xs.at(-1)]) {
        const lambda = i % 2 ? 1 : .57;
        const target = evaluate(f, w, lambda).composite;
        const hit = inverse(f, target, lambda);
        assert.ok(hit.solutions.some(s => s.lo - 1e-6 <= w && w <= s.hi + 1e-6));
        for (const s of hit.solutions) {
          const error = Math.abs(evaluate(f, s.lo, lambda).composite - target);
          worst = Math.max(worst, error);
          n++;
        }
      }
    }
    assert.ok(n > 0 && worst < 1e-6);
    assert.throws(() => evaluate(a, xs[0] - .01, 1), RangeError);
    assert.throws(() => evaluate(a, xs.at(-1) + .01, 1), RangeError);
    return `${n} 个解，最大回代误差 ${worst.toExponential(3)} pp`;
  });

  test(10, '个人战绩按船隔离、两种填法、内联校验和 Wilson 端点', () => {
    const { changeRecord, recordFor, validateRecord, parsePercent } = model;
    const r1 = changeRecord({}, a.id, { games: '498', rate: '65.46%' });
    const r2 = changeRecord(r1, b.id, { games: '10', mode: 'wins', wins: '0' });
    const pick = id => analyze({ ...defaults, shipA: id, personalRecords: r2 }, initial).personal;
    assert.equal(pick(a.id).value.wr, 65.46);
    assert.equal(pick(b.id).value.wr, 0);
    assert.equal(validateRecord(recordFor(r1, b.id)).value, null);
    assert.deepEqual(changeRecord(r2, b.id, null), r1);
    for (const rate of ['-1', '101', 'Infinity', '1e2', '10%%', 'NaN', '45%foo', '']) {
      assert.equal(validateRecord({ ...r1[a.id], rate }).value, null);
    }
    for (const games of ['0', '-5', '3.3', '9e2', '', '300000000000000000']) {
      assert.equal(validateRecord({ ...r1[a.id], games }).value, null);
    }
    for (const wins of ['-1', '11', '1.5', '2e1', '']) assert.equal(validateRecord({ ...r2[b.id], wins }).value, null);
    assert.equal(validateRecord({ ...r2[b.id], wins: '10' }).value.wr, 100);
    assert.equal(parsePercent(' 57.83% '), 57.83);
    assert.equal(parsePercent('５７.８３％'), 57.83);
    vec(wilson(0, 10), [0, 27.75327998628892], 1e-9);
    vec(wilson(100, 10), [72.24672001371108, 100], 1e-9);
    // For p = 1/2 the bounds simplify to 50 * (1 ± z / sqrt(n + z²)).
    vec(wilson(50, 100), [40.383153036599566, 59.61684696340044], 1e-9);
    assert.throws(() => wilson(50, 0));
    assert.equal(fmtSign(-.0001), '0.00');
    const index = searchIndex(data, 'all');
    for (const query of ['DM', '得梅因', 'des moines', 'T10 CA DM']) {
      assert.equal(searchShips(index, query, 10, 'CA')[0].m.zh, '得梅因');
    }
    assert.deepEqual(searchShips(index, 'not-a-ship-123456789', '', ''), []);
  });
}

/**
 * Tiny in-memory DOM adapter to run the actual handlers against index.html.
 * Layout metrics here are synthetic. This does not replace a visual browser test.
 */
function makeDocument(html) {
  const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  let doc;
  class Node {
    constructor(tag, content) {
      this.tag = tag;
      this.value = '';
      this.className = '';
      this.dataset = new Proxy({}, { set: (o, k, v) => { o[k] = String(v); return true; } });
      this.attrs = {};
      this.style = { setProperty(k, v) { this[k] = v; } };
      this.nodes = [];
      this.listeners = {};
      this.parentElement = null;
      this.clientWidth = 820;
      this.clientHeight = 400;
      this.offsetHeight = 36;
      this.offsetTop = this.scrollTop = 0;
      this.hidden = this.disabled = this.checked = false;
      this.classList = {
        contains: k => this.className.split(/\s+/).includes(k),
        toggle: (k, on = !this.classList.contains(k)) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          if (on) set.add(k); else set.delete(k);
          this.className = [...set].join(' ');
        },
        add: k => this.classList.toggle(k, true), remove: k => this.classList.toggle(k, false)
      };
      if (content !== undefined) this.textContent = content;
    }
    get children() { return this.nodes.filter(n => typeof n === 'object'); }
    get textContent() { return this.nodes.map(n => typeof n === 'object' ? n.textContent : n).join(''); }
    set textContent(v) { this.replaceChildren(String(v)); }
    set innerHTML(v) { throw new Error('unsafe HTML insertion'); }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      else if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
      else if (['hidden', 'disabled', 'checked'].includes(k)) this[k] = true;
      else if (['id', 'step', 'type', 'value', 'name', 'role', 'min', 'max'].includes(k)) this[k] = String(v);
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      if (k.startsWith('data-')) return this.dataset[camel(k.slice(5))] ?? null;
      return this.attrs[k] ?? null;
    }
    removeAttribute(k) { delete this.attrs[k]; }
    contains(n) {
      for (let p = n; p; p = p.parentElement) if (this === p) return true;
      return false;
    }
    remove() {
      const p = this.parentElement;
      if (p) p.nodes.splice(p.nodes.indexOf(this), 1);
      this.parentElement = null;
    }
    append(...children) {
      for (const child of children) {
        if (child instanceof Node) {
          if (child.tag === 'fragment') { this.append(...child.nodes); continue; }
          child.remove();
          child.parentElement = this;
          this.nodes.push(child);
        } else this.nodes.push(String(child));
      }
    }
    replaceChildren(...items) {
      for (const n of this.children) n.parentElement = null;
      this.nodes = [];
      this.append(...items);
    }
    matches(selector) {
      if (selector[0] === '.') return this.classList.contains(selector.slice(1));
      const match = /^([\w-]*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(selector);
      if (!match || (match[1] && match[1] !== this.tag)) return false;
      if (!match[2]) return true;
      const v = this.getAttribute(match[2]);
      return v !== null && (match[3] === undefined || v === match[3]);
    }
    closest(s) {
      for (let p = this; p; p = p.parentElement) if (p.matches(s)) return p;
      return null;
    }
    querySelectorAll(s) {
      const all = [];
      function walk(n) {
        for (const child of n.children) {
          if (child.matches(s)) all.push(child);
          walk(child);
        }
      }
      walk(this);
      return all;
    }
    querySelector(s) { return this.querySelectorAll(s)[0]; }
    getElementById(id) {
      if (this.id === id) return this;
      for (const n of this.children) {
        const hit = n.getElementById(id);
        if (hit) return hit;
      }
      return null;
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    emit(type, options = {}) {
      const e = { type, target: this, clientX: 340, clientY: 200,
        preventDefault() { this.defaultPrevented = true; }, ...options };
      for (let p = this; p; p = p.parentElement) {
        for (const fn of p.listeners[type] || []) fn(e);
        if (['focus', 'blur', 'pointerenter', 'pointerleave'].includes(type)) break;
      }
      return e;
    }
    focus() {
      if (doc.activeElement === this) return;
      const old = doc.activeElement;
      doc.activeElement = this;
      old?.emit('blur', { relatedTarget: this });
      old?.emit('focusout', { relatedTarget: this });
      this.emit('focus');
      this.emit('focusin');
    }
    blur() {
      if (doc.activeElement === this) doc.activeElement = null;
      this.emit('blur');
      this.emit('focusout');
    }
    select() {}
    click(options = {}) {
      if (!this.disabled) this.emit('click', options);
    }
    showModal() { this.open = true; }
    close() { this.open = false; }
    getComputedTextLength() { return this.textContent.replace(/[\u3000-\u9fff]/g, 'xx').length * 7; }
    getBoundingClientRect() {
      const w = Number(this.attrs.width) || (this.id === 'tooltip' ? 260 : 213);
      const h = Number(this.attrs.height) || 135;
      return { left: 22, top: 70, right: w + 22, bottom: h + 70, width: w, height: h };
    }
  }
  doc = new Node('document');
  doc.createElement = name => new Node(name);
  doc.createElementNS = (_, name) => new Node(name);
  doc.createDocumentFragment = () => new Node('fragment');
  const stack = [doc], ids = new Set();
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g)) {
    const [, close, tag, attrs, text] = match;
    if (text !== undefined) {
      if (text.trim()) stack.at(-1).append(text.trim());
    } else if (close) {
      assert.equal(stack.pop().tag, tag);
    } else {
      const n = new Node(tag);
      for (const [, k, v] of attrs.matchAll(/([^\s=\/]+)(?:="([^"]*)")?/g)) n.setAttribute(k, v ?? '');
      if (n.id) { assert.ok(!ids.has(n.id), 'duplicate ' + n.id); ids.add(n.id); }
      stack.at(-1).append(n);
      if (!['meta', 'input', 'link', 'br'].includes(tag) && !attrs.endsWith('/')) stack.push(n);
    }
  }
  assert.equal(stack.length, 1);
  doc.documentElement = doc.children[0];
  doc.documentElement.clientWidth = 1280;
  doc.documentElement.clientHeight = 720;
  return { doc, win: new Node('window') };
}

function verifyUI(data) {
  const { doc, win } = makeDocument(read('index.html'));
  const frames = [];
  Object.assign(globalThis, {
    document: doc, window: win, getComputedStyle: () => ({ minWidth: '620px' }),
    requestAnimationFrame: fn => frames.push(fn)
  });
  const $ = id => {
    const n = doc.getElementById(id);
    assert.ok(n, 'missing #' + id);
    return n;
  };
  const flush = () => {
    assert.ok(frames.length <= 1, 'multiple redraws scheduled in one frame');
    frames.splice(0).forEach(fn => fn());
  };
  const choose = (id, v) => {
    const target = $(id).querySelector(`[data-value="${v}"]`);
    assert.ok(target && !target.disabled, id + '/' + v);
    target.click();
    flush();
  };
  const input = (id, v, event = 'input') => {
    $(id).value = v;
    $(id).emit(event);
    flush();
  };
  const change = (id, checked) => { $(id).checked = checked; $(id).emit('change'); flush(); };
  const key = (id, key) => { $(id).emit('keydown', { key }); flush(); };
  const visible = id => !$(id).hidden;
  const noBadNumbers = () => {
    for (const id of ['scatter', 'curve']) {
      for (const n of $(id).children) for (const v of Object.values(n.attrs)) {
        assert.ok(!/NaN|Infinity|undefined/.test(v), id + ' ' + v);
      }
      assert.ok(!/NaN|Infinity|undefined/.test($(id).textContent));
    }
  };
  mount(data);
  flush();
  const aName = $('shipA').value, bName = $('shipB').value;
  assert.ok(aName.includes('连枷') && bName.includes('射水鱼'));
  assert.equal(visible('comboB'), false);
  assert.ok($('ranking').children.length > 0);
  noBadNumbers();
  const before = $('kpiStrip').textContent;
  $('shipA').focus();
  $('shipA').click();
  input('shipA', 'nothing-matches-013456');
  assert.match($('resultsA').textContent, /没有匹配/);
  key('shipA', 'Enter');
  assert.equal($('kpiStrip').textContent, before);
  key('shipA', 'Escape');
  assert.equal($('shipA').value, aName);
  input('shipA', 'DM');
  key('shipA', 'ArrowDown');
  key('shipA', 'ArrowUp');
  assert.equal($('kpiStrip').textContent, before);
  key('shipA', 'Enter');
  assert.match($('kpiStrip').textContent, /得梅因/);
  input('shipA', '连枷');
  key('shipA', 'Enter');
  assert.equal($('shipA').value, aName);
  choose('taskTabs', 'compare');
  assert.ok(visible('comboB') && visible('comparison'));
  $('swap').click(); flush();
  assert.equal($('shipA').value, bName);
  $('swap').click(); flush();
  assert.equal($('shipA').value, aName);
  $('wrInput').emit('paste', { clipboardData: { getData: () => '57.83%' } });
  flush();
  assert.match($('kpiStrip').textContent, /57\.83%/);
  input('wrInput', '117');
  assert.ok(visible('wrError'));
  assert.match($('kpiStrip').textContent, /57\.83%/);
  key('wrInput', 'Escape');
  key('wrInput', 'ArrowUp');
  assert.equal($('wrInput').value, '57.93');
  key('wrSlider', 'ArrowLeft');
  assert.equal($('wrInput').value, '57.83');
  choose('quickW', '50');
  const vertical = $('scatter').querySelector('[data-line="iso"]');
  assert.equal(vertical.attrs.x1, vertical.attrs.x2);
  choose('scope', 'tier');
  assert.ok(visible('axisChip') || data.meta.preview);
  input('lambda', '0');
  assert.ok(!visible('axisChip'));
  input('lambda', '0.73');
  choose('coord', 'rel');
  choose('scope', 'custom');
  assert.ok($('coord').querySelector('[data-value="rel"]').disabled);
  choose('filterZone', '6');
  choose('filterZone', 'BB');
  assert.match($('kpiDetails').textContent, /筛选范围外/);
  assert.ok($('ranking').querySelectorAll('button').every(item => item.title.includes('VI BB')));
  choose('filterZone', 'BB');
  choose('filterZone', '6');
  for (const zoom of ['1.5', '2', '1']) { choose('zoom', zoom); noBadNumbers(); }
  choose('scope', 'peer');
  assert.equal($('layer-points').checked, true);
  assert.equal($('layer-linear').checked, false);
  assert.ok($('curveFoot').textContent.includes('实测折线斜率'));
  $('openSettings').click();
  assert.ok($('settings').open);
  change('eu12', true);
  if (!data.meta.preview) {
    change('nga10k', true);
    assert.ok($('modelSummary').textContent.includes('NGA 1万场实测质心'));
    assert.ok($('settingReadout').textContent.includes('45.008%'));
    assert.ok($('audit').textContent.includes('45.0080%'));
  }
  change('eb', false);
  change('eb', true);
  $('resetModel').click(); flush();
  $('finishSettings').click();
  assert.ok(!$('settings').open);
  choose('taskTabs', 'personal');
  input('myResult', '62%');
  input('myGames', '300');
  $('fillExample').click(); flush();
  assert.equal($('shipA').value, aName);
  assert.equal($('wrInput').value, '50');
  assert.match($('personalBox').textContent, /Wilson/);
  const record = $('myResult').value;
  input('shipA', '射水鱼'); key('shipA', 'Enter');
  assert.equal($('myResult').value, '');
  assert.equal($('myGames').value, '');
  assert.ok(!visible('personalBox'));
  choose('entryMode', 'wins');
  input('myGames', '7');
  input('myResult', '8');
  assert.ok(visible('resultError'));
  assert.ok(!visible('personalBox'));
  input('myResult', '7');
  assert.ok(visible('personalBox'));
  assert.match($('personalBox').textContent, /100\.00%/);
  choose('yMode', 'excess');
  for (const key of ['linear', 'points', 'band', 'class', 'env', 'old']) change('layer-' + key, true);
  assert.ok($('curve').querySelector('[data-area="envelope"]'));
  const personal = $('curve').querySelector('[data-mark="personal"]');
  assert.ok(+personal.attrs.y > 0 && +personal.attrs.y < +$('curve').attrs.height);
  input('shipA', '连枷'); key('shipA', 'Enter');
  assert.equal($('myResult').value, record);
  assert.ok(visible('undoExample'));
  $('undoExample').click(); flush();
  assert.equal($('myResult').value, '62%');
  assert.equal($('myGames').value, '300');
  assert.ok(!visible('undoExample'));
  $('clearRecord').click(); flush();
  assert.ok(!visible('personalBox'));
  for (const k of ['low', 'mid', 'high']) {
    choose('band', k);
    assert.ok($('factorNote').textContent.includes(data.meta.brackets[k]));
    assert.equal($('factors').querySelectorAll('tr').length, 8);
  }
  for (const r of ['asia', 'com', 'eu', 'all']) {
    choose('regionTabs', r);
    assert.equal($('shipA').value, aName);
    assert.ok($('modelSummary').textContent.includes(data.meta.st_window));
    assert.ok($('curveNote').textContent.includes('超额'));
    assert.ok($('eraCaption').textContent.includes('欧服'));
    noBadNumbers();
  }
  const dot = $('scatter').querySelector('.dot');
  for (const x of [0, 1279]) for (const y of [0, 719]) {
    dot.emit('pointerover', { clientX: x, clientY: y });
    assert.ok(visible('tooltip'));
    const left = parseFloat($('tooltip').style.left), top = parseFloat($('tooltip').style.top);
    assert.ok(left >= 0 && top >= 0 && left + 260 <= 1280 && top + 135 <= 720);
  }
  choose('quickW', '60');
  assert.ok(!visible('tooltip'));
  $('scatter').querySelector('.dot').click();
  assert.ok(visible('pointMenu'));
  $('pointB').click(); flush();
  assert.ok(visible('comparison'));
  const unsafeName = Object.values(data.catalog).find(m => m.zh === '<b>文本</b>');
  if (unsafeName) {
    input('shipA', '文本'); key('shipA', 'Enter');
    assert.ok($('kpiStrip').textContent.includes(unsafeName.zh));
    assert.equal($('kpiStrip').querySelector('script'), undefined);
  }
  const absent = Object.values(data.catalog).find(m => data.regions.all.ships[m.id] && !data.regions.eu.ships[m.id]);
  if (absent) {
    input('shipA', absent.zh); key('shipA', 'Enter');
    choose('regionTabs', 'eu');
    assert.ok($('shipA').value.includes(absent.zh));
    assert.match($('kpiStrip').textContent, /该服无数据/);
    assert.ok(!$('scatter').querySelector('[data-line="iso"]'));
    choose('regionTabs', 'all');
  }
  const zeroId = Object.keys(data.regions.all.ships).find(id => data.regions.all.ships[id].g.includes(0));
  if (zeroId) {
    input('shipA', data.catalog[zeroId].zh); key('shipA', 'Enter');
    change('eb', false);
    assert.match($('kpiDetails').textContent, /不可用/);
    assert.ok(!$('scatter').querySelector('[data-line="iso"]'));
    assert.ok(!$('kpiDetails').textContent.includes('排第'));
    change('eb', true);
    assert.match($('kpiDetails').textContent, /未达标/);
    assert.ok($('scatter').querySelector('[data-line="iso"]'));
  }
  doc.documentElement.clientWidth = 360;
  $('scatter').parentElement.clientWidth = 307;
  $('curve').parentElement.clientWidth = 307;
  globalThis.getComputedStyle = () => ({ minWidth: '0px' });
  win.emit('resize'); flush();
  for (const id of ['scatter', 'curve']) {
    const w = Number($(id).attrs.width);
    assert.ok(w >= 280 && w <= 307, `mobile ${id} width ${w} should fit 307px viewport`);
  }
  const scatterChildren = $('scatter').children;
  const lastHitIdx = scatterChildren.map(n => n.className === 'dot-hit').lastIndexOf(true);
  const firstDotIdx = scatterChildren.findIndex(n => n.className === 'dot');
  assert.ok(lastHitIdx >= 0 && firstDotIdx > lastHitIdx, 'all .dot-hit circles must render beneath .dot circles');
  for (const zoom of ['1.5', '2', '1']) { choose('zoom', zoom); noBadNumbers(); }
  const curveArea = $('curve').querySelector('[data-curve-area="1"]');
  assert.ok(curveArea, 'curve area should exist');
  curveArea.emit('pointerdown', { clientX: 160, clientY: 160, pointerType: 'touch' });
  assert.ok(visible('tooltip'), 'touch pointerdown on curve should open tooltip');
  curveArea.emit('pointerleave', { pointerType: 'touch' });
  assert.ok(visible('tooltip'), 'touch pointerleave should keep tooltip visible until tap outside');
  curveArea.emit('pointerleave', { pointerType: 'mouse' });
  assert.ok(!visible('tooltip'), 'mouse pointerleave should hide tooltip');
  // Exact half-up boundary parity check (2569 / 8000 * 100 = 32.1125 -> 32.113)
  assert.equal(roundRatioHalfUp(2569, 8000, 3, 100), 32.113);
  assert.throws(() => validateBundle({ ...data, meta: { ...data.meta, tiers: undefined } }));
  assert.throws(() => validateBundle({ ...data, meta: { ...data.meta, support: [null, 67.7] } }));
  // Verify mount() cleans up every registered listener if initialization throws mid-way
  const failDoc = makeDocument(read('index.html'));
  failDoc.doc.constructor.prototype.removeEventListener = function (type, fn) {
    if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter(f => f !== fn);
  };
  const failFrames = [];
  Object.assign(globalThis, {
    document: failDoc.doc, window: failDoc.win, getComputedStyle: () => ({ minWidth: '0px' }),
    requestAnimationFrame: fn => failFrames.push(fn), cancelAnimationFrame: () => failFrames.splice(0)
  });
  const broken = { ...data, meta: { ...data.meta, support: [null, 67.7] } };
  assert.throws(() => mount(broken));
  assert.equal((failDoc.doc.getElementById('exportDataBtn').listeners.click || []).length, 0);
  assert.equal((failDoc.doc.getElementById('ranking').listeners.click || []).length, 0);
  assert.equal((failDoc.doc.getElementById('comboA').listeners.keydown || []).length, 0);
  assert.equal((failDoc.doc.getElementById('comboB').listeners.keydown || []).length, 0);
  // Cold-start mobile viewport check without resize (layout preserved while loading)
  const cold = makeDocument(read('index.html'));
  cold.doc.documentElement.clientWidth = 360;
  cold.doc.getElementById('scatter').parentElement.clientWidth = 307;
  cold.doc.getElementById('curve').parentElement.clientWidth = 307;
  const coldFrames = [];
  Object.assign(globalThis, {
    document: cold.doc, window: cold.win, getComputedStyle: () => ({ minWidth: '0px' }),
    requestAnimationFrame: fn => coldFrames.push(fn)
  });
  let coldBooted = false;
  mount(data, { onFirstRender: () => { coldBooted = true; } });
  coldFrames.splice(0).forEach(fn => fn());
  assert.equal(coldBooted, true);
  assert.equal(Number(cold.doc.getElementById('scatter').attrs.width), 307);
  assert.ok(cold.doc.getElementById('scatter').querySelector('.dot-hit'));
  noBadNumbers();
  for (const k of ['document', 'window', 'requestAnimationFrame', 'getComputedStyle']) delete globalThis[k];
  console.log('  PASS UI  页面事件、聚合重绘、切船、输入、切服、图表、提示框与缺档状态（内存 DOM）');
}

function verifyPreview(d) {
  assert.equal(d.meta.schema, 'v1-preview');
  const summary = {};
  for (const [name, region] of Object.entries(d.regions)) {
    let exact = 0, uncertain = 0;
    assert.ok(region.classes && !('players' in region));
    const c = d.meta.coverage[name];
    assert.equal(c.parsed_games, null);
    for (const s of [...Object.values(region.ships), ...Object.values(region.classes)]) {
      assert.deepEqual(s.g, s.f7.g);
      assert.equal(s.f7.low, null);
      assert.equal(s.f7.mid, null);
      assert.equal(s.f7.high === null, s.g[2] < d.meta.thresholds.metricMin);
      if (s.centroids) assert.equal(s.centroids.tilted, null);
      for (const j of indices) {
        const [lo, hi] = s.win_bounds[j], n = s.g[j];
        assert.ok(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && 0 <= lo && lo <= hi && hi <= n);
        assert.equal(s.w[j], lo === hi ? lo : null);
        if (n) for (const bound of [lo, hi]) {
          assert.ok(Math.abs(100 * bound / n - s.legacy_rates[j]) <= .005 + 1e-10);
        }
      }
    }
    for (const s of Object.values(region.ships)) {
      if (s.w.includes(null)) uncertain++;
      else exact++;
    }
    assert.equal(c.resolved_ships, exact);
    assert.equal(c.valid_ships, exact + uncertain);
    assert.equal(c.rank_eligible, Object.values(region.ships).filter(row => Math.min(...row.g) >= 500).length);
    summary[name] = `${exact}/${exact + uncertain}`;
  }
  assert.equal(initialState(d).centroidMode, 'eu12');
  console.log('  预览核对  唯一确定的三档胜场船数', summary);
}

const nodeOnly = process.argv.includes('--node-only');
if (!nodeOnly) {
  const fixture = buildFixture();
  console.log('A · 内存构建契约及 v2 全功能测试（合成数据）');
  verifyBundle(fixture);
  verifyMath(fixture);
  verifyUI(fixture);
} else {
  console.log('A · 已跳过 Python 合成构建验收（--node-only 模式）');
}
if (local.meta.preview) {
  console.log('B · 当前 data.js 兼容性验证（旧包预览，未作原始数据验收）');
  verifyPreview(local);
  verifyMath(local);
  verifyUI(local);
  console.warn('未完成真实构建验收：缺原始 P×A、部分整数胜场和低中组指标。');
  if (!process.argv.includes('--allow-preview')) process.exitCode = 2;
} else {
  console.log('B · 当前 data.js 生产数据验收');
  verifyBundle(local);
  verifyMath(local);
  verifyUI(local);
  console.log(nodeOnly ? 'PASS · 纯 Node 生产数据与 UI 回归全部通过。' : 'PASS · v2 构建与十项核心回归、页面事件回归全部通过。');
}
