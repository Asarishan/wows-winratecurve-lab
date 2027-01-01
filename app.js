/* WoWS curve lab v2. The model below is also used by verify_v2.mjs in Node. */
(() => {
  'use strict';

  const sum = values => values.reduce((s, n) => s + n, 0);
  const mean = values => sum(values) / values.length;
  const groups = [0, 1, 2];
  const fields = ['low', 'mid', 'high'];
  const keyOf = m => `${m.tier}_${m.cls}`;
  const available = fit => Boolean(fit && fit.effectiveMode !== 'unavailable');
  const finite = Number.isFinite;
  const near = (a, b) => Math.abs(a - b) < 1e-10;

  // All rates here and in the data bundle use percentage points, except win counts.
  function fitLine(xs, rates) {
    const x0 = mean(xs), y0 = mean(rates);
    const variance = sum(xs.map(x => (x - x0) ** 2));
    if (!(variance > 0) || !rates.every(finite)) throw new RangeError('无效的三档回归数据');
    const beta = sum(xs.map((x, i) => (x - x0) * (rates[i] - y0))) / variance;
    return { alpha: y0 - 50 - beta * (x0 - 50), beta };
  }

  function interpolate(xs, ys, w) {
    if (!finite(w) || w < xs[0] || w > xs[xs.length - 1]) throw new RangeError('W 超出模型支持范围');
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= w) lo = mid;
      else hi = mid;
    }
    return ys[lo] + (ys[hi] - ys[lo]) * ((w - xs[lo]) / (xs[hi] - xs[lo]));
  }

  // Clip in data coordinates. Only a genuine change of sign needs division.
  function strengthDelta(point, origin, W) {
    return (point.x - origin.x) + (W - 50) * (point.y - origin.y);
  }

  function clipStrength(rect, origin, W) {
    const { xMin, xMax, yMin, yMax } = rect;
    const corners = [{ x: xMin, y: yMin }, { x: xMax, y: yMin },
      { x: xMax, y: yMax }, { x: xMin, y: yMax }];
    const polygon = [], line = [];
    for (let i = 0; i < corners.length; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      const da = strengthDelta(a, origin, W), db = strengthDelta(b, origin, W);
      if (da >= 0) polygon.push(a);
      if (da === 0) line.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = da / (da - db);
        // On horizontal edges the normal form also gives x directly. This
        // keeps the two vertical-line endpoints bit-identical at W = 50.
        const x = a.y === b.y ? origin.x - (W - 50) * (a.y - origin.y) : a.x;
        const p = { x, y: a.y + t * (b.y - a.y) };
        polygon.push(p);
        line.push(p);
      }
    }
    return { polygon, line };
  }

  // Segment roots are exact for a piecewise linear model. Merge adjacent flat
  // intervals and avoid double-counting a node shared by two segments.
  function solveSegments(xs, ys, target, lowSlope) {
    if (!finite(target) || xs.length < 2 || xs.length !== ys.length || !ys.every(finite)) {
      throw new RangeError('逆算输入无效');
    }
    const hits = [];
    // Only absorb errors at machine precision, not small physical slopes.
    const tol = Number.EPSILON * 16 * Math.max(1, Math.abs(target), ...ys.map(Math.abs));
    const diff = ys.map(y => Math.abs(y - target) <= tol ? 0 : y - target);
    function add(lo, hi, slope, i) {
      const last = hits[hits.length - 1];
      if (last && lo === last.hi) {
        last.hi = hi;
        last.slope = Math.min(last.slope, Math.abs(slope));
        last.right = i + 1;
      } else {
        hits.push({ lo, hi, slope: Math.abs(slope), left: i, right: i + 1 });
      }
    }
    for (let i = 0; i < xs.length - 1; i++) {
      const x = xs[i], y = xs[i + 1], a = diff[i], b = diff[i + 1];
      if (!(x < y)) throw new RangeError('节点须严格递增');
      const slope = (ys[i + 1] - ys[i]) / (y - x);
      if (a === 0 && b === 0) add(x, y, 0, i);
      else if (a === 0) add(x, x, slope, i);
      else if (b === 0) add(y, y, slope, i);
      else if (Math.sign(a) !== Math.sign(b)) {
        const root = x + (y - x) * (a / (a - b));
        add(root, root, slope, i);
      }
    }
    const solutions = hits.map(({ lo, hi, slope, left, right }) => {
      const before = Math.sign(diff[left]), after = Math.sign(diff[right]);
      return { lo, hi, interval: hi > lo, unstable: slope < lowSlope, slope,
        reversal: before * after < 0, before, after };
    });
    const range = [Math.min(...ys), Math.max(...ys)];
    return { solutions, range, unstable: solutions.some(s => s.unstable),
      kind: !solutions.length ? 'none' : solutions.length > 1 ? 'multiple'
        : solutions[0].interval ? 'interval' : 'unique' };
  }

  function wilson(rate, n) {
    if (!finite(rate) || rate < 0 || rate > 100 || !Number.isSafeInteger(n) || n <= 0) {
      throw new RangeError('Wilson 区间需要有效胜率与正整数场次');
    }
    const p = rate / 100, z = 1.959963984540054;
    const d = 1 + z * z / n, center = (p + z * z / (2 * n)) / d;
    const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / d;
    return [p === 0 ? 0 : (center - half) * 100, p === 1 ? 100 : (center + half) * 100];
  }

  function parsePercent(input) {
    const s = String(input).normalize('NFKC').trim().replace(/%$/, '').trim();
    return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s) && finite(Number(s)) ? Number(s) : null;
  }

  const freshRecord = () => ({ mode: 'rate', games: '', rate: '', wins: '' });
  const recordFor = (records, id) => records[id] || freshRecord();
  function changeRecord(records, id, patch) {
    const next = { ...records };
    if (patch === null) delete next[id];
    else next[id] = { ...recordFor(records, id), ...patch };
    return next;
  }

  function validateRecord(record) {
    const { mode, games, rate, wins } = record;
    const int = v => /^\d+$/.test(String(v).trim()) && Number.isSafeInteger(Number(v)) ? Number(v) : null;
    const n = int(games), v = mode === 'wins' ? int(wins) : parsePercent(rate);
    const errors = {};
    if (!String(games).trim() && !String(record[mode]).trim()) return { empty: true, errors, value: null };
    if (n === null || n <= 0) errors.games = '场次须为正整数';
    if (mode === 'wins') {
      if (v === null || (n > 0 && v > n)) errors.result = '胜场须为 0 至总场次的整数';
    } else if (v === null || v < 0 || v > 100) errors.result = '请输入 0–100% 的胜率';
    if (errors.games || errors.result) return { errors, value: null };
    const wr = mode === 'wins' ? 100 * (v / n) : v;
    return { errors, value: { wr, games: n, interval: wilson(wr, n) } };
  }

  const NGA10K_CENTROIDS = [45.008, 51.699, 59.638];

  // --- Pure-JS Data Import, ShipTool Parser & Exponential-Tilting Calibration ---
  function parseNumLiteral(s) {
    const t = String(s).trim();
    if (/^[-+]?0[xX][0-9a-fA-F]+$/.test(t)) return Number.parseInt(t, 16);
    const v = Number(t);
    if (!Number.isFinite(v)) throw new Error('无法解析数值：' + s);
    return v;
  }

  function validateBundle(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('数据包不是有效对象');
    const m = obj.meta;
    if (!m || (m.schema !== 2 && !m.preview)) throw new Error('仅支持 schema = 2 的 v2 数据包');
    if (!Array.isArray(m.W25) || m.W25.length !== 25) throw new Error('缺少 25 档胜率坐标 W25');
    if (!Array.isArray(m.tiers) || !m.tiers.length) throw new Error('缺少有效等级列表 meta.tiers');
    if (!Array.isArray(m.observed) || !m.observed.length) throw new Error('缺少观测等级列表 meta.observed');
    if (!Array.isArray(m.support) || m.support.length !== 2 || !m.support.every(finite) || !(m.support[0] < m.support[1])) {
      throw new Error('缺少有效支持区间 meta.support');
    }
    if (!m.thresholds || !m.region_labels || !m.class_labels || !m.brackets || !m.factor_r || !m.coverage) {
      throw new Error('缺少必要元数据字段（thresholds / labels / brackets / factor_r / coverage）');
    }
    if (!obj.catalog || !Object.keys(obj.catalog).length) throw new Error('舰船目录 catalog 为空');
    if (!obj.bd || !obj.regions || !obj.regions.all) throw new Error('缺少曲线或三服合并数据 regions.all');
    for (const t of m.tiers) {
      if (!obj.bd[t]?.classes) throw new Error(`缺少等级 ${t} 的历史曲率底表`);
    }
    for (const r of ['all', 'asia', 'eu', 'com']) {
      if (!obj.regions[r]?.ships || !obj.regions[r]?.classes) throw new Error(`缺少区服 ${r} 数据`);
      if (!m.coverage[r]) throw new Error(`缺少区服 ${r} 的样本对账信息`);
    }
    return obj;
  }

  function parseBundleText(text) {
    let raw = String(text || '').trim();
    if (!raw) throw new Error('文件内容为空');
    raw = raw.replace(/^\uFEFF/, '');
    const prefix = raw.match(/^(?:window\.WOWS_DATA|const\s+WOWS_DATA|var\s+WOWS_DATA)\s*=\s*/);
    if (prefix) raw = raw.slice(prefix[0].length).replace(/;\s*$/, '');
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw new Error('JSON 解析失败：' + e.message); }
    return validateBundle(parsed);
  }

  function serializeDataJs(bundle) {
    return 'window.WOWS_DATA = ' + JSON.stringify(bundle) + ';\n';
  }

  const ST_NUM = '[-+]?(?:0[xX][a-fA-F0-9]+|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)';
  const ST_SHIP = new RegExp(`\\{\\s*name:\\s*\`((?:\\\\.|[^\`\\\\])*)\`,\\s*id:\\s*(${ST_NUM}),\\s*index:\\s*\`([^\`]*)\`,\\s*tier:\\s*(${ST_NUM}),\\s*brackets:\\s*\\[([^\\]]*)\\]\\s*\\}`, 'g');
  const ST_BRACKET = /\{([^{}]*)\}/g;
  const ST_PAIR = new RegExp(`(\\w+)\\s*:\\s*(${ST_NUM})`, 'g');
  const ST_FIELDS = ['players', 'games', 'xp', 'damage', 'frags', 'wins', 'cap', 'def', 'surv', 'spot', 'pot'];
  const ST_SERVERS = ['asia', 'eu', 'com'];

  function parseShipToolText(text) {
    const src = String(text || '');
    const cut = src.indexOf('[');
    if (cut < 0) throw new Error('不是标准的 ShipTool 公开数据包（未找到舰船数组）');
    const header = src.slice(0, cut);
    const readHeader = (name, quoted) => {
      const re = new RegExp(`(?:\\bvar\\s+|,\\s*)${name}\\s*=\\s*` + (quoted ? '`([^`]+)`' : `(${ST_NUM})(?=\\s*,)`));
      const hit = header.match(re);
      if (!hit) throw new Error(`不是标准的 ShipTool 公开数据包（缺少头部字段 ${name}）`);
      return hit[1];
    };
    const version = readHeader('e', true);
    const region = readHeader('t', true).toLowerCase();
    const span = readHeader('n', true);
    const playersRaw = readHeader('r', false);
    const gamesRaw = readHeader('i', false);
    if (!ST_SERVERS.includes(region)) throw new Error(`不支持的区服标识：${region}`);
    const playerRecords = Math.round(parseNumLiteral(playersRaw));
    const headerGames = Math.round(parseNumLiteral(gamesRaw));
    const ships = {};
    ST_SHIP.lastIndex = 0;
    let m;
    while ((m = ST_SHIP.exec(src)) !== null) {
      const sid = String(Math.round(parseNumLiteral(m[2])));
      if (ships[sid]) throw new Error(`区服 ${region} 存在重复船只 ID：${sid}`);
      const tier = Math.round(parseNumLiteral(m[4]));
      const brBody = m[5];
      const brs = [];
      ST_BRACKET.lastIndex = 0;
      let bm;
      while ((bm = ST_BRACKET.exec(brBody)) !== null) {
        const d = {};
        ST_PAIR.lastIndex = 0;
        let pm;
        while ((pm = ST_PAIR.exec(bm[1])) !== null) d[pm[1]] = parseNumLiteral(pm[2]);
        brs.push(d);
      }
      if (brs.length !== 9) throw new Error(`${region} 船只 ${sid} 分档数异常（${brs.length} ≠ 9）`);
      const agg = [0, 1, 2].map(g => {
        const row = {};
        for (const f of ST_FIELDS) {
          let acc = 0;
          for (let k = 0; k < 3; k++) acc += brs[g * 3 + k][f] || 0;
          if (!Number.isFinite(acc) || acc < 0) throw new Error(`${region} ${sid} 字段 ${f} 非法`);
          row[f] = ['games', 'wins', 'surv', 'players'].includes(f) ? Math.round(acc) : acc;
        }
        if (row.wins > row.games || row.surv > row.games) {
          throw new Error(`${region} ${sid} 存在胜场/存活大于场次的异常记录`);
        }
        return row;
      });
      ships[sid] = { id: sid, name_en: m[1], tier, brackets: agg };
    }
    if (!Object.keys(ships).length) throw new Error(`区服 ${region} 未解析到任何舰船记录`);
    return { version, region, span, games: headerGames, player_records: playerRecords, ships };
  }

  function tiltCentroids(xs, curve, games, lowCut = 47.5, highCut = 55) {
    const pa = curve?.weights;
    const original = curve.centroids.slice();
    const totalG = sum(games);
    const target = totalG ? games.map(g => g / totalG) : [0, 0, 0];
    const groupIdx = xs.map(x => x < lowCut ? 0 : x < highCut ? 1 : 2);
    const fallback = reason => ({
      centroids: { eu12: original.slice(), tilted: original.slice() },
      calibration: { mode: 'eu12', reason, target, achieved: null, coefficients: null, max_error: null }
    });
    if (!Array.isArray(pa) || pa.length !== xs.length) return fallback('缺少 25 档先验权重');
    const paSum = sum(pa);
    if (!paSum || target.some(v => v <= 0)) return fallback('分服场次存在空档');
    const prior = pa.map(v => v / paSum);
    const priorMass = [0, 0, 0];
    for (let i = 0; i < xs.length; i++) priorMass[groupIdx[i]] += prior[i];
    if (priorMass.some(v => v <= 0)) return fallback('经验先验存在空档');

    const u = xs.map(x => (x - 50) / 10);
    const u2 = u.map(v => v * v);
    const logw = prior.map(p => p > 0 ? Math.log(p) : -Infinity);
    const logTarget = [Math.log(target[0]) - Math.log(target[1]), Math.log(target[2]) - Math.log(target[1])];

    function evalTheta(a, b) {
      const scales = [-Infinity, -Infinity, -Infinity];
      const logs = xs.map((_, i) => {
        const v = logw[i] + a * u[i] + b * u2[i];
        const g = groupIdx[i];
        if (v > scales[g]) scales[g] = v;
        return v;
      });
      const sums = [0, 0, 0], m1 = [0, 0, 0], m2 = [0, 0, 0], cx = [0, 0, 0];
      for (let i = 0; i < xs.length; i++) {
        const g = groupIdx[i];
        const w = logs[i] === -Infinity ? 0 : Math.exp(logs[i] - scales[g]);
        sums[g] += w;
        m1[g] += w * u[i];
        m2[g] += w * u2[i];
        cx[g] += w * xs[i];
      }
      const logMass = [0, 1, 2].map(g => scales[g] + Math.log(sums[g]));
      const coords = [0, 1, 2].map(g => cx[g] / sums[g]);
      const mom = [0, 1, 2].map(g => [m1[g] / sums[g], m2[g] / sums[g]]);
      const f0 = logMass[0] - logMass[1] - logTarget[0];
      const f1 = logMass[2] - logMass[1] - logTarget[1];
      const j00 = mom[0][0] - mom[1][0], j01 = mom[0][1] - mom[1][1];
      const j10 = mom[2][0] - mom[1][0], j11 = mom[2][1] - mom[1][1];
      const maxLm = Math.max(...logMass);
      const rawM = logMass.map(v => Math.exp(v - maxLm));
      const ms = sum(rawM);
      const achieved = rawM.map(v => v / ms);
      return { f: [f0, f1], jac: [j00, j01, j10, j11], achieved, coords };
    }

    let a = 0, b = 0;
    for (let iter = 0; iter < 80; iter++) {
      const st = evalTheta(a, b);
      const err = Math.max(...st.achieved.map((v, i) => Math.abs(v - target[i])));
      if (err < 1e-12) break;
      const [j00, j01, j10, j11] = st.jac;
      const det = j00 * j11 - j01 * j10;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return fallback('倾斜矩退化');
      const da = (j11 * st.f[0] - j01 * st.f[1]) / det;
      const db = (-j10 * st.f[0] + j00 * st.f[1]) / det;
      const norm0 = Math.hypot(st.f[0], st.f[1]);
      let moved = false;
      for (let bt = 0; bt < 40; bt++) {
        const s = 0.5 ** bt;
        const tr = evalTheta(a - da * s, b - db * s);
        if (Math.hypot(tr.f[0], tr.f[1]) < norm0) { a -= da * s; b -= db * s; moved = true; break; }
      }
      if (!moved) break;
    }
    const fin = evalTheta(a, b);
    const maxErr = Math.max(...fin.achieved.map((v, i) => Math.abs(v - target[i])));
    if (maxErr >= 1e-7 || !(fin.coords[0] < fin.coords[1] && fin.coords[1] < fin.coords[2])) {
      return fallback('倾斜校准未收敛');
    }
    return {
      centroids: { eu12: original, tilted: fin.coords },
      calibration: { mode: 'tilted', reason: null, target, achieved: fin.achieved, coefficients: [a, b], max_error: maxErr }
    };
  }

  const F7_DECIMALS = { frags: 4, def: 3, dmg: 1, pot: 1, surv: 3, spot: 1, cap: 3 };
  const roundTo = (v, d) => {
    const p = 10 ** d;
    return Math.floor(v * p + 0.5 + 1e-12) / p;
  };
  function roundRatioHalfUp(num, den, d, scale = 1) {
    if (typeof BigInt === 'function' && Number.isSafeInteger(num) && Number.isSafeInteger(den) && den > 0) {
      const m = BigInt(scale) * (10n ** BigInt(d));
      const n = BigInt(num) * m;
      const b = BigInt(den);
      const q = n / b, r = n % b;
      return Number(r * 2n >= b ? q + 1n : q) / (10 ** d);
    }
    return roundTo(num * scale / den, d);
  }

  function compactF7(br, metricMin) {
    const out = {};
    fields.forEach((key, j) => {
      const b = br[j], g = b.games;
      out[key] = g < metricMin ? null : {
        dmg: roundRatioHalfUp(b.damage, g, F7_DECIMALS.dmg),
        frags: roundRatioHalfUp(b.frags, g, F7_DECIMALS.frags),
        def: roundRatioHalfUp(b.def, g, F7_DECIMALS.def),
        pot: roundRatioHalfUp(b.pot, g, F7_DECIMALS.pot),
        surv: roundRatioHalfUp(b.surv, g, F7_DECIMALS.surv, 100),
        spot: roundRatioHalfUp(b.spot, g, F7_DECIMALS.spot),
        cap: roundRatioHalfUp(b.cap, g, F7_DECIMALS.cap)
      };
    });
    return out;
  }

  function applyShipToolUpdate(baseData, parsedList) {
    if (!parsedList.length) throw new Error('未选择任何 ShipTool 文件');
    const byRegion = {};
    for (const p of parsedList) {
      if (byRegion[p.region]) throw new Error(`重复选择了区服 ${p.region} 的文件`);
      byRegion[p.region] = p;
    }
    const versions = new Set(parsedList.map(p => p.version));
    if (versions.size > 1) throw new Error(`所选文件版本号不一致：${[...versions].join(' / ')}`);

    const next = JSON.parse(JSON.stringify(baseData));
    const { meta, bd, catalog } = next;
    const xs = meta.W25, limits = meta.thresholds;
    const unknownIds = new Set();

    function buildRegionFromRaw(name, raw) {
      const ships = {}, buckets = {};
      let parsedGames = 0, validGames = 0, excludedGames = 0, parsedWins = 0, parsedSurv = 0;
      const excludedBy = {};
      for (const [sid, ship] of Object.entries(raw.ships)) {
        const br = ship.brackets;
        const gTot = br.reduce((a, b) => a + b.games, 0);
        parsedGames += gTot;
        parsedWins += br.reduce((a, b) => a + b.wins, 0);
        parsedSurv += br.reduce((a, b) => a + b.surv, 0);
        const m = catalog[sid];
        if (!m) {
          unknownIds.add(sid);
          excludedGames += gTot;
          excludedBy.unknown_catalog = (excludedBy.unknown_catalog || 0) + gTot;
          continue;
        }
        const g = br.map(b => b.games), w = br.map(b => b.wins);
        ships[sid] = { g, w, f7: { g, ...compactF7(br, limits.metricMin) } };
        validGames += gTot;
        const cKey = `${m.tier}_${m.cls}`;
        if (!buckets[cKey]) {
          buckets[cKey] = [0, 1, 2].map(() => Object.fromEntries(ST_FIELDS.map(f => [f, 0])));
        }
        for (let j = 0; j < 3; j++) {
          for (const f of ST_FIELDS) buckets[cKey][j][f] += br[j][f];
        }
      }
      const classes = {};
      for (const [cKey, br] of Object.entries(buckets)) {
        const [tier, cls] = cKey.split('_');
        const g = br.map(b => b.games), w = br.map(b => b.wins);
        const cal = tiltCentroids(xs, bd[tier].classes[cls], g, limits.low, limits.high);
        classes[cKey] = { g, w, f7: { g, ...compactF7(br, limits.metricMin) }, ...cal };
      }
      const eligible = Object.values(ships).filter(v => Math.min(...v.g) >= limits.rankMin).length;
      if (parsedGames !== raw.games) {
        throw new Error(`区服 ${name} 解析场次（${parsedGames}）与文件头场次（${raw.games}）不一致`);
      }
      return {
        region: { version: raw.version, span: raw.span, games: raw.games, player_records: raw.player_records, ships, classes },
        coverage: {
          header_games: raw.games, parsed_games: parsedGames, parsed_wins: parsedWins, parsed_surv: parsedSurv,
          valid_games: validGames, excluded_games: excludedGames, excluded_by_reason: excludedBy,
          parsed_ships: Object.keys(raw.ships).length, valid_ships: Object.keys(ships).length,
          excluded_ships: Object.keys(raw.ships).length - Object.keys(ships).length,
          rank_eligible: eligible, player_records: raw.player_records
        }
      };
    }

    for (const [reg, raw] of Object.entries(byRegion)) {
      const built = buildRegionFromRaw(reg, raw);
      next.regions[reg] = built.region;
      meta.coverage[reg] = built.coverage;
    }

    // Re-merge pooled 'all' region cleanly from asia + eu + com.
    // When all 3 raw ShipTool files are supplied together, sum exact raw totals before ratio/rounding
    // so the browser importer matches build_dataset.py with zero double-rounding or low-sample loss.
    const metricKeys = ['dmg', 'frags', 'def', 'pot', 'surv', 'spot', 'cap'];
    const allRawReady = ST_SERVERS.every(r => Boolean(byRegion[r]));
    let mergedShips, mergedClasses;
    if (allRawReady) {
      const rawShips = {}, rawClasses = {};
      const emptyBrs = () => [0, 1, 2].map(() => Object.fromEntries(ST_FIELDS.map(f => [f, 0])));
      for (const r of ST_SERVERS) {
        for (const [sid, ship] of Object.entries(byRegion[r].ships)) {
          const m = catalog[sid];
          if (!m) continue;
          const cKey = `${m.tier}_${m.cls}`;
          if (!rawShips[sid]) rawShips[sid] = emptyBrs();
          if (!rawClasses[cKey]) rawClasses[cKey] = emptyBrs();
          for (let j = 0; j < 3; j++) {
            for (const f of ST_FIELDS) {
              rawShips[sid][j][f] += ship.brackets[j][f];
              rawClasses[cKey][j][f] += ship.brackets[j][f];
            }
          }
        }
      }
      const packRaw = map => Object.fromEntries(Object.entries(map).map(([k, br]) => {
        const g = br.map(b => b.games), w = br.map(b => b.wins);
        return [k, { g, w, f7: { g, ...compactF7(br, limits.metricMin) } }];
      }));
      mergedShips = packRaw(rawShips);
      mergedClasses = packRaw(rawClasses);
    } else {
      const allShips = {}, allClasses = {};
      const mergeEntries = (store, target) => {
        for (const r of ST_SERVERS) {
          for (const [k, row] of Object.entries(next.regions[r][store])) {
            if (!target[k]) {
              target[k] = {
                g: [0, 0, 0], w: [0, 0, 0],
                acc: [0, 1, 2].map(() => Object.fromEntries(metricKeys.map(mk => [mk, 0]))),
                accG: [0, 0, 0]
              };
            }
            for (let j = 0; j < 3; j++) {
              const gj = row.g[j] || 0;
              target[k].g[j] += gj;
              target[k].w[j] += row.w[j] || 0;
              const fj = row.f7?.[fields[j]];
              if (fj && gj > 0) {
                target[k].accG[j] += gj;
                for (const mk of metricKeys) target[k].acc[j][mk] += fj[mk] * gj;
              }
            }
          }
        }
        const out = {};
        for (const [k, v] of Object.entries(target)) {
          const f7 = { g: v.g };
          fields.forEach((fk, j) => {
            f7[fk] = v.accG[j] < limits.metricMin ? null
              : Object.fromEntries(metricKeys.map(mk => [mk, roundTo(v.acc[j][mk] / v.accG[j], F7_DECIMALS[mk])]));
          });
          out[k] = { g: v.g, w: v.w, f7 };
        }
        return out;
      };
      mergedShips = mergeEntries('ships', allShips);
      mergedClasses = mergeEntries('classes', allClasses);
    }
    for (const [cKey, row] of Object.entries(mergedClasses)) {
      const [tier, cls] = cKey.split('_');
      Object.assign(row, tiltCentroids(xs, bd[tier].classes[cls], row.g, limits.low, limits.high));
    }
    const sumCov = k => ST_SERVERS.reduce((a, r) => a + (meta.coverage[r][k] || 0), 0);
    const allHeader = sumCov('header_games'), allPlayers = sumCov('player_records');
    const latest = parsedList[0];
    const regionVersions = ST_SERVERS.map(r => next.regions[r].version);
    const regionSpans = ST_SERVERS.map(r => next.regions[r].span);
    const mixedVersions = new Set(regionVersions).size > 1 || new Set(regionSpans).size > 1;
    const regNames = { asia: '亚服', eu: '欧服', com: '美服' };
    next.regions.all = {
      version: mixedVersions ? 'mixed' : latest.version, span: mixedVersions ? 'mixed' : latest.span,
      games: allHeader, player_records: allPlayers, ships: mergedShips, classes: mergedClasses
    };
    const allExcludedBy = {};
    for (const r of ST_SERVERS) {
      for (const [reason, n] of Object.entries(meta.coverage[r].excluded_by_reason || {})) {
        allExcludedBy[reason] = (allExcludedBy[reason] || 0) + n;
      }
    }
    const allExcludedShips = Object.keys(byRegion).length === ST_SERVERS.length
      ? unknownIds.size
      : Math.max(unknownIds.size, ...ST_SERVERS.map(r => meta.coverage[r].excluded_ships || 0));
    meta.coverage.all = {
      header_games: allHeader, parsed_games: sumCov('parsed_games'), parsed_wins: sumCov('parsed_wins'),
      parsed_surv: sumCov('parsed_surv'), valid_games: sumCov('valid_games'), excluded_games: sumCov('excluded_games'),
      excluded_by_reason: allExcludedBy, parsed_ships: Object.keys(mergedShips).length + allExcludedShips,
      valid_ships: Object.keys(mergedShips).length, excluded_ships: allExcludedShips,
      rank_eligible: Object.values(mergedShips).filter(v => Math.min(...v.g) >= limits.rankMin).length,
      player_records: allPlayers
    };

    const [prefix, patch] = latest.version.split(/\.(?=[^.]+$)/);
    const first = Number(patch) - Number(latest.span) + 1;
    meta.version = mixedVersions ? 'mixed' : latest.version;
    meta.span = mixedVersions ? 'mixed' : latest.span;
    meta.st_window = mixedVersions
      ? `混合版本（${ST_SERVERS.map((r, i) => `${regNames[r]} ${regionVersions[i]}`).join(' / ')}）`
      : Number.isInteger(first) && first >= 0 ? `${prefix}.${first}–${latest.version}` : `截至 ${latest.version} 的 ${latest.span} 个版本`;
    meta.partial_f7_approx = !allRawReady;
    delete meta.preview;

    const cals = Object.values(next.regions).flatMap(r => Object.values(r.classes).map(c => c.calibration));
    const errs = cals.filter(c => c.mode === 'tilted').map(c => c.max_error);
    meta.diagnostics = {
      ...meta.diagnostics,
      tilted_count: errs.length,
      fallback_count: cals.length - errs.length,
      max_mass_error: errs.length ? Math.max(...errs) : null
    };
    return {
      bundle: next,
      summary: {
        updatedRegions: Object.keys(byRegion),
        version: latest.version,
        window: meta.st_window,
        mixedVersions,
        partialApprox: !allRawReady,
        totalGames: allHeader,
        validShips: Object.keys(mergedShips).length,
        unknownShips: unknownIds.size,
        tiltedCount: errs.length,
        fallbackCount: cals.length - errs.length,
        maxMassError: meta.diagnostics.max_mass_error
      }
    };
  }

  function createEngine(data) {
    const { regions, catalog, bd, meta } = data;
    const { W25, thresholds: limits } = meta;
    const unavailable = { effectiveMode: 'unavailable', rankEligible: false, alpha: null, beta: null };
    // Only explicitly marked pre-v2 previews can contain a range. The midpoint
    // is an estimate, never stored as an observed numerator or accepted by v2.
    const winMass = (row, j) => {
      if (Number.isSafeInteger(row.w[j])) return row.w[j];
      if (meta.preview && row.win_bounds) return mean(row.win_bounds[j]);
      throw new Error('数据契约错误，原始胜场应为整数');
    };
    const rawRates = row => row.g.map((g, j) => g ? 100 * winMass(row, j) / g : null);

    function fitClass(region, centroidMode, tier, cls, customCentroids) {
      const summary = regions[region].classes[`${tier}_${cls}`];
      if (!summary) return null;
      const curve = bd[tier].classes[cls];
      const useCustom = centroidMode === 'custom' && Array.isArray(customCentroids) &&
        customCentroids.length === 3 && customCentroids.every(finite) &&
        customCentroids[0] < customCentroids[1] && customCentroids[1] < customCentroids[2];
      const useNga = !useCustom && centroidMode === 'nga10k';
      const tilted = !useCustom && !useNga && centroidMode === 'tilted' && summary.calibration.mode === 'tilted';
      const xs = useCustom ? customCentroids : useNga ? NGA10K_CENTROIDS : (tilted ? summary.centroids.tilted : summary.centroids.eu12);
      const rates = rawRates(summary);
      const base = { tier, cls, xs, rates, summary, resid: curve.resid,
        centroidMode: useCustom ? 'custom' : useNga ? 'nga10k' : (tilted ? 'tilted' : 'eu12'),
        fallback: centroidMode === 'tilted' && !tilted ? summary.calibration.reason : null };
      return rates.includes(null) ? { ...base, ...unavailable }
        : { ...base, ...fitLine(xs, rates), effectiveMode: 'class' };
    }

    function piecewiseSlope(fit) {
      if (!fit || !fit.raw || fit.raw.includes(null) || !fit.xs) return null;
      const [x0, x1, x2] = fit.xs, [y0, y1, y2] = fit.raw;
      const lowMid = (y1 - y0) / (x1 - x0);
      const midHigh = (y2 - y1) / (x2 - x1);
      return { lowMid, midHigh, bend: midHigh - lowMid };
    }

    function fitShip(region, centroidMode, useEB, ship, classModel) {
      const m = typeof ship === 'object' ? ship : catalog[ship];
      const stats = regions[region].ships[m.id];
      const c = classModel || fitClass(region, centroidMode, m.tier, m.cls);
      const base = { ...unavailable, id: m.id, meta: m, stats, group: c, minGames: 0,
        priorShare: [0, 0, 0], raw: [null, null, null], priorFallback: [] };
      if (!stats || !c || !sum(stats.g)) return { ...base, reason: '该服无本船有效场次' };
      const raw = rawRates(stats), minGames = Math.min(...stats.g);
      Object.assign(base, { raw, minGames, resid: c.resid, xs: c.xs, centroidMode: c.centroidMode });
      if (!useEB && minGames === 0) {
        return { ...base, reason: '原始三档不可用，有档位为 0 场。可开启小样本平滑。' };
      }
      const prior = groups.map(j => {
        const denominator = c.summary.g[j] - stats.g[j];
        if (denominator > 0) return (winMass(c.summary, j) - winMass(stats, j)) / denominator;
        // A single ship may exhaust the class. Never use it as its own prior.
        if (useEB) base.priorFallback.push(j);
        return c.xs[j] / 100;
      });
      const priorShare = stats.g.map(g => useEB ? limits.priorN / (g + limits.priorN) : 0);
      const rates = useEB ? groups.map(j =>
        100 * (winMass(stats, j) + limits.priorN * prior[j]) / (stats.g[j] + limits.priorN)) : raw;
      return { ...base, ...fitLine(c.xs, rates), rates, priorShare,
        effectiveMode: useEB ? 'eb' : 'raw', rankEligible: minGames >= limits.rankMin };
    }

    // Averaging components makes H the exact equal-weight composite at every W.
    function fitEnvironment(classes, tier) {
      const members = meta.surface.map(k => classes[`${tier}_${k}`]).filter(available);
      if (!members.length) return null;
      return { tier, effectiveMode: 'environment', members: members.map(c => c.cls),
        alpha: mean(members.map(c => c.alpha)), beta: mean(members.map(c => c.beta)),
        resid: W25.map((_, i) => mean(members.map(c => c.resid[i]))) };
    }

    function evaluate(fit, W, lambda) {
      if (!available(fit)) return null;
      const linear50 = 50 + fit.alpha;
      const linear = linear50 + fit.beta * (W - 50);
      const resid = interpolate(W25, fit.resid, W);
      const correction = lambda * resid;
      return { linear50, linear, resid, correction, composite: linear + correction };
    }

    function breakdown(fit, env, W, lambda) {
      if (!available(fit) || !available(env) || !available(fit.group)) return null;
      const c = fit.group;
      const hW = evaluate(env, W, lambda), h50 = evaluate(env, 50, lambda);
      const cW = evaluate(c, W, lambda), c50 = evaluate(c, 50, lambda);
      const total = evaluate(fit, W, lambda).composite;
      const D_env = hW.composite - W;
      const D_base = c50.composite - h50.composite;
      const D_skill = (cW.composite - hW.composite) - D_base;
      const D_ship = total - cW.composite;
      const leverage = (c.beta - env.beta) * (W - 50);
      const curvature = (cW.correction - hW.correction) - (c50.correction - h50.correction);
      const error = Math.abs(W + D_env + D_base + D_skill + D_ship - total);
      if (!(error < 1e-8) || Math.abs(leverage + curvature - D_skill) >= 1e-8) {
        throw new Error('四因子拆解未通过守恒校验');
      }
      return { W, D_env, D_base, D_skill, D_ship, leverage, curvature, total, error };
    }

    function inverse(fit, target, lambda) {
      if (!available(fit)) return null;
      const nodes = W25.map(w => evaluate(fit, w, lambda).composite);
      const result = solveSegments(W25, nodes, target, limits.lowSlope);
      for (const s of result.solutions) {
        for (const w of [s.lo, s.hi, (s.lo + s.hi) / 2]) {
          if (Math.abs(evaluate(fit, w, lambda).composite - target) >= 1e-6) {
            throw new Error('复合逆算回代失败');
          }
        }
      }
      return result;
    }

    function compare(a, b, W, lambda) {
      if (!available(a) || !available(b)) return null;
      const diff = w => evaluate(a, w, lambda).composite - evaluate(b, w, lambda).composite;
      return { delta: diff(W), ...solveSegments(W25, W25.map(diff), 0, limits.lowSlope) };
    }

    const modelKey = s => [s.region, s.centroidMode, s.useEB,
      s.centroidMode === 'custom' ? (s.customCentroids || []).join(',') : ''].join('/');
    function prepare(s) {
      const { region, centroidMode, useEB, customCentroids } = s;
      const classes = {}, ships = {}, env = {};
      for (const key of Object.keys(regions[region].classes)) {
        const [tier, cls] = key.split('_');
        classes[key] = fitClass(region, centroidMode, Number(tier), cls, customCentroids);
      }
      for (const tier of meta.tiers) env[tier] = fitEnvironment(classes, tier);
      for (const m of Object.values(catalog)) {
        ships[m.id] = fitShip(region, centroidMode, useEB, m, classes[keyOf(m)]);
      }
      return { key: modelKey(s), classes, env, ships };
    }

    function inPool(m, ref, s) {
      if (s.scope === 'custom') {
        return (!s.tiers.length || s.tiers.includes(m.tier)) &&
          (!s.classes.length || s.classes.includes(m.cls));
      }
      return m.tier === ref.tier && (s.scope === 'tier' || m.cls === ref.cls);
    }

    function strengthPool(s, models) {
      const { W, lambda } = s, a = models.ships[s.shipA];
      const env = models.env[a.meta.tier];
      const candidates = Object.values(models.ships).filter(f => f.stats && inPool(f.meta, a.meta, s));
      const fits = candidates.filter(available);
      const excludesA = !inPool(a.meta, a.meta, s);
      // A may still serve as a visible reference outside a custom filter.
      const crossTier = candidates.some(f => f.meta.tier !== a.meta.tier);
      const relative = s.coord === 'rel' && !crossTier && available(env);
      const ref = available(a) ? a : fits[0];
      const common = ref ? evaluate(ref, W, lambda).correction : 0;
      const values = new Map(fits.map(f => [f.id, evaluate(f, W, lambda)]));
      const adjusted = lambda > 0 && fits.some(f => values.get(f.id).correction !== common);
      const offsetX = relative ? env.alpha + (adjusted ? evaluate(env, W, lambda).correction : 0) : 0;
      const offsetY = relative ? env.beta : 0;
      function point(fit) {
        const ev = values.get(fit.id) || evaluate(fit, W, lambda);
        const x = fit.alpha + (adjusted ? ev.correction : 0) - offsetX;
        return { fit, id: fit.id, x, y: fit.beta - offsetY, value: ev.composite,
          correction: ev.correction, rank: null };
      }
      const points = fits.map(point);
      const ranked = points.filter(p => p.fit.rankEligible)
        .sort((p, q) => q.value - p.value || p.id.localeCompare(q.id));
      let rank = 1;
      ranked.forEach((p, i) => {
        if (i && !near(p.value, ranked[rank - 1].value)) rank = i + 1;
        p.rank = rank;
      });
      const origin = points.find(p => p.id === a.id) || (available(a) ? point(a) : null);
      return { points, origin, ranked, adjusted, relative, crossTier, excludesA,
        omitted: candidates.length - fits.length, rank: origin?.rank ?? null };
    }

    function analyze(s, models = prepare(s)) {
      if (models.key !== modelKey(s)) throw new Error('模型参数不同步');
      const a = models.ships[s.shipA], b = s.task === 'compare' ? models.ships[s.shipB] : null;
      const { W, lambda } = s, env = models.env[a.meta.tier];
      const ev = evaluate(a, W, lambda);
      const personal = validateRecord(recordFor(s.personalRecords, a.id));
      if (personal.value && ev) {
        personal.delta = personal.value.wr - ev.composite;
        personal.inverse = inverse(a, personal.value.wr, lambda);
      }
      return { a, b, ev, env, personal, at50: evaluate(a, 50, lambda),
        evB: evaluate(b, W, lambda), comparison: compare(a, b, W, lambda),
        pool: strengthPool(s, models), parts: breakdown(a, env, W, lambda) };
    }

    return { fitLine, fitShip, fitClass, fitEnvironment, rawRates, piecewiseSlope, interpolate, evaluate,
      breakdown, strengthDelta, clipStrength, solveSegments, inverse, compare, wilson,
      recordFor, changeRecord, validateRecord, parsePercent, modelKey, prepare,
      strengthPool, analyze, available };
  }

  const tierName = t => ({ 5: 'V', 6: 'VI', 7: 'VII', 8: 'VIII', 9: 'IX', 10: 'X', 11: '★' })[t] || String(t);
  const clsColor = { CV: '#6b4fa3', BB: '#a16207', CA: '#1d4e89', DD: '#0f766e', SS: '#881337' };
  const lineA = '#174c86', lineB = '#8a50a1', positive = '#197a56';
  const formatInt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
  const count = n => finite(n) ? formatInt.format(n) : '—';
  const fixed = (n, d = 2) => finite(n) ? n.toFixed(d).replace(/^-0(\.0+)?$/, '0$1') : '—';
  const pct = (n, d = 2) => finite(n) ? fixed(n, d) + '%' : '—';
  function fmtSign(n, d = 2) {
    if (!finite(n)) return '—';
    const rounded = fixed(n, d);
    return (Number(rounded) > 0 ? '+' : '') + rounded.replace('-', '−');
  }
  const tone = (v, d = 2) => !finite(v) || Number(fixed(v, d)) === 0 ? '' : v > 0 ? 'positive' : 'negative';
  const rangeText = range => range.map(n => pct(n)).join(' – ');
  const shipText = m => `${m.zh} · ${tierName(m.tier)} ${m.cls}`;
  const tidy = x => String(Number(x.toFixed(8)));
  const op = (v, digits = 4) => (v < 0 ? ' − ' : ' + ') + fixed(Math.abs(v), digits);
  const normalized = value => String(value).normalize('NFKD').toLowerCase().replace(/\p{Mark}/gu, '')
    .replace(/ł/g, 'l').replace(/ø/g, 'o').replace(/ß/g, 'ss').replace(/[^\p{Letter}\d]+/gu, '');
  const abbreviations = { 连枷: 'lj', 射水鱼: 'ssy', 得梅因: 'dmy', 布伦努斯: 'blns',
    岛风: 'df', 斯莫兰: 'sml', 武藏: 'wz', 大和: 'dh', 蒙大拿: 'mdn', 阿拉斯加: 'alsj' };

  function searchIndex(data, region) {
    return Object.values(data.catalog).filter(m => data.regions[region].ships[m.id]).map(m => {
      const names = [m.zh, m.en].map(normalized);
      const initials = m.en.split(/[^\p{Letter}\d]+/u).map(k => k[0]).join('');
      const codes = [normalized(initials), abbreviations[m.zh], normalized(m.en.replace(/[a-z]/g, ''))].filter(Boolean);
      const tags = [m.cls, data.meta.class_labels[m.cls], 'T' + m.tier, tierName(m.tier), String(m.tier)].map(normalized);
      return { m, names, codes, tags, games: sum(data.regions[region].ships[m.id].g) };
    }).sort((a, b) => b.games - a.games || a.m.id.localeCompare(b.m.id));
  }

  function searchShips(index, query, tier, cls) {
    const tokens = query.trim().split(/\s+/).map(normalized).filter(Boolean);
    if (!tokens.length && query.trim()) return [];
    const matches = [];
    for (const row of index) {
      if ((tier && row.m.tier !== tier) || (cls && row.m.cls !== cls)) continue;
      let score = 0;
      for (const q of tokens) {
        if (row.names.includes(q)) score += 10;
        else if (row.codes.includes(q)) score += 8;
        else if (row.names.some(s => s.startsWith(q))) score += 6;
        else if (row.names.some(s => s.includes(q)) || row.tags.includes(q)) score += 3;
        else { score = -1; break; }
      }
      if (score >= 0) matches.push({ ...row, score });
    }
    return matches.sort((a, b) => b.score - a.score);
  }

  function initialState(data) {
    const index = searchIndex(data, 'all');
    const prefer = zh => index.find(r => r.m.zh === zh)?.m.id;
    const shipA = prefer('连枷') || index[0].m.id;
    const shipB = prefer('射水鱼') || index.find(r => r.m.id !== shipA)?.m.id || shipA;
    return { region: 'all', shipA, shipB, task: 'single', W: 60, useEB: true, lambda: data.meta.preview ? 0 : 1,
      centroidMode: data.meta.preview ? 'eu12' : 'tilted', customCentroids: [...NGA10K_CENTROIDS], personalRecords: {},
      scope: 'peer', tiers: [], classes: [], coord: 'abs', zoom: 1, yMode: 'wr', band: 'high',
      eraTier: data.meta.observed[0], eraRegion: 'eu',
      layers: { linear: false, points: true, band: false, class: false, env: false, old: false } };
  }

  function rootText(result) {
    return result.solutions.map(h => h.interval
      ? `[${pct(h.lo, 3)}, ${pct(h.hi, 3)}]` : pct(h.lo, 3)).join('、');
  }

  function crossingText(result) {
    const flip = result.solutions.filter(s => s.reversal);
    const touch = result.solutions.filter(s => !s.reversal);
    const parts = [];
    if (flip.length) parts.push('强弱反转 W_cross = ' + rootText({ solutions: flip }));
    if (touch.length) parts.push('等强但未反转 ' + rootText({ solutions: touch }));
    return parts.join(' · ') || '支持范围内无交点';
  }

  // The UI consumes a single immutable analysis result per animation frame.
  function mount(data, options = {}) {
    const model = createEngine(data), state = initialState(data);
    const { meta, catalog, regions, bd } = data;
    const { thresholds: limits, W25, support, region_labels: regionNames, class_labels: classNames } = meta;
    const classes = Object.keys(classNames), tiers = [...meta.tiers].reverse();
    const $ = id => document.getElementById(id);
    const cleanups = [];
    const on = (target, type, fn, opts) => {
      if (!target) return;
      target.addEventListener(type, fn, opts);
      cleanups.push(() => target.removeEventListener?.(type, fn, opts));
    };
    const listen = (id, type, fn, opts) => on($(id), type, fn, opts);
    const onClick = (id, fn) => listen(id, 'click', fn);
    const put = (id, value) => { if ($(id)) $(id).textContent = value; };
    const show = (id, visible) => { if ($(id)) $(id).hidden = !visible; };
    const setChildren = (node, ...items) => {
      if (!node) return;
      if (typeof node.replaceChildren === 'function') { node.replaceChildren(...items); return; }
      while (node.firstChild) node.removeChild(node.firstChild);
      for (const item of items) node.append(item);
    };
    for (const id of ['regionTabs', 'eraTier', 'eraRegion', 'filterZone', 'layers', 'quickW', 'methodIntro', 'methodModel', 'comboA', 'comboB']) {
      setChildren($(id));
    }
    const setAttr = (el, attrs) => {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined) el.removeAttribute(key);
        else el.setAttribute(key, value);
      }
      return el;
    };
    function el(tag, className, text) {
      const n = document.createElement(tag);
      if (className) n.className = className;
      if (text !== undefined) n.textContent = text;
      return n;
    }
    function button(label, value, css) {
      const b = el('button', css, label);
      b.type = 'button';
      if (value !== undefined) b.dataset.value = value;
      return b;
    }
    const badge = (value, css = '') => el('span', `badge ${css}`, value);
    const pressed = (b, value) => b.setAttribute('aria-pressed', Boolean(value));
    const segValue = (id, value) => {
      for (const b of $(id).querySelectorAll('button[data-value]')) pressed(b, b.dataset.value === String(value));
    };
    function select(id, fn) {
      onClick(id, e => {
        const b = e.target.closest('button[data-value]');
        if (b && !b.disabled) fn(b.dataset.value);
      });
    }
    const modelLabel = fit => {
      const mode = fit?.centroidMode || fit?.group?.centroidMode;
      if (mode === 'custom') return '自定义质心';
      if (mode === 'nga10k') return 'NGA 1万场实测质心';
      if (mode === 'tilted') return '分服倾斜校准';
      return fit?.group?.fallback ? '欧服代理 · 已回退' : '欧服经验代理';
    };
    const bendText = fit => {
      const s = model.piecewiseSlope(fit);
      if (!s) return '';
      const tag = s.bend > 0.05 ? '高段加速' : s.bend < -0.05 ? '高段趋平' : '近似直线';
      return `实测折线斜率：低→中 ${fixed(s.lowMid, 3)} / 中→高 ${fixed(s.midHigh, 3)}（弯折 ${fmtSign(s.bend, 3)}，${tag}）`;
    };
    const tierClass = m => `${tierName(m.tier)} 级 · ${classNames[m.cls]} ${m.cls}`;
    const bdLabel = t => {
      const info = bd[t], sources = info.source_tiers.map(v => 'T' + v).join(' / ');
      return sources + ' ' + ({ observed: '实测', interpolated: '插值', borrowed: '借用' })[info.curvature_source];
    };
    const bandTitle = ['低组 L', '中组 M', '高组 H'];
    const brackets = fields.map((k, i) => `${bandTitle[i]}  ${meta.brackets[k]}`).join('　');
    const priorText = f => f.priorShare.map(n => pct(n * 100, 1)).join(' / ');
    const settingsDefault = { lambda: state.lambda, useEB: true, centroidMode: state.centroidMode };
    let models, current, frame = 0, searchRows = searchIndex(data, state.region);
    const combos = {};
    let plotted = new Map(), rankRows = new Map(), menuId = null, curveHover = null, firstRendered = false;
    let visiblePoints = [], pointById = new Map(), scatterView = null;
    const rowCells = new WeakMap();
    const hideTooltip = () => {
      show('tooltip', false);
      if (curveHover) curveHover.setAttribute('visibility', 'hidden');
    };
    const hideMenu = () => { show('pointMenu', false); menuId = null; };

    function positionBox(box, x, y, preferAbove = false) {
      const rect = box.getBoundingClientRect(), margin = 8;
      const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      const posX = x + rect.width + 14 <= vw - margin ? x + 14 : x - rect.width - 14;
      const posY = preferAbove
        ? (y - rect.height - 22 >= margin ? y - rect.height - 22 : y + 18)
        : (y + rect.height + 14 <= vh - margin ? y + 14 : y - rect.height - 14);
      box.style.left = Math.max(margin, Math.min(posX, vw - rect.width - margin)) + 'px';
      box.style.top = Math.max(margin, Math.min(posY, vh - rect.height - margin)) + 'px';
    }

    function tooltip(e, title, lines) {
      if (menuId) return;
      const box = $('tooltip');
      setChildren(box, el('strong', '', title), ...lines.map(t => el('div', '', t)));
      box.hidden = false;
      positionBox(box, e.clientX, e.clientY, e.pointerType === 'touch');
    }

    function schedule() {
      hideTooltip();
      hideMenu();
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        try {
          if (!models || model.modelKey(state) !== models.key) models = model.prepare(state);
          current = model.analyze(state, models);
          render(current);
          if (!firstRendered) {
            firstRendered = true;
            options.onFirstRender?.();
          }
        } catch (err) {
          if (options.onRenderError) options.onRenderError(err);
          else throw err;
        }
      });
    }

    function changeTask(task) {
      Object.values(combos).forEach(c => c.close());
      state.task = task;
      const compare = task === 'compare';
      show('comboB', compare);
      show('swap', compare);
      show('personalForm', task === 'personal');
      $('inputStrip').classList.toggle('dual', compare);
      for (const tab of $('taskTabs').children) {
        const active = tab.dataset.value === task;
        tab.setAttribute('aria-selected', active);
        tab.tabIndex = active ? 0 : -1;
        if (active) $('taskPanel').setAttribute('aria-labelledby', tab.id);
      }
      syncPersonal();
      schedule();
    }

    function pick(which, id) {
      state['ship' + which] = id;
      combos[which].close(true);
      if (which === 'B' && state.task !== 'compare') changeTask('compare');
      if (which === 'A') syncPersonal();
      schedule();
    }

    function filterLine(label, options, active, onPick) {
      const row = setAttr(el('div', 'filter-line'), { role: 'group', 'aria-label': label });
      row.append(el('span', 'small', label));
      for (const [key, name] of options) {
        const b = button(name, key);
        pressed(b, active(key));
        b.addEventListener('click', () => {
          onPick(key);
          row.querySelectorAll('button').forEach((x, j) => pressed(x, active(options[j][0])));
        });
        row.append(b);
      }
      return row;
    }
    const tierOptions = [['', '全部'], ...tiers.map(t => [t, tierName(t)])];
    const classOptions = [['', '全部'], ...classes.map(k => [k, k])];

    function buildCombo(which) {
      const root = $('combo' + which);
      const field = el('div', 'combo-field'), input = el('input');
      const list = setAttr(el('div', 'results'), { id: 'results' + which, role: 'listbox', 'aria-label': '匹配舰船' });
      const labelRow = el('div', 'label-row');
      const popup = el('div', 'combo-popup'), hint = el('small');
      const toggle = setAttr(button('⌄', undefined, 'combo-toggle'), { 'aria-label': '展开或收起舰船列表', tabindex: -1 });
      setAttr(input, { type: 'text', id: 'ship' + which, autocomplete: 'off', spellcheck: false,
        role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': list.id, 'aria-expanded': false,
        placeholder: '搜索中文、英文名或缩写' });
      labelRow.append(setAttr(el('label', '', which === 'A' ? '参照船 A' : '对照船 B'), { for: input.id }), hint);
      field.append(input, toggle);
      popup.hidden = true;
      root.append(labelRow, field, popup);
      let tier = '', cls = '', matches = [], active = 0, drawn = 0, composing = false;
      const selected = () => catalog[state['ship' + which]];
      function sync() {
        const m = selected();
        const missing = !regions[state.region].ships[m.id];
        hint.textContent = missing ? '该服无数据' : `${tierName(m.tier)} · ${classNames[m.cls]} ${m.cls}`;
        hint.classList.toggle('warn', missing);
        input.value = m.zh === m.en ? m.zh : `${m.zh}  ·  ${m.en}`;
      }
      function close(reset = false) {
        popup.hidden = true;
        setAttr(input, { 'aria-expanded': false, 'aria-activedescendant': null });
        if (reset) tier = cls = '';
        sync();
      }
      function appendRows(last) {
        const fragment = document.createDocumentFragment();
        for (; drawn < Math.min(last, matches.length); drawn++) {
          const { m, games } = matches[drawn];
          const row = setAttr(el('div', 'option'), { id: `opt${which}_${drawn}`, role: 'option',
            'aria-selected': m.id === selected().id, 'data-index': drawn });
          const code = el('span', 'code', `${tierName(m.tier)} ${m.cls}`);
          code.style.color = clsColor[m.cls];
          const name = el('div');
          name.append(el('b', '', m.zh));
          if (m.zh !== m.en) name.append(el('small', '', m.en));
          row.append(code, name, el('small', '', count(games) + ' 场'));
          fragment.append(row);
        }
        list.append(fragment);
      }
      function highlight(pos) {
        list.children[active]?.classList.remove('current');
        if (!matches.length) {
          input.removeAttribute('aria-activedescendant');
          return;
        }
        active = (pos + matches.length) % matches.length;
        if (active >= drawn) appendRows(active + 35);
        const row = list.children[active];
        row.classList.add('current');
        input.setAttribute('aria-activedescendant', row.id);
        if (row.offsetTop < list.offsetTop + list.scrollTop) list.scrollTop = row.offsetTop - list.offsetTop;
        if (row.offsetTop + row.offsetHeight > list.offsetTop + list.scrollTop + list.clientHeight) {
          list.scrollTop = row.offsetTop + row.offsetHeight - list.offsetTop - list.clientHeight;
        }
      }
      let browseAll = false;
      function refresh() {
        const query = browseAll ? '' : input.value;
        matches = searchShips(searchRows, query, tier, cls);
        drawn = 0;
        setChildren(list);
        if (matches.length) appendRows(55);
        else list.append(setAttr(el('div', 'results-empty', '没有匹配的船，试试其他关键词或筛选。'), { role: 'status' }));
        list.scrollTop = 0;
        highlight(0);
      }
      function open(clear, showAll = false) {
        if (!popup.hidden) return;
        Object.values(combos).forEach(c => { if (c.root !== root) c.close(); });
        browseAll = Boolean(showAll);
        if (clear) input.value = '';
        popup.hidden = false;
        input.setAttribute('aria-expanded', true);
        setChildren(popup,
          filterLine('等级', tierOptions, k => tier === k, k => { tier = k; refresh(); input.focus(); }),
          filterLine('舰种', classOptions, k => cls === k, k => { cls = k; refresh(); input.focus(); }), list);
        refresh();
      }
      list.addEventListener('scroll', () => {
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 90) appendRows(drawn + 55);
      });
      list.addEventListener('click', e => {
        const item = e.target.closest('[data-index]');
        if (item) { pick(which, matches[Number(item.dataset.index)].m.id); input.focus(); }
      });
      // Keep focus on the text field during mouse selection. Touch scrolling
      // and keyboard navigation of the filter buttons remain native.
      popup.addEventListener('mousedown', e => e.preventDefault());
      toggle.addEventListener('mousedown', e => e.preventDefault());
      toggle.addEventListener('click', () => {
        if (popup.hidden) { input.focus(); open(false, true); input.select?.(); }
        else close();
      });
      input.addEventListener('click', () => {
        if (popup.hidden) { open(false, true); input.select?.(); }
      });
      input.addEventListener('focus', () => { if (popup.hidden) input.select?.(); });
      input.addEventListener('compositionstart', () => { composing = true; });
      input.addEventListener('compositionend', () => { composing = false; browseAll = false; open(false); refresh(); });
      input.addEventListener('input', () => {
        browseAll = false;
        if (!composing) { if (popup.hidden) open(false); else refresh(); }
      });
      on(root, 'keydown', e => {
        if (e.isComposing || composing) return;
        if (e.key === 'Escape' && !popup.hidden) {
          e.preventDefault(); close(); input.focus(); input.select(); return;
        }
        if (e.target !== input) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (popup.hidden) { open(true); if (e.key === 'ArrowUp') highlight(-1); }
          else highlight(active + (e.key === 'ArrowDown' ? 1 : -1));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (popup.hidden) open(true);
          else if (matches[active]) pick(which, matches[active].m.id);
        }
      });
      on(root, 'focusout', e => {
        if (e.relatedTarget && !root.contains(e.relatedTarget)) close();
      });
      on(document, 'pointerdown', e => {
        if (!popup.hidden && !root.contains(e.target)) close();
      });
      sync();
      return { close, root };
    }

    function initControls() {
      for (const [key, name] of Object.entries(regionNames)) {
        const b = button(name, key);
        const n = meta.coverage[key].header_games;
        b.append(el('small', '', count(n) + ' 场'));
        b.title = `${name} · 原始 ${count(n)} 场 · 有效 ${count(meta.coverage[key].valid_games)} 场`;
        $('regionTabs').append(b);
        $('eraRegion').append(button(name, key));
      }
      select('regionTabs', key => {
        state.region = key;
        searchRows = searchIndex(data, key);
        Object.values(combos).forEach(c => c.close(true));
        schedule();
      });
      select('taskTabs', changeTask);
      listen('taskTabs', 'keydown', e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const tabs = [...$('taskTabs').children];
        const offset = e.key === 'ArrowRight' ? 1 : -1;
        const target = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[tabs.length - 1]
          : tabs[(tabs.indexOf(e.target) + offset + tabs.length) % tabs.length];
        changeTask(target.dataset.value);
        target.focus();
      });
      combos.A = buildCombo('A');
      combos.B = buildCombo('B');
      onClick('swap', () => {
        [state.shipA, state.shipB] = [state.shipB, state.shipA];
        Object.values(combos).forEach(c => c.close(true));
        syncPersonal();
        schedule();
      });

      const field = $('wrInput'), [min, max] = support;
      setAttr(field, { 'aria-valuemin': min, 'aria-valuemax': max });
      setAttr($('wrSlider'), { min, max, step: 'any' });
      put('wrRange', `支持 ${tidy(min)}% – ${tidy(max)}%`);
      [45, 50, 55, 60, 65].filter(w => min <= w && w <= max).forEach(w => $('quickW').append(button(w + '%', w)));
      const setW = (w, editing = false) => {
        const ok = finite(w) && w >= min && w <= max;
        field.setAttribute('aria-invalid', !ok);
        show('wrError', !ok);
        if (!ok) {
          put('wrError', `请输入 ${tidy(min)}% – ${tidy(max)}%，当前仍按 ${tidy(state.W)}% 计算。`);
          return;
        }
        field.setAttribute('aria-valuenow', w);
        if (!editing) field.value = tidy(w);
        $('wrSlider').value = w;
        state.W = w;
        segValue('quickW', w);
        schedule();
      };
      listen('wrInput', 'input', () => setW(parsePercent(field.value), true));
      listen('wrInput', 'blur', () => {
        if (field.getAttribute('aria-invalid') !== 'true') field.value = tidy(state.W);
      });
      listen('wrInput', 'paste', e => {
        const text = e.clipboardData?.getData('text');
        if (!text) return;
        e.preventDefault();
        const val = parsePercent(text);
        field.value = val === null ? text : tidy(val);
        setW(val, true);
      });
      function stepW(e) {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        const direction = ['ArrowUp', 'ArrowRight'].includes(e.key) ? 1 : -1;
        const w = state.W + direction * Number(field.step);
        e.preventDefault();
        setW(Math.min(max, Math.max(min, Number(w.toFixed(8)))));
      }
      listen('wrInput', 'keydown', e => {
        if (e.key === 'Enter') field.blur();
        else if (e.key === 'Escape') setW(state.W);
        else if (['ArrowUp', 'ArrowDown'].includes(e.key)) stepW(e);
      });
      listen('wrSlider', 'keydown', stepW);
      listen('wrSlider', 'input', e => {
        const val = Number(e.target.value);
        setW(val === max || val === min ? val : Math.min(max, Math.max(min, Math.round(val * 10) / 10)));
      });
      select('quickW', key => setW(Number(key)));
      setW(state.W);
      for (const [id, values, name] of [['tiers', tierOptions, '等级'], ['classes', classOptions, '舰种']]) {
        $('filterZone').append(filterLine(name, values, k => k ? state[id].includes(k) : !state[id].length, k => {
          const selected = state[id];
          state[id] = !k ? [] : selected.includes(k) ? selected.filter(v => v !== k) : [...selected, k];
          schedule();
        }));
      }
      for (const tier of meta.observed) $('eraTier').append(button('T' + tier, tier));
      for (const key of ['scope', 'coord', 'zoom', 'yMode', 'band', 'eraTier', 'eraRegion']) {
        select(key, value => {
          state[key] = ['zoom', 'eraTier'].includes(key) ? Number(value) : value;
          schedule();
        });
      }
      for (const [key, name] of Object.entries({ linear: '三档直线', points: meta.preview ? '旧包三档点' : '原始三档点',
        band: '口径包络带', class: '舰种基线', env: '同级环境', old: `历史 ${W25.length} 档` })) {
        const label = el('label'), check = setAttr(el('input'), { type: 'checkbox', id: 'layer-' + key });
        check.checked = Boolean(state.layers[key]);
        check.addEventListener('change', () => { state.layers[key] = check.checked; schedule(); });
        label.append(check, name);
        $('layers').append(label);
      }
      onClick('pointA', () => { if (menuId) pick('A', menuId); });
      onClick('pointB', () => { if (menuId) pick('B', menuId); });
      onClick('closePoint', hideMenu);
      on(document, 'pointerdown', e => {
        if (!$('pointMenu').contains(e.target)) hideMenu();
        if (!$('curve').contains(e.target) && !$('scatter').contains(e.target)) hideTooltip();
      });
      on(document, 'keydown', e => {
        if (e.key === 'Escape') { hideTooltip(); hideMenu(); }
      });
      on(window, 'scroll', e => {
        if (e.target !== $('ranking')) { hideTooltip(); hideMenu(); }
      }, true);
      on(window, 'resize', schedule);
      changeTask(state.task);
    }

    function syncPersonal() {
      const r = recordFor(state.personalRecords, state.shipA), byWins = r.mode === 'wins';
      segValue('entryMode', r.mode);
      put('recordHint', `仅记在本页 · ${catalog[state.shipA].zh}`);
      put('resultLabel', byWins ? '本船胜场' : '本船胜率 %');
      const result = $('myResult');
      result.inputMode = byWins ? 'numeric' : 'decimal';
      result.placeholder = byWins ? '输入获胜场次' : '例如 65.46%';
      result.value = r[r.mode];
      $('myGames').value = r.games;
    }

    function initPersonal() {
      const saved = new Map();
      const update = (patch, sync) => {
        state.personalRecords = changeRecord(state.personalRecords, state.shipA, patch);
        if (sync) syncPersonal();
        schedule();
      };
      select('entryMode', mode => update({ mode }, true));
      listen('myResult', 'input', e => {
        saved.delete(state.shipA);
        const { mode } = recordFor(state.personalRecords, state.shipA);
        update({ [mode]: e.target.value, example: false });
      });
      listen('myGames', 'input', e => {
        saved.delete(state.shipA);
        update({ games: e.target.value, example: false });
      });
      onClick('clearRecord', () => {
        saved.delete(state.shipA);
        update(null, true);
      });
      onClick('fillExample', () => {
        const record = recordFor(state.personalRecords, state.shipA);
        if (!record.example) saved.set(state.shipA, record);
        update({ mode: record.mode, games: '498', rate: '65.46', wins: '326', example: true }, true);
      });
      onClick('undoExample', () => {
        const previous = saved.get(state.shipA);
        saved.delete(state.shipA);
        update(previous ? { ...previous, example: false } : null, true);
      });
    }

    function openDialog(dlg) {
      if (!dlg) return;
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    }
    function closeDialog(dlg) {
      if (!dlg) return;
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    }

    function initSettings() {
      const dlg = $('settings');
      onClick('openSettings', () => openDialog(dlg));
      for (const id of ['closeSettings', 'finishSettings']) onClick(id, () => closeDialog(dlg));
      on(dlg, 'click', e => {
        if (e.target === dlg && e.clientX < dlg.getBoundingClientRect().left) closeDialog(dlg);
      });
      put('compositeHint', `在近期三档直线上加入 ${W25.length} 档撞墙曲率，保留高胜率段的非线性变化。`);
      put('ebHint', `每档用 ${limits.priorN} 场其他同级同舰种的表现平滑，减少几十场战斗造成的斜率波动。关闭后缺档船无法拟合。`);
      put('tiltedLabel', `${meta.version} 分服分布倾斜校准（默认）`);
      put('tiltedHint', `基于欧服 ${W25.length} 档厚尾先验按 ${meta.version} 分服占比倾斜校准（非逐人实测）。`);
      put('ngaLabel', 'NGA 48105351 一万场录像实测质心');
      put('ngaHint', `亚服 15.7–15.10 一万场随机战全局代理值（${NGA10K_CENTROIDS.map(v => pct(v, 3)).join(' / ')}），统一用于所选区服/等级/舰种，与 NGA 强度图帖 1:1 对齐。`);
      put('euLabel', `${meta.bd_window} 欧服原始质心`);
      put('euHint', `${meta.bd_window} 欧服经验代理，以玩家数 × 活跃度计算各档平均账号胜率。`);
      $('tilted').disabled = Boolean(meta.preview);
      $('nga10k').disabled = Boolean(meta.preview);
      if (meta.preview) {
        put('tiltedLabel', '分服倾斜校准暂不可用');
        put('tiltedHint', '旧数据包没有逐档玩家数与活跃度，无法校准。');
        put('ngaHint', '旧包预览仅保留欧服代理口径；请使用真实原始数据生成完整包后启用。');
        put('compositeHint', '预览只能加载旧包曲率，未验证三档零均值。默认使用纯线性。');
        put('compositeLabel', '旧包复合曲线（未校验）');
      } else {
        put('compositeLabel', '复合曲线（推荐）');
      }
      let lastComposite = 1;
      listen('shapeComposite', 'change', () => { state.lambda = lastComposite; schedule(); });
      listen('shapeLinear', 'change', () => { state.lambda = 0; schedule(); });
      listen('lambda', 'input', e => {
        state.lambda = Number(e.target.value);
        if (state.lambda > 0) lastComposite = state.lambda;
        schedule();
      });
      listen('eb', 'change', e => { state.useEB = e.target.checked; schedule(); });
      for (const id of ['tilted', 'nga10k', 'eu12', 'custom']) {
        listen(id, 'change', () => { state.centroidMode = id; schedule(); });
      }
      const cIds = ['customL', 'customM', 'customH'];
      cIds.forEach((id, idx) => {
        if ($(id)) $(id).value = tidy(state.customCentroids[idx]);
        listen(id, 'input', () => {
          const vals = cIds.map(cid => parsePercent($(cid)?.value));
          const ok = vals.every(v => finite(v) && v >= 30 && v <= 75) && vals[0] < vals[1] && vals[1] < vals[2];
          show('customCentroidError', !ok);
          if (!ok) {
            put('customCentroidError', '请输入三个严格递增的胜率（30% – 75%），例如 45.008 / 51.699 / 59.638。');
            return;
          }
          state.customCentroids = vals;
          if (state.centroidMode === 'custom') schedule();
        });
      });
      onClick('resetModel', () => {
        Object.assign(state, settingsDefault, { customCentroids: [...NGA10K_CENTROIDS] });
        cIds.forEach((id, idx) => { if ($(id)) $(id).value = tidy(state.customCentroids[idx]); });
        show('customCentroidError', false);
        lastComposite = 1;
        schedule();
      });

      // Data import / export / reset port inside settings drawer.
      const srcInfo = options.sourceMeta;
      const isCustomData = Boolean(srcInfo?.custom);
      put('dataStatus', isCustomData
        ? `当前使用：已导入修订数据（${meta.st_window} · ${srcInfo.label || '本地导入'} · ${count(meta.coverage.all.valid_ships)} 艘）`
        : `当前使用：内置数据包（${meta.st_window} · ${count(meta.coverage.all.valid_ships)} 艘）`);
      show('resetDataBtn', isCustomData);
      if (srcInfo?.message) {
        put('dataMessage', srcInfo.message);
        if ($('dataMessage')) $('dataMessage').className = 'small data-msg' + (srcInfo.warn ? ' warn' : '');
        show('dataMessage', true);
      } else {
        show('dataMessage', false);
      }
      const reportMsg = (msg, warn = false) => {
        put('dataMessage', msg);
        if ($('dataMessage')) $('dataMessage').className = 'small data-msg' + (warn ? ' warn' : '');
        show('dataMessage', true);
      };
      onClick('importBundleBtn', () => $('bundleFile')?.click());
      onClick('importStBtn', () => $('stFiles')?.click());
      listen('bundleFile', 'change', async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
          const bundle = parseBundleText(await file.text());
          const msg = `已导入数据包 ${file.name}（${bundle.meta.st_window} · ${count(bundle.meta.coverage.all.valid_ships)} 艘）`;
          if (options.onUpdateData) await options.onUpdateData(bundle, { custom: true, label: file.name, message: msg });
          else reportMsg(msg + '。');
        } catch (err) {
          reportMsg('导入失败：' + err.message, true);
        }
      });
      listen('stFiles', 'change', async e => {
        const list = [...(e.target.files || [])];
        e.target.value = '';
        if (!list.length) return;
        try {
          const parsed = [];
          for (const f of list) parsed.push(parseShipToolText(await f.text()));
          const { bundle, summary } = applyShipToolUpdate(data, parsed);
          const regTxt = summary.updatedRegions.map(r => regionNames[r] || r).join(' / ');
          const extra = summary.unknownShips ? `（跳过目录外新船 ${summary.unknownShips} 艘）` : '';
          const warns = [];
          if (summary.mixedVersions) warns.push('三服版本不一致');
          if (summary.partialApprox) warns.push('仅导入部分区服，三服合并七项局内指标为场次加权近似值（一次选入同版本三服可获精确值）');
          const warnTxt = warns.length ? `；注意：${warns.join('；')}` : '';
          const msg = `已更新 ${regTxt} 至 ${summary.window}（合并 ${count(summary.totalGames)} 场，倾斜校准 ${summary.tiltedCount} 组）${extra}${warnTxt}`;
          if (options.onUpdateData) await options.onUpdateData(bundle, { custom: true, label: `ShipTool ${summary.version}`, message: msg, warn: warns.length > 0 });
          else reportMsg(msg + '。', warns.length > 0);
        } catch (err) {
          reportMsg('ShipTool 导入失败：' + err.message, true);
        }
      });
      onClick('exportDataBtn', () => {
        if (options.onExportData) { options.onExportData(data); return; }
        if (meta.version === 'mixed' || meta.partial_f7_approx) {
          reportMsg('当前数据包含混合版本或仅部分区服导入的近似合并指标；建议一次选入同版本亚/欧/美三服文件后再导出正式 data.js。', true);
          return;
        }
        try {
          const blob = new Blob([serializeDataJs(data)], { type: 'text/javascript;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `data-${meta.version || 'v2'}.js`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          reportMsg(`已导出 data-${meta.version || 'v2'}.js（重命名为 data.js 覆盖仓库即可更新站点）。`);
        } catch (err) {
          reportMsg('导出失败：' + err.message, true);
        }
      });
      onClick('resetDataBtn', async () => {
        if (options.onResetData) await options.onResetData();
      });
    }

    function renderSettings({ a }) {
      show('previewNote', Boolean(meta.preview));
      if (meta.preview) {
        const c = meta.coverage[state.region];
        put('previewNote', `旧包预览 · ${c.resolved_ships} / ${c.valid_ships} 艘可唯一确定三档胜场，其余按可行区间中点估算。缺少原始权重，分服校准不可用，旧曲率未验证。仅保留高组局内指标。`);
      }
      const linear = state.lambda === 0;
      $('shapeLinear').checked = linear;
      $('shapeComposite').checked = !linear;
      $('lambda').value = state.lambda;
      put('lambdaValue', fixed(state.lambda));
      $('eb').checked = state.useEB;
      if ($(state.centroidMode)) $(state.centroidMode).checked = true;
      show('customCentroidBox', state.centroidMode === 'custom');
      const group = a.group, xs = group?.xs.map(n => pct(n, 3)).join(' / ') || '—';
      const brief = group ? modelLabel(a) : '无舰种样本';
      const mode = linear ? '纯线性' : `复合 λ ${fixed(state.lambda)}`;
      put('modelSummary', `${meta.st_window} · ${mode} · ${state.useEB ? '开启平滑' : '无平滑'} · ${brief}`);
      const readout = $('settingReadout');
      const sourceText = state.centroidMode === 'nga10k' || state.centroidMode === 'custom'
        ? `${brief}（全局代理） · 曲率来自 ${bdLabel(a.meta.tier)}`
        : `${brief} · 历史先验与曲率来自 ${bdLabel(a.meta.tier)}`;
      setChildren(readout, el('strong', '', `${shipText(a.meta)} · ${regionNames[state.region]}`),
        el('div', '', `低 / 中 / 高质心　${xs}`),
        el('small', '', sourceText));
      if (group?.fallback) readout.append(el('small', 'warn', `回退原因　${group.fallback}`));
      if (available(a) && state.useEB) readout.append(el('small', '', '先验占比　' + priorText(a)));
      if (!available(a)) readout.append(el('small', 'warn', a.reason));
    }

    function metric(label, value, note, css = '', color = '') {
      const block = el('div', 'metric ' + css);
      block.append(el('span', '', label), el('b', color, value), el('small', '', note));
      return block;
    }

    function eligibility(a, pool) {
      if (!a.stats) return a.reason + '，不参与排名';
      if (a.minGames < limits.rankMin) {
        return `参照船未达标（最小组 ${count(a.minGames)} 场 < ${limits.rankMin}），不参与达标池排名`;
      }
      if (!available(a)) return '参照船无法拟合，不参与排名';
      if (pool.excludesA) return '参照船在当前筛选范围外，仅用作比较基准';
      return '';
    }

    function renderKPI({ a, b, ev, evB, at50, comparison, pool, parts, personal }) {
      const m = a.meta, games = a.stats?.g;
      const name = el('div', 'kpi-name'), title = el('h2', '', m.zh);
      const code = el('span', '', tierClass(m));
      code.style.color = clsColor[m.cls];
      title.append(code);
      const tags = el('div', 'tags');
      tags.append(badge(a.rankEligible ? '样本达标' : !a.stats ? '该服无数据' : '未达标', a.rankEligible ? '' : 'warn'));
      if (a.group) tags.append(badge(modelLabel(a), a.group.fallback ? 'warn' : 'neutral'));
      if (meta.preview) tags.append(badge('旧包近似', 'warn'));
      if (a.priorFallback.length) tags.append(badge('留一不足 · 质心兜底', 'warn'));
      if (a.effectiveMode === 'eb' && a.minGames === 0) tags.append(badge('空档由先验估计', 'warn'));
      name.append(title, tags);
      const featureNote = ev ? `较账号 ${fmtSign(ev.composite - state.W)} pp` : '预期不可用';
      setChildren($('kpiStrip'), name,
        metric('α 线性底子', fmtSign(a.alpha, 3), '百分点 pp'),
        metric('β 胜率斜率', fixed(a.beta, 3), '每 1 pp 的变化'),
        metric('三档最小组场次', games ? count(a.minGames) : '—', games ? `共 ${count(sum(games))} 场` : '缺少场次',
          '', a.rankEligible ? '' : 'warn'),
        metric('50% 复合底子', pct(at50?.composite), `线性预期 ${pct(at50?.linear50)}`),
        metric(`W = ${tidy(state.W)}% 时预期`, pct(ev?.composite), featureNote, 'feature'));
      const rank = el('div', 'kpi-rank', eligibility(a, pool));
      if (pool.rank !== null) {
        rank.append('当前筛选达标船中，排第 ', el('strong', '', `${pool.rank} / ${pool.ranked.length}`), ' 名');
      } else rank.classList.add('warn');
      const stack = el('div', 'formula-stack');
      if (ev) {
        const excess = ev.composite - state.W;
        const row1 = el('div', 'formula-line');
        const eq1 = el('span', 'formula',
          `WR(W) = 50 + α(${fmtSign(a.alpha, 3)}) + β(${fixed(a.beta, 3)}) × (${tidy(state.W)} − 50) + λR(${fmtSign(ev.correction, 3)}) ≈ ${pct(ev.composite)}`);
        eq1.title = `50${op(a.alpha)}${op(a.beta)} × (${tidy(state.W)} − 50)${op(ev.resid < 0 ? -state.lambda : state.lambda, 2)} × ${fixed(Math.abs(ev.resid), 4)} ≈ ${pct(ev.composite)}（计算使用未舍入参数）`;
        row1.append(el('span', 'formula-tag', '模型预期'), eq1);
        stack.append(row1);

        const row2 = el('div', 'formula-line');
        const eq2Text = parts
          ? `E(W) = 环境(${fmtSign(parts.D_env)}) + 舰种底子(${fmtSign(parts.D_base)}) + 水平杠杆(${fmtSign(parts.D_skill)}) + 单船差异(${fmtSign(parts.D_ship)}) ≈ ${fmtSign(excess)} pp`
          : `E(W) = WR(W) − W = ${pct(ev.composite)} − ${tidy(state.W)}% ≈ ${fmtSign(excess)} pp`;
        row2.append(el('span', 'formula-tag', '超额拆分'), el('span', 'formula', eq2Text));
        if (!(personal?.value && finite(personal.delta))) {
          row2.append(el('span', 'formula-hint', '（定义性拆分，非因果归因；填本船战绩可追加专精残差 δ）'));
        }
        stack.append(row2);

        if (personal?.value && finite(personal.delta)) {
          const obsExcess = personal.value.wr - state.W;
          const row3 = el('div', 'formula-line');
          const eq3 = el('span', 'formula');
          eq3.append('实测超额 ', el('b', tone(obsExcess), fmtSign(obsExcess) + ' pp'),
            ` = 模型超额 ${fmtSign(excess)} pp + `,
            el('b', tone(personal.delta), `专精残差 δ ${fmtSign(personal.delta)} pp`),
            `（${count(personal.value.games)} 场实测 ${pct(personal.value.wr)} vs 模型 ${pct(ev.composite)}）`);
          row3.append(el('span', 'formula-tag delta', '专精残差'), eq3);
          stack.append(row3);
        }
      } else {
        stack.append(el('span', 'warn', a.reason));
      }
      setChildren($('kpiDetails'), stack, rank);
      show('comparison', Boolean(b));
      if (b) {
        const detail = availabilityText(b);
        const top = el('span', '', `vs B · ${shipText(b.meta)}　`);
        top.append(el('b', '', pct(evB?.composite)));
        if (comparison) top.append('　A − B ', el('b', tone(comparison.delta), fmtSign(comparison.delta) + ' pp'));
        setChildren($('comparison'), top,
          el('span', 'small', comparison ? crossingText(comparison) : '有船无法拟合，暂不能计算交点'),
          el('span', !available(b) || !b.rankEligible ? 'warn' : 'small', detail));
      }
    }

    function availabilityText(f) {
      if (!available(f)) return f.reason;
      return `${modelLabel(f)} · 最小组 ${count(f.minGames)} 场 · ${f.rankEligible ? '达标' : '未达标'}`;
    }

    function svg(parent, tag, attrs, label) {
      const item = document.createElementNS('http://www.w3.org/2000/svg', tag);
      setAttr(item, attrs);
      if (label !== undefined) item.textContent = label;
      parent.append(item);
      return item;
    }
    const line = (parent, x1, y1, x2, y2, attrs) => svg(parent, 'line', { x1, y1, x2, y2, ...attrs });
    const label = (parent, x, y, text, anchor = 'middle', style = 'tick') =>
      svg(parent, 'text', { x, y, 'text-anchor': anchor, class: style }, text);
    function axisTicks(start, end, target) {
      const step = (end - start) / target;
      const power = 10 ** Math.floor(Math.log10(step));
      const size = [1, 2, 2.5, 5, 10].find(x => x * power >= step) * power;
      const values = [];
      for (let i = Math.ceil(start / size); i <= Math.floor(end / size); i++) {
        values.push(Number((i * size).toPrecision(10)));
      }
      return values;
    }

    function chartBase(id, height) {
      const chart = $(id);
      setChildren(chart);
      const rawMin = parseFloat(getComputedStyle(chart).minWidth);
      const minW = finite(rawMin) ? rawMin : 0;
      const parentW = chart.parentElement.clientWidth || 650;
      const compact = parentW < 640 && minW === 0;
      const width = Math.max(Math.ceil(minW), Math.max(280, parentW));
      const h = compact ? Math.round(height * 0.84) : height;
      setAttr(chart, { width, height: h, viewBox: `0 0 ${width} ${h}` });
      const l = compact ? 42 : 58, r = width - (compact ? 12 : 22);
      const t = compact ? 28 : 33, b = h - (compact ? 42 : 52);
      return { chart, width, height: h, l, r, t, b, pw: r - l, ph: b - t, compact };
    }
    function makeScale(base, bounds) {
      const { l, b, pw, ph } = base;
      const { xMin, xMax, yMin, yMax } = bounds;
      const sx = x => l + (x - xMin) * pw / (xMax - xMin);
      const sy = y => b - (y - yMin) * ph / (yMax - yMin);
      return { ...base, ...bounds, sx, sy };
    }
    function grid(g, xName, yName, xFmt, yFmt) {
      const { chart, l, r, t, b, width, height, sx, sy, compact } = g;
      const stroke = { stroke: '#e0e7ed' };
      for (const x of axisTicks(g.xMin, g.xMax, Math.max(3, Math.floor(g.pw / (compact ? 64 : 78))))) {
        line(chart, sx(x), t, sx(x), b, stroke);
        label(chart, sx(x), b + (compact ? 15 : 18), xFmt(x));
      }
      for (const y of axisTicks(g.yMin, g.yMax, Math.max(3, Math.floor(g.ph / (compact ? 40 : 44))))) {
        line(chart, l, sy(y), r, sy(y), stroke);
        label(chart, l - (compact ? 6 : 9), sy(y) + 4, yFmt(y), 'end');
      }
      line(chart, l, t, l, b, { stroke: '#b8c5d3' });
      line(chart, l, b, r, b, { stroke: '#b8c5d3' });
      label(chart, width / 2, height - (compact ? 4 : 6), xName, 'middle', 'axis');
      label(chart, l, compact ? 15 : 18, yName, 'start', 'axis');
    }
    function legend(id, items) {
      const entries = items.map(([title, css, color]) => {
        const item = el('span'), swatch = el('i', 'symbol ' + css);
        swatch.style.setProperty('--swatch', color || '#627689');
        item.append(swatch, title);
        return item;
      });
      setChildren($(id), ...entries);
    }

    function scatterBounds(pool) {
      const pts = pool.origin ? pool.points.concat(pool.origin) : pool.points;
      function bounds(values, base, ref, minSpan) {
        const low = Math.min(base, ...values), high = Math.max(base, ...values);
        const pad = Math.max(minSpan * .1, (high - low) * .105);
        const full = Math.max(minSpan, high - low + pad * 2);
        const center = (high + low) / 2;
        const span = full / state.zoom;
        const offset = (full - span) / 2;
        const focus = Math.min(center + offset, Math.max(center - offset, ref ?? center));
        return [focus - span / 2, focus + span / 2];
      }
      const [xMin, xMax] = bounds(pts.map(p => p.x), 0, pool.origin?.x, 2.5);
      const [yMin, yMax] = bounds(pts.map(p => p.y), pool.relative ? 0 : 1, pool.origin?.y, .5);
      return { xMin, xMax, yMin, yMax };
    }

    const overlap = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    function quadrants(g, yRef) {
      const { chart, sx, sy, l, r, t, b } = g;
      const zx = Math.min(r, Math.max(l, sx(0))), zy = Math.min(b, Math.max(t, sy(yRef)));
      const used = [];
      if (zx > l && zx < r) line(chart, zx, t, zx, b, { class: 'guide' });
      if (zy > t && zy < b) line(chart, l, zy, r, zy, { class: 'guide' });
      for (const right of [false, true]) for (const upper of [false, true]) {
        if ((right ? r - zx : zx - l) < 128 || (upper ? zy - t : b - zy) < 40) continue;
        const text = `截距${right ? '较高' : '较低'} · 斜率${upper ? '较高' : '较低'}`;
        const x = right ? r - 9 : l + 9, y = upper ? t + 17 : b - 9;
        label(chart, x, y, text, right ? 'end' : 'start', 'quadrant');
        used.push({ l: right ? x - 117 : x, r: right ? x : x + 117, t: y - 13, b: y + 3 });
      }
      return used;
    }

    function labelPoints(g, points, used, bId) {
      const order = p => p.id === state.shipA ? 0 : p.id === bId ? 1 : p.rank ? 2 : 3;
      const priority = [...points].sort((a, b) => order(a) - order(b) || a.rank - b.rank).slice(0, 72);
      const occupied = points.map(p => ({ l: p.cx - 6, r: p.cx + 6, t: p.cy - 6, b: p.cy + 6, id: p.id }));
      // Batch all SVG measurement reads before placement to avoid one layout
      // pass per label while the W slider is moving.
      const texts = priority.map(p => {
        const selected = order(p) < 2;
        const prefix = !selected ? '' : p.id === state.shipA ? 'A · ' : 'B · ';
        const text = prefix + p.fit.meta.zh;
        const node = label(g.chart, 0, 0, text, 'start', selected ? 'dot-label selected' : 'dot-label');
        return { p, node, selected };
      });
      for (const entry of texts) {
        const len = typeof entry.node.getComputedTextLength === 'function'
          ? entry.node.getComputedTextLength()
          : entry.node.textContent.replace(/[\u3000-\u9fff]/g, 'xx').length * 7;
        entry.width = Math.ceil(len) + 3;
      }
      let total = 0;
      const maxLabels = g.compact ? 8 : 15;
      for (const { p, node, selected, width } of texts) {
        if (total >= maxLabels) { node.remove(); continue; }
        const candidates = [];
        for (const space of (selected ? [12, 24, 40, 60] : [9, 18])) {
          for (const [dx, dy] of [[space, 0], [-width - space, 0], [-width / 2, -space - 4],
            [-width / 2, space + 5], [space, -space], [-width - space, space],
            [space, space], [-width - space, -space]]) {
            const x = p.cx + dx, y = p.cy + dy;
            const box = { l: x - 2, r: x + width + 2, t: y - 9, b: y + 9 };
            if (box.l < g.l || box.r > g.r || box.t < g.t || box.b > g.b) continue;
            const cost = used.some(b => overlap(b, box)) ? 100 : 0;
            const collisions = occupied.filter(b => b.id !== p.id && overlap(b, box)).length;
            candidates.push({ x, y, box, space, penalty: cost + collisions * 5 + space / 80 });
          }
        }
        candidates.sort((x, y) => x.penalty - y.penalty);
        const best = candidates[0];
        if (!best || (!selected && best.penalty >= 1)) { node.remove(); continue; }
        if (selected && best.space > 20) {
          line(g.chart, p.cx, p.cy, Math.min(Math.max(p.cx, best.x), best.x + width), best.y,
            { stroke: '#5e758d', 'stroke-width': .85, 'pointer-events': 'none' });
          g.chart.append(node);
        }
        setAttr(node, { x: best.x, y: best.y + 4 });
        used.push(best.box);
        total++;
      }
    }

    function linked(id, active) {
      rankRows.get(id)?.classList.toggle('linked', active);
      plotted.get(id)?.classList.toggle('linked', active);
    }

    function pointDetail(e, p) {
      const f = p.fit, m = f.meta;
      const row = rankRows.get(p.id);
      if (row) {
        const list = $('ranking'), frame = list.getBoundingClientRect(), entry = row.getBoundingClientRect();
        if (entry.top < frame.top) list.scrollTop -= frame.top - entry.top;
        else if (entry.bottom > frame.bottom) list.scrollTop += entry.bottom - frame.bottom;
      }
      const rows = [
        `W ${tidy(state.W)}%　预期 ${pct(p.value)}${p.rank ? ' · 第 ' + p.rank + ' 名' : ''}`,
        `α ${fmtSign(f.alpha, 4)} pp　β ${fixed(f.beta, 4)}`,
        `λR(W) ${fmtSign(p.correction, 4)} pp`,
        `${meta.preview ? '分档胜率（预览）' : '原始胜率'}　${f.raw.map(v => pct(v)).join(' / ')}`,
        `分档场次　${f.stats.g.map(count).join(' / ')}`,
        availabilityText(f)
      ];
      if (f.effectiveMode === 'eb') rows.push('先验占比　' + priorText(f));
      if (meta.preview && f.stats.w.includes(null)) rows.push('部分胜场按可行区间中点估计');
      if (f.priorFallback.length) rows.push('留一分母不足，按该档账号质心兜底');
      const bend = bendText(f);
      if (bend) rows.push(bend);
      if (current.pool.origin && p.id !== current.pool.origin.id) {
        rows.push(`较 A　${fmtSign(p.value - current.pool.origin.value, 3)} pp`);
        const cmp = model.compare(current.a, f, state.W, state.lambda);
        if (cmp) rows.push(crossingText(cmp));
      }
      tooltip(e, `${shipText(m)} · ${m.en}`, rows);
    }

    function pointAction(e, p, dot) {
      if (e.shiftKey) { pick('B', p.id); return; }
      hideTooltip();
      menuId = p.id;
      const f = p.fit;
      put('pointName', `${shipText(f.meta)}　${pct(p.value)}${p.rank ? ' · 第 ' + p.rank + ' 名' : ''}`);
      const deltaTxt = current.pool.origin && p.id !== current.pool.origin.id
        ? ` · 较 A ${fmtSign(p.value - current.pool.origin.value)} pp` : '';
      put('pointSub', `α ${fmtSign(f.alpha, 3)}　β ${fixed(f.beta, 3)}${deltaTxt}`);
      show('pointMenu', true);
      const r = dot.getBoundingClientRect();
      positionBox($('pointMenu'), r.left + r.width / 2, r.top + r.height / 2, e.pointerType === 'touch');
      $('pointA').focus({ preventScroll: true });
    }

    function initScatter() {
      const target = e => pointById.get(e.target.dataset.ship);
      listen('scatter', 'pointerover', e => {
        if (e.pointerType === 'touch') return;
        const p = target(e);
        if (p) { linked(p.id, true); pointDetail(e, p); }
      });
      for (const type of ['pointerout', 'focusout']) listen('scatter', type, e => {
        const p = target(e);
        if (p) { linked(p.id, false); hideTooltip(); }
      });
      listen('scatter', 'click', e => {
        let p = target(e);
        if (!p) return;
        // If the user tapped a transparent hit ring in a dense cluster, pick the geometrically closest ship.
        if (e.target.classList?.contains('dot-hit') && scatterView && finite(e.clientX) && finite(e.clientY)) {
          const box = $('scatter').getBoundingClientRect();
          if (box.width > 0 && box.height > 0) {
            const mx = (e.clientX - box.left) * scatterView.width / box.width;
            const my = (e.clientY - box.top) * scatterView.height / box.height;
            let best = p, bestD2 = Infinity;
            for (const q of visiblePoints) {
              const d2 = (q.cx - mx) ** 2 + (q.cy - my) ** 2;
              if (d2 < bestD2 && d2 <= 256) { bestD2 = d2; best = q; }
            }
            p = best;
          }
        }
        pointAction(e, p, plotted.get(p.id) || e.target);
      });
      listen('scatter', 'keydown', e => {
        const p = target(e);
        if (!p) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pointAction(e, p, e.target); }
        else if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          const dir = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1;
          const n = visiblePoints.length;
          plotted.get(visiblePoints[(visiblePoints.indexOf(p) + dir + n) % n].id).focus();
        }
      });
      listen('scatter', 'focusin', e => {
        const p = target(e);
        if (!p) return;
        const rect = e.target.getBoundingClientRect();
        pointDetail({ clientX: rect.right, clientY: rect.top }, p);
        linked(p.id, true);
      });
    }

    function renderScatter({ a, b, pool, env }) {
      plotted = new Map();
      const { relative, adjusted, origin, points, crossTier } = pool;
      const base = chartBase('scatter', 395), bounds = scatterBounds(pool);
      const g = makeScale(base, bounds), { chart, sx, sy, l, r, t, b: bottom } = g;
      const relButton = $('coord').querySelector('[data-value="rel"]');
      relButton.disabled = crossTier || !available(env);
      relButton.title = crossTier ? '跨等级只使用绝对坐标' : '减去同级环境的对应截距和斜率';
      segValue('coord', relative ? 'rel' : 'abs');
      show('axisChip', adjusted);
      put('axisChip', '已折算当前曲率 λR(W)');
      put('strengthNote', `W = ${tidy(state.W)}% · ` + (origin ? `等强度线经过 ${a.meta.zh}，绿色区域预期不低于参照船。`
        : '参照船无法拟合，暂不显示等强度线与优势区。'));
      const present = new Set(points.map(p => p.fit.meta.cls));
      if (origin) present.add(a.meta.cls);
      const items = classes.filter(k => present.has(k)).map(k => [`${classNames[k]} ${k}`, '', clsColor[k]]);
      if (origin) items.push(['等强度线', 'line', positive], ['优势区', 'area']);
      if (points.some(p => !p.fit.rankEligible) || (origin && !a.rankEligible)) items.push(['未达标', 'hollow']);
      legend('scatterLegend', items);
      const cut = origin && clipStrength(bounds, origin, state.W);
      if (cut) svg(chart, 'polygon', { points: cut.polygon.map(p => `${sx(p.x)},${sy(p.y)}`).join(' '),
        fill: '#e5f5ed', 'data-area': 'advantage' });
      const xName = (relative ? '相对同级环境 · ' : '') + (adjusted ? 'α*(W) 曲率修正截距' : 'α 线性截距') + '（pp）';
      grid(g, xName, relative ? 'Δβ 相对环境斜率' : 'β 胜率斜率',
        x => fmtSign(x, near(x * 10, Math.round(x * 10)) ? 1 : 2), y => fixed(y, 2));
      const used = quadrants(g, relative ? 0 : 1);
      if (cut?.line.length === 2) {
        const [u, v] = cut.line;
        line(chart, sx(u.x), sy(u.y), sx(v.x), sy(v.y),
          { stroke: positive, 'stroke-width': 1.9, 'data-line': 'iso' });
      }
      const all = pool.excludesA && origin ? [...points, origin] : points;
      const visible = all.map(p => ({ ...p, cx: sx(p.x), cy: sy(p.y) }))
        .filter(p => p.cx >= l && p.cx <= r && p.cy >= t && p.cy <= bottom);
      const importance = p => p.id === a.id ? 3 : p.id === b?.id ? 2 : p.rank ? 1 : 0;
      visible.sort((p, q) => importance(p) - importance(q));
      visiblePoints = visible;
      pointById = new Map(visible.map(p => [p.id, p]));
      scatterView = { width: g.width, height: g.height };
      const coarse = g.compact || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
      // Draw all transparent touch hit targets beneath visible dots so a neighbor's ring never steals a direct dot tap.
      if (coarse) {
        for (const p of visible) {
          svg(chart, 'circle', { cx: p.cx, cy: p.cy, r: 13, fill: 'transparent',
            class: 'dot-hit', 'data-ship': p.id });
        }
      }
      for (const p of visible) {
        const selected = importance(p) >= 2;
        const color = clsColor[p.fit.meta.cls];
        if (selected) svg(chart, 'circle', { cx: p.cx, cy: p.cy, r: g.compact ? 8.5 : 10, fill: 'white',
          'stroke-width': 1.8, stroke: p.id === a.id ? '#102941' : lineB, 'pointer-events': 'none' });
        const dot = svg(chart, 'circle', { cx: p.cx, cy: p.cy, r: selected ? 6.2 : p.rank ? 4.7 : 4.1,
          fill: p.fit.rankEligible ? color : '#fff', 'fill-opacity': selected ? 1 : .86, class: 'dot',
          stroke: color, 'stroke-width': 1.5, 'data-ship': p.id, role: 'button', tabindex: selected ? 0 : -1,
          'aria-label': `${shipText(p.fit.meta)}，预期 ${pct(p.value)}，打开操作` });
        plotted.set(p.id, dot);
      }
      if (!visible.some(v => importance(v) >= 2) && visible.length) {
        plotted.get(visible[0].id).setAttribute('tabindex', '0');
      }
      labelPoints(g, visible, used, b?.id);
      if (!points.length) label(chart, g.width / 2, g.t + 35, '筛选范围内暂无可拟合舰船', 'middle', 'axis');
      const notes = ['点击散点设为 A 或 B，Shift + 点击直接设为 B。'];
      if (crossTier) notes.push('跨等级已锁定绝对坐标。');
      if (relative) notes.push('两轴均减去本级环境对应参数，排名仍按绝对预期。');
      if (adjusted) notes.push('α*(W) = α + λR(W)。');
      else if (state.lambda !== 0) notes.push('共用曲率在比较时抵消。');
      if (b && !points.some(p => p.id === b.id)) notes.push('B 不在当前可绘制船池中。');
      if (pool.omitted) notes.push(`缺档未拟合 ${pool.omitted} 艘。`);
      if (visible.length < all.length) notes.push(`缩放隐藏 ${all.length - visible.length} 艘，排名保留。`);
      put('scatterFoot', notes.join(' '));
    }

    function renderRanking({ a, b, pool, ev }) {
      const container = $('ranking'), previousScroll = container.scrollTop;
      const focusedId = document.activeElement?.dataset?.rankId;
      const previous = rankRows, next = new Map();
      const oldOrder = [...previous.keys()];
      const reorder = !pool.ranked.length || oldOrder.length !== pool.ranked.length ||
        pool.ranked.some((p, i) => oldOrder[i] !== p.id);
      put('rankCount', `${pool.ranked.length} / ${pool.points.length + pool.omitted} 艘达标`);
      put('rankRule', `每档 ≥ ${count(limits.rankMin)} 场 · W = ${tidy(state.W)}% · 点击切换 A`);
      const rows = document.createDocumentFragment();
      if (!pool.ranked.length) rows.append(el('p', 'results-empty', '当前船池暂无达标船'));
      for (const p of pool.ranked) {
        const m = p.fit.meta, delta = ev ? p.value - ev.composite : null;
        let item = previous.get(p.id);
        if (!item) {
          item = button('', undefined, 'rank-grid rank-row');
          item.dataset.rankId = p.id;
          const cells = [el('span'), el('span'), el('b'), el('span')];
          item.append(...cells);
          rowCells.set(item, cells);
        }
        const [pos, name, score, diff] = rowCells.get(item);
        const mark = p.id === a.id ? 'A' : p.id === b?.id ? 'B' : '';
        if (item.dataset.mark !== mark) {
          item.dataset.mark = mark;
          item.classList.toggle('selected', mark === 'A');
          setChildren(name);
          if (mark) name.append(el('b', 'rank-tag', mark));
          name.append(m.zh);
        }
        item.classList.remove('linked');
        item.title = `${shipText(m)} · ${m.en} · 最小组 ${count(p.fit.minGames)} 场`;
        if (pos.textContent !== String(p.rank)) pos.textContent = p.rank;
        score.textContent = pct(p.value);
        diff.className = tone(delta);
        diff.textContent = p.id === a.id ? '基准' : fmtSign(delta);
        next.set(p.id, item);
        if (reorder) rows.append(item);
      }
      rankRows = next;
      if (reorder) {
        setChildren(container, rows);
        container.scrollTop = previousScroll;
        if (focusedId) rankRows.get(focusedId)?.focus({ preventScroll: true });
      }
      const footer = $('rankFooter');
      setChildren(footer);
      if (pool.rank === null) footer.textContent = eligibility(a, pool);
      else {
        const locate = button(`定位 ${a.meta.zh}　·　第 ${pool.rank} / ${pool.ranked.length} 名`);
        locate.addEventListener('click', () => {
          const row = rankRows.get(a.id);
          container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top
            - (container.clientHeight - row.offsetHeight) / 2;
          row.focus({ preventScroll: true });
        });
        footer.append(locate);
      }
    }

    function initRanking() {
      const list = $('ranking');
      const row = e => e.target.closest('[data-rank-id]');
      on(list, 'click', e => {
        const item = row(e);
        if (item) pick(e.shiftKey ? 'B' : 'A', item.dataset.rankId);
      });
      for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
        on(list, type, e => {
          const item = row(e);
          if (item) linked(item.dataset.rankId, type === 'pointerover' || type === 'focusin');
        });
      }
    }

    function renderCurve({ a, b, env, ev, evB, personal }) {
      const base = chartBase('curve', 346), { chart, l, r, t, b: bottom } = base;
      const excess = state.yMode === 'excess';
      const amount = (w, v) => excess ? v - w : v;
      const display = n => excess ? fmtSign(n) + ' pp' : pct(n);
      const layer = state.layers, group = a.group, lambda = state.lambda;
      const old = bd[a.meta.tier].classes[a.meta.cls], record = personal.value;
      const lines = [], markers = [], keys = [];
      const series = (title, color, pattern, fn, thick = false) => {
        lines.push({ title, color, pattern, fn, thick });
        keys.push([title, !pattern ? 'line' : pattern.startsWith('2') ? 'dotted' : 'dash', color]);
      };
      const composite = f => w => model.evaluate(f, w, lambda).composite;
      const point = (x, y, color, kind, title) => markers.push({ x, y, color, kind, title });
      $('layer-linear').disabled = !ev || lambda === 0;
      $('layer-points').disabled = !a.stats;
      if ($('layer-band')) $('layer-band').disabled = !a.stats;
      $('layer-class').disabled = !available(group);
      $('layer-env').disabled = !available(env);
      put('curveTitle', lambda === 0 ? '三档线性胜率曲线' : '复合模型预期曲线');
      put('curveNote', excess ? '超额胜率 = 模型预期 − 账号胜率 W，单位为百分点。'
        : `账号胜率 W 与单船模型预期 · ${regionNames[state.region]}`);
      let envelope = null;
      if (layer.band && a.stats) {
        const cModes = meta.preview ? ['eu12'] : ['tilted', 'nga10k', 'eu12'];
        const variants = [];
        for (const cm of cModes) {
          for (const ebFlag of [true, false]) {
            const fitV = model.fitShip(state.region, cm, ebFlag, a.meta);
            if (!available(fitV)) continue;
            for (const lamV of [0, 1]) variants.push(w => model.evaluate(fitV, w, lamV).composite);
          }
        }
        if (variants.length >= 2) {
          const loArr = W25.map(w => Math.min(...variants.map(fn => fn(w))));
          const hiArr = W25.map(w => Math.max(...variants.map(fn => fn(w))));
          envelope = { loArr, hiArr, count: variants.length,
            at: w => [interpolate(W25, loArr, w), interpolate(W25, hiArr, w)] };
          keys.push(['口径包络带（质心×平滑×曲率）', 'band', lineA]);
        }
      }
      if (ev) series('A · ' + a.meta.zh, lineA, '', composite(a), true);
      if (evB) series('B · ' + b.meta.zh, lineB, '8 4', composite(b), true);
      if (layer.linear && ev && lambda) series('A 线性预期', '#789ac0', '5 4', w => model.evaluate(a, w, 0).linear);
      if (layer.class && available(group)) series('同级同舰种', '#6e5a96', '2 4', composite(group));
      if (layer.env && available(env)) series('同级环境', '#4e6679', '6 3', composite(env));
      if (layer.old) series('历史舰种 · ' + bdLabel(a.meta.tier), '#90672c', '2 4', w => interpolate(W25, old.wr, w));
      if (layer.points && a.stats && group) {
        keys.push(['A 原始三档', 'hollow', lineA]);
        a.raw.forEach((v, j) => {
          if (v !== null) point(group.xs[j], v, lineA, 'raw', bandTitle[j] + '原始');
        });
      }
      if (record) {
        keys.push(['个人实测 · Wilson 95%', 'diamond', '#a16207']);
        point(state.W, record.wr, '#a16207', 'personal', '个人实测');
      }
      if (ev) point(state.W, ev.composite, lineA, 'model', 'A 预期');
      if (evB) point(state.W, evB.composite, lineB, 'model', 'B 预期');
      legend('curveLegend', keys);
      const values = lines.flatMap(s => W25.map(w => amount(w, s.fn(w))));
      if (envelope) {
        W25.forEach((w, i) => values.push(amount(w, envelope.loArr[i]), amount(w, envelope.hiArr[i])));
      }
      values.push(...markers.map(p => amount(p.x, p.y)));
      if (record) values.push(...record.interval.map(v => amount(state.W, v)));
      if (excess) values.push(0);
      if (!values.length || (!lines.length && !markers.length)) {
        label(chart, base.width / 2, base.height / 2, a.reason || '暂无可绘制曲线', 'middle', 'axis');
        put('curveFoot', '开启平滑或选择有完整三档样本的舰船。');
        return;
      }
      const low = Math.min(...values), high = Math.max(...values), pad = Math.max(1.5, (high - low) * .10);
      const g = makeScale(base, { xMin: support[0], xMax: support[1], yMin: low - pad, yMax: high + pad });
      const { sx, sy } = g;
      grid(g, '账号胜率 W（%）', excess ? '超额胜率（pp）' : '胜率（%）', x => tidy(x),
        y => excess ? fmtSign(y, 1) : tidy(y));
      if (excess) line(chart, l, sy(0), r, sy(0), { stroke: '#70859c', 'stroke-width': 1.2 });
      const cursorX = sx(state.W);
      line(chart, cursorX, t, cursorX, bottom, { class: 'guide' });
      label(chart, Math.min(r - 28, Math.max(l + 132, cursorX)), 18, `W ${tidy(state.W)}%`, 'middle', 'axis');
      if (envelope) {
        const upper = W25.map((w, i) => `${sx(w)},${sy(amount(w, envelope.hiArr[i]))}`);
        const lower = [...W25].reverse().map((w, idx) => `${sx(w)},${sy(amount(w, envelope.loArr[W25.length - 1 - idx]))}`);
        svg(chart, 'polygon', {
          points: [...upper, ...lower].join(' '), fill: '#174c8618', stroke: '#6b91ba',
          'stroke-width': 1, 'stroke-dasharray': '3 3', 'data-area': 'envelope'
        });
      }
      for (const s of [...lines].reverse()) {
        const coords = W25.map(w => `${sx(w)},${sy(amount(w, s.fn(w)))}`);
        svg(chart, 'polyline', { points: coords.join(' '), fill: 'none', stroke: s.color,
          'stroke-width': s.thick ? 2.9 : 1.8, 'stroke-dasharray': s.pattern || null,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      }
      if (record) {
        const [y1, y2] = record.interval.map(v => sy(amount(state.W, v)));
        const attrs = { stroke: '#a16207', 'stroke-width': 1.6 };
        line(chart, cursorX, y1, cursorX, y2, attrs);
        for (const y of [y1, y2]) line(chart, cursorX - 5, y, cursorX + 5, y, attrs);
      }
      for (const p of markers) {
        const cx = sx(p.x), cy = sy(amount(p.x, p.y));
        if (p.kind !== 'personal') svg(chart, 'circle', { cx, cy, r: 5.4,
          fill: p.kind === 'raw' ? 'white' : p.color, stroke: p.kind === 'raw' ? p.color : 'white',
          'stroke-width': 2, 'data-mark': p.kind });
      }
      if (record) svg(chart, 'rect', { x: cursorX - 5, y: sy(amount(state.W, record.wr)) - 5,
        width: 10, height: 10, fill: '#a16207', stroke: 'white', 'stroke-width': 1.3, 'data-mark': 'personal',
        transform: `rotate(45 ${cursorX} ${sy(amount(state.W, record.wr))})` });
      const hover = line(chart, 0, t, 0, bottom, { stroke: '#8197af', visibility: 'hidden' });
      curveHover = hover;
      const area = svg(chart, 'rect', { x: l, y: t, width: g.pw, height: g.ph, fill: 'transparent', 'data-curve-area': '1' });
      const inspectCurve = e => {
        const box = chart.getBoundingClientRect();
        const x = Math.min(r, Math.max(l, (e.clientX - box.left) * g.width / box.width));
        const w = Math.min(g.xMax, Math.max(g.xMin, g.xMin + (x - l) / g.pw * (g.xMax - g.xMin)));
        setAttr(hover, { x1: x, x2: x, visibility: 'visible' });
        const rows = lines.map(s => `${s.title}　${display(amount(w, s.fn(w)))}`);
        if (envelope) {
          const [elo, ehi] = envelope.at(w);
          rows.push(`口径包络带　${display(amount(w, elo))} – ${display(amount(w, ehi))}（跨度 ${fixed(ehi - elo)} pp）`);
        }
        if (ev) rows.push('A 曲率修正　' + fmtSign(model.evaluate(a, w, lambda).correction, 3) + ' pp');
        for (const p of markers) {
          if (p.kind !== 'model' && Math.abs(x - sx(p.x)) < 9) {
            rows.push(`${p.title} @ ${pct(p.x)}　${display(amount(p.x, p.y))}`);
          }
        }
        tooltip(e, '账号胜率 ' + pct(w), rows);
      };
      area.addEventListener('pointerdown', inspectCurve);
      area.addEventListener('pointermove', e => {
        if (e.pointerType === 'touch' && !e.buttons) return;
        inspectCurve(e);
      });
      area.addEventListener('pointerleave', e => {
        if (e.pointerType === 'touch') return;
        hideTooltip();
      });
      area.addEventListener('pointercancel', hideTooltip);
      const notes = [`A 低 / 中 / 高场次　${a.stats?.g.map(count).join(' / ') || '—'}`];
      const bend = bendText(a);
      if (bend) notes.push(bend);
      if (state.useEB && ev) notes.push('先验占比　' + priorText(a));
      if (group) notes.push('质心　' + group.xs.map(v => pct(v)).join(' / '));
      if (!ev) notes.push(a.reason);
      if (values.some(v => !excess && (v < 0 || v > 100))) notes.push('部分模型预期超出 0–100%，请谨慎解读。');
      put('curveFoot', notes.join('　·　'));
    }

    function renderParts({ a, env, parts }) {
      const box = $('waterfall');
      setChildren(box);
      put('partsNote', `从账号胜率 ${tidy(state.W)}% 到 ${a.meta.zh} 的模型预期 · 单位 pp（定义性恒等拆分，非因果归因）`);
      put('envNote', `同级环境由可用水面舰种 ${env?.members.join(' / ') || '—'} 的复合基线等权平均，不含潜艇。`);
      if (!parts) {
        box.append(el('p', 'warning-box', a.reason || '缺少同级环境或三档舰种基线，暂不拆解。'));
        return;
      }
      const rows = [
        ['同级环境', parts.D_env, '同级环境预期 − 账号胜率'],
        ['舰种底子', parts.D_base, 'W = 50% 时，舰种相对同级环境的复合差值'],
        ['水平杠杆', parts.D_skill, `线性杠杆 ${fmtSign(parts.leverage, 3)} pp　曲率修正 ${fmtSign(parts.curvature, 3)} pp`],
        ['单船差异', parts.D_ship, '单船预期 − 同级同舰种复合预期']
      ];
      const scale = Math.max(.01, ...rows.map(row => Math.abs(row[1])));
      for (const [name, v, note] of rows) {
        const row = el('div', 'wf-row'), track = el('div', 'wf-track'), bar = el('i', tone(v, 3));
        const length = 49 * Math.abs(v) / scale;
        bar.style.left = (v < 0 ? 50 - length : 50) + '%';
        bar.style.width = length + '%';
        track.append(bar);
        row.append(el('b', '', name), track, el('strong', tone(v, 3), fmtSign(v, 3)), el('small', '', note));
        box.append(row);
      }
      const end = el('div', 'wf-total'), text = el('div');
      text.append(el('strong', '', '复合预期'), el('small', '', `总超额 ${fmtSign(parts.total - state.W)} pp`));
      end.append(text, el('b', '', pct(parts.total)));
      box.append(end);
    }

    function renderPersonal({ a, personal }) {
      const { errors, value, delta, inverse } = personal;
      const r = recordFor(state.personalRecords, a.id);
      show('fillExample', !r.example);
      show('undoExample', r.example);
      put('fillExample', r.mode === 'wins' ? '仅填胜场示例' : '仅填胜率示例');
      for (const [key, id] of [['games', 'myGames'], ['result', 'myResult']]) {
        $(id).setAttribute('aria-invalid', !!errors[key]);
        put(key + 'Error', errors[key] || '');
        show(key + 'Error', Boolean(errors[key]));
      }
      const preview = $('recordPreview');
      setChildren(preview);
      if (value) {
        preview.append(`${r.example ? '示例 · ' : ''}本船 ${count(value.games)} 场，实测 ${pct(value.wr)}`);
        if (finite(delta)) preview.append('，较预期 ', el('b', tone(delta), fmtSign(delta) + ' pp'));
        preview.append('　', setAttr(el('a', '', '查看抽样区间与逆算'), { href: '#personalBox' }));
      }
      show('recordPreview', Boolean(value));
      show('personalBox', Boolean(value));
      const box = $('personalBox');
      setChildren(box);
      if (!value) return;
      box.append(el('h2', '', `${a.meta.zh} · 个人实测与专精残差${r.example ? '（示例）' : ''}`));
      const line = el('div', 'personal-values');
      const addValue = (label, v, color = '') => {
        const metric = el('div', 'personal-metric');
        metric.append(el('span', '', label), el('b', color, v));
        line.append(metric);
      };
      addValue(`实测 · ${count(value.games)} 场`, pct(value.wr));
      addValue('Wilson 95% 抽样区间', rangeText(value.interval));
      addValue('个人专精残差 δ', finite(delta) ? fmtSign(delta) + ' pp' : '—', tone(delta));
      if (inverse?.solutions.length) addValue('等效账号胜率 W', rootText(inverse));
      box.append(line);
      if (!inverse) box.append(el('p', 'warn', a.reason + ' 无法计算个人残差或逆算。'));
      else if (inverse.kind === 'none') box.append(el('p', 'warn',
        `支持范围内无解。实测超出模型在该范围内的预期区间 ${rangeText(inverse.range)}。`));
      else {
        if (inverse.kind === 'multiple') box.append(el('p', '', '复合曲线存在多解，已列出所有满足条件的账号胜率。'));
        if (inverse.solutions.some(s => s.interval)) box.append(el('p', '', '方括号内为水平区间，区间中的每个 W 都是解。'));
        if (inverse.unstable) box.append(el('p', 'warn', `解附近斜率绝对值低于 ${limits.lowSlope}，逆算对微小波动敏感。`));
      }
      box.append(el('p', 'note', 'Wilson 95% 区间仅反映个人抽样波动，未含模型本身不确定性。等效 W 是模型方程的解，不能据此判定实际账号水平。'));
    }

    function table(id, headings, rows) {
      const wrap = (tag, value) => {
        const cell = el(tag);
        if (tag === 'th') cell.scope = 'col';
        if (value && typeof value === 'object' && 'text' in value) {
          cell.className = value.css || '';
          cell.textContent = value.text;
          if (value.note) cell.append(el('small', value.noteCss || '', value.note));
        } else cell.textContent = value ?? '—';
        return cell;
      };
      const head = el('thead'), body = el('tbody'), titles = el('tr');
      titles.append(...headings.map(v => wrap('th', v)));
      head.append(titles);
      for (const row of rows) {
        const tr = el('tr');
        tr.append(...row.map(v => wrap('td', v)));
        body.append(tr);
      }
      setChildren($(id), head, body);
    }

    function renderFactors({ a, b }) {
      const key = state.band, j = fields.indexOf(key);
      const cols = [
        [`A · ${a.meta.zh}`, a.stats?.f7],
        [`${tierName(a.meta.tier)} ${a.meta.cls} 均值`, a.group?.summary.f7]
      ];
      if (b) cols.push([`B · ${b.meta.zh}`, b.stats?.f7], [`${tierName(b.meta.tier)} ${b.meta.cls} 均值`, b.group?.summary.f7]);
      const heads = cols.map(([text, f]) => {
        const games = f?.g[j];
        const warn = finite(games) && games < limits.rankMin;
        const suffix = warn ? (games < limits.metricMin ? ' · 样本不足' : ' · 小样本') : '';
        return { text, note: finite(games) ? count(games) + ' 场' + suffix : '无数据', noteCss: warn ? 'warn' : '' };
      });
      const defs = { frags: ['击杀', 3], def: ['防御', 2], dmg: ['场均伤害', 0],
        pot: ['潜在伤害', 0], surv: ['生存率', 2], spot: ['侦察伤害', 0], cap: ['占领', 2] };
      const values = Object.keys(defs).sort((u, v) => meta.factor_r[v] - meta.factor_r[u]).map(k => {
        const [name, digits] = defs[k];
        const raw = cols.map(([, f]) => f?.[key]?.[k]);
        const formatted = raw.map((v, i) => ({ text: !finite(v) ? '—'
          : k === 'surv' ? pct(v) : digits ? fixed(v, digits) : count(v), css: i === 0 ? 'emphasis' : '' }));
        const diff = raw[0] - raw[1];
        const delta = raw.slice(0, 2).every(finite) ?
          { text: fmtSign(diff, digits) + (k === 'surv' ? ' pp' : ''), css: tone(diff, digits) } : '—';
        return [name, ...formatted.slice(0, 2), delta, ...formatted.slice(2), fmtSign(meta.factor_r[k], 3)];
      });
      table('factors', ['指标', ...heads.slice(0, 2), 'A − 舰种均值', ...heads.slice(2), '历史参考 r'], values);
      put('factorNote', `${regionNames[state.region]} · ${bandTitle[j]}　${meta.brackets[key]} · 同档场均口径`);
      const caveat = meta.preview ? '旧包未保存低、中组指标，仅可查看高组。' : '';
      put('factorFoot', `${caveat}单档少于 ${limits.metricMin} 场显示 —，不足 ${limits.rankMin} 场以琥珀色提示。${meta.factor_r.method}`);
    }

    function renderEra() {
      const t = state.eraTier, reg = regions[state.eraRegion];
      const old = bd[t], region = regionNames[state.eraRegion];
      const triplet = rates => rates ? rates.map(v => pct(v)).join(' / ') : '—';
      const span = rates => {
        if (!rates || !finite(rates[0]) || !finite(rates[2])) return '—';
        const diff = rates[2] - rates[0];
        return { text: fmtSign(diff) + ' pp', css: tone(diff) };
      };
      put('eraCaption', `${meta.bd_window} 欧服 × ${meta.st_window} ${region}`);
      put('eraNote', brackets + '。历史档均值以欧服玩家数 × 活跃度加权，近期为同档实际胜场 / 场次。跨度为高组减低组。');
      table('era', [`舰种 · T${t}`, `${meta.bd_window} 欧服 低 / 中 / 高`, '历史跨度',
        `${meta.st_window} ${region} 低 / 中 / 高`, '近期跨度', '近期场次'], classes.map(cls => {
        const historical = old?.classes[cls]?.wr3, row = reg.classes[`${t}_${cls}`];
        const recent = row && model.rawRates(row);
        return [classNames[cls] + ' ' + cls, triplet(historical), span(historical), triplet(recent),
          span(recent), row ? count(sum(row.g)) : '—'];
      }));
    }

    function renderAudit({ a, ev }) {
      const { group, stats } = a, curve = bd[a.meta.tier].classes[a.meta.cls];
      const current = $('methodCurrent'), info = group?.summary.calibration;
      const isNga = a.centroidMode === 'nga10k';
      setChildren(current, el('h3', '', `参照船核对 · ${shipText(a.meta)} · ${regionNames[state.region]}`));
      current.append(el('p', '', `${isNga ? '曲率取自' : '曲率及质心先验取自'} ${bdLabel(a.meta.tier)}。R(50) = ${fmtSign(curve.diagnostics.r50, 6)} pp。`));
      if (group) {
        const note = group.fallback ? ' · 回退原因 ' + group.fallback : isNga ? ' · 亚服 15.7–15.10 全局汇总代理' : '';
        current.append(el('p', '', `当前使用 ${modelLabel(a)}${note}。实际分档占比 ${info.target.map(v => pct(v * 100, 3)).join(' / ')}。`));
      }
      if (ev) current.append(el('p', '',
        `50% 线性预期 = 50 + α = ${pct(ev.linear50, 4)}。当前 R(W) = ${fmtSign(ev.resid, 5)} pp，λR(W) = ${fmtSign(ev.correction, 5)} pp。`));
      if (a.priorFallback.length) current.append(el('p', 'warn', '部分档位留一后没有其他舰船场次，该档先验采用账号胜率质心。'));
      const wins = j => stats?.w[j] === null && meta.preview ? stats.win_bounds[j].map(count).join('–') : count(stats?.w[j]);
      table('audit', ['分档', '场次', '胜场', meta.preview ? '分档胜率（预览）' : '原始胜率', '拟合所用胜率', '先验占比', '当前质心', '欧服质心', '倾斜质心', '残差均值 / pp'],
        fields.map((key, j) => [
          bandTitle[j] + ' · ' + meta.brackets[key], count(stats?.g[j]), wins(j),
          pct(a.raw[j], 4), pct(a.rates?.[j], 4), available(a) ? pct(a.priorShare[j] * 100, 2) : '—',
          pct(a.xs?.[j], 4), pct(group?.summary.centroids.eu12[j], 4), info?.mode === 'tilted' ? pct(group.summary.centroids.tilted[j], 4) : '—',
          curve.diagnostics.means[j]?.toExponential(2) ?? '—'
        ]));
    }

    function initMethods() {
      const { diagnostics: d, smoothing: sm } = meta;
      $('methodIntro').append(el('h3', '', '样本覆盖与对账'),
        el('p', '', `ShipTool · ${meta.st_window}（${meta.span} 个版本）。原始头部与解析场次按区服核对。有效范围为 ${tierName(meta.tiers[0])}–XI 级且可识别舰种的舰船，未达标船仍计入舰种基线。玩家记录跨服未去重，不能解释为独立人数。`));
      table('coverage', ['区服', '原始头部场次', '解析场次', '有效场次', '排除场次', '有效船数', '达标船数', '玩家记录'],
        Object.entries(regionNames).map(([k, name]) => {
          const c = meta.coverage[k];
          return [name, ...[c.header_games, c.parsed_games, c.valid_games, c.excluded_games,
            c.valid_ships, c.rank_eligible, c.player_records].map(count)];
        }));
      const notes = meta.preview ? [
        ['旧数据包预览', '当前页面未读取原始输入。胜场按两位小数胜率的可行整数区间，结合区服和舰种合计收窄。表中区间表示仍有多个可能胜场，模型暂用区间中点估计，先验也可能含估计值。排名与预测仅供预览。'],
        ['口径限制', brackets + '。旧包没有 P×A 权重，无法验证残差零均值或运行分服质心校准。旧包只保留高组指标，低、中组留空。缺失的解析场次与排除数留空。']
      ] : [
        ['数据与三档口径', `BiggusDickus_666 · ${meta.bd_window} 欧服 ${W25.length} 档胜率与活跃度。${brackets}。支持范围 ${rangeText(support)}，端点外不外推。`],
        ['质心与校准', `${meta.bd_window} 欧服经验代理使用 P×A（玩家数 × 活跃度）加权。基于欧服 ${W25.length} 档厚尾先验按 ${meta.version} 分服占比倾斜校准（非逐人实测）。按等级、舰种和区服以 exp(a·u + b·u²) 重加权，u = ${meta.tilt.u}。约束来自 ${meta.st_window} 的三档场次占比，档内分布仍属假设。校准 ${d.tilted_count} 组，退化回退 ${d.fallback_count} 组，最大质量误差 ${d.max_mass_error?.toExponential(2) ?? '—'}。另提供 NGA 48105351 一万场录像实测代理口径（${NGA10K_CENTROIDS.map(v => pct(v, 3)).join(' / ')}），该组为亚服 15.7–15.10 汇总样本，在 NGA 口径下统一应用于当前所选区服、全部等级与舰种（含潜艇），用于 1:1 对齐 NGA 强度图帖，不代表分舰种/分区服独立实测。`],
        ['回归与平滑', `每档用胜场和场次计算胜率。开启平滑后，先扣除本船胜场和场次，再将余下同级同舰种胜率作为 ${limits.priorN} 场先验。留一后分母为零时采用该档账号质心。三点等权最小二乘拟合，α 是 W = 50% 时线性胜率相对 50% 的差，β 是线性斜率。`],
        ['非线性曲率', `历史舰种胜率减去三档直线后，以 ${sm.normalization} 加权、非等距二阶差分惩罚（ρ = ${sm.rho}）平滑，并约束三档残差加权均值为零。${d.curve_count} 组最大绝对均值 ${d.max_residual_mean.toExponential(2)} pp。相邻实测等级间先插值胜率和权重，再求解。范围两端借用最近实测等级。零均值针对历史权重，倾斜仅改变回归质心。`],
        ['比较与归因', 'F(W) = 50 + α + β(W − 50) + λR(W)。散点图在不同曲率混合时使用 α*(W) = α + λR(W)。同级环境 H 为可用水面舰种复合基线等权均值，不含潜艇。以 C 表示舰种复合基线，依次拆解为 H(W) − W、C(50) − H(50)、C(W) − H(W) − [C(50) − H(50)]、F(W) − C(W)。这是模型内的描述性分解。'],
        ['解释限制', '历史曲率跨版本迁移具有不确定性。切换质心、平滑和曲率可以查看敏感度。排名只比较当前船池内的模型预期，采用未舍入值。个人数据按船保留在当前页面内存，刷新后清空。按胜率填写时，Wilson 区间按输入比例计算，精确战绩建议使用胜场模式。'],
        ['致谢与灵感来源', '感谢群友 sakuyasPAD 提供初版等强度线交互 HTML 原型；感谢 NGA 数据帖 tid=48204011 与 tid=48105351（ZiEL_youHer）提供等强度线思路与一万场录像三档代理值参考；底层数据来自 BiggusDickus_666（欧服 25 档）与 ShipTool（近三版本三服公开包），舰名映射参考 Simohara/potato-radar。']
      ];
      for (const [title, note] of notes) $('methodModel').append(el('h3', '', title), el('p', '', note));
      put('footer', `WoWS 胜率曲线实验室 · wows-winratecurve-lab　·　ShipTool ${meta.st_window}　·　BiggusDickus_666 ${meta.bd_window}　·　离线计算`);
    }

    function render(result) {
      hideTooltip();
      hideMenu();
      show('filterZone', state.scope === 'custom');
      segValue('regionTabs', state.region);
      for (const key of ['scope', 'zoom', 'yMode', 'band', 'eraTier', 'eraRegion']) segValue(key, state[key]);
      renderSettings(result);
      renderKPI(result);
      renderScatter(result);
      renderRanking(result);
      renderCurve(result);
      renderParts(result);
      renderPersonal(result);
      renderFactors(result);
      renderEra();
      renderAudit(result);
    }
    const unmount = () => {
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      frame = 0;
      for (const fn of cleanups) fn();
      cleanups.length = 0;
    };
    try {
      initMethods();
      initSettings();
      initPersonal();
      initScatter();
      initRanking();
      initControls();
    } catch (err) {
      unmount();
      throw err;
    }
    return { unmount };
  }

  // Optional IndexedDB persistence for user-imported datasets (gracefully degrades if unavailable).
  function openDatasetDB() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        const req = indexedDB.open('wows_curve_lab_v2', 1);
        req.onupgradeneeded = () => { req.result.createObjectStore('datasets'); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async function loadCachedDataset() {
    const db = await openDatasetDB();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction('datasets', 'readonly');
        const req = tx.objectStore('datasets').get('active');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  async function saveCachedDataset(payload) {
    const db = await openDatasetDB();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction('datasets', 'readwrite');
        tx.objectStore('datasets').put(payload, 'active');
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch { resolve(false); }
    });
  }
  async function clearCachedDataset() {
    const db = await openDatasetDB();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction('datasets', 'readwrite');
        tx.objectStore('datasets').delete('active');
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch { resolve(false); }
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      createEngine, initialState, searchIndex, searchShips, fmtSign, mount, NGA10K_CENTROIDS,
      validateBundle, parseBundleText, parseShipToolText, tiltCentroids, applyShipToolUpdate, serializeDataJs,
      roundRatioHalfUp
    };
  }
  if (typeof document !== 'undefined') {
    const finishLoading = () => {
      window.__WOWS_BOOTED__ = true;
      document.body?.classList?.remove('is-loading');
      const banner = document.getElementById('loadingBanner');
      if (banner) banner.hidden = true;
    };
    const showBootError = err => {
      finishLoading();
      const box = document.getElementById('loadError');
      if (box) {
        box.textContent = '数据加载失败。' + (err?.message || String(err));
        box.hidden = false;
      }
      console.error(err);
    };
    try {
      if (!window.WOWS_DATA) {
        throw new Error('数据文件未能完整加载（可能因网络中断或内置浏览器拦截），请刷新重试或点宿主 App 右上角菜单选择「在浏览器打开」。');
      }
      const builtin = validateBundle(window.WOWS_DATA);
      let activeApp = null, activeIsCustom = false;
      const boot = (bundle, sourceMeta = null) => {
        const dlg = document.getElementById('settings');
        const wasOpen = Boolean(dlg?.open);
        activeApp?.unmount();
        activeApp = null;
        activeIsCustom = Boolean(sourceMeta?.custom);
        try {
          activeApp = mount(bundle, {
            sourceMeta,
            onFirstRender: finishLoading,
            onRenderError(err) {
              if (activeIsCustom) {
                clearCachedDataset();
                boot(builtin, { custom: false, message: '本地缓存数据包渲染异常，已自动恢复默认内置数据。', warn: true });
                return;
              }
              showBootError(err);
            },
            async onUpdateData(nextBundle, nextMeta) {
              const valid = validateBundle(nextBundle);
              boot(valid, nextMeta);
              if (activeIsCustom) {
                const saved = await saveCachedDataset({ bundle: valid, meta: nextMeta });
                const msgEl = document.getElementById('dataMessage');
                if (msgEl && !msgEl.hidden) {
                  msgEl.textContent = (nextMeta?.message || '') + (saved ? '，已缓存到本地。' : '（本地缓存不可用，仅本次会话生效）。');
                }
              }
            },
            async onResetData() {
              const cleared = await clearCachedDataset();
              boot(builtin, {
                custom: false,
                message: cleared ? '已恢复内置默认数据并清空本地缓存。' : '已恢复内置默认数据（清空本地缓存未完成）。',
                warn: !cleared
              });
            }
          });
        } catch (err) {
          if (activeIsCustom) {
            clearCachedDataset();
            boot(builtin, { custom: false, message: '自定义数据包挂载失败（' + (err?.message || err) + '），已自动恢复默认内置数据。', warn: true });
            return;
          }
          throw err;
        }
        if (wasOpen && dlg && !dlg.open) {
          if (typeof dlg.showModal === 'function') dlg.showModal();
          else dlg.setAttribute('open', '');
        }
      };
      boot(builtin, null);
      loadCachedDataset().then(cached => {
        if (!cached?.bundle) return;
        try {
          const valid = validateBundle(cached.bundle);
          boot(valid, { ...(cached.meta || {}), custom: true });
        } catch {
          clearCachedDataset();
          if (!activeApp) boot(builtin, null);
        }
      });
      try {
        if (!window.__WOWS_STANDALONE__ && typeof navigator !== 'undefined' && 'serviceWorker' in navigator &&
            typeof location !== 'undefined' &&
            (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
          navigator.serviceWorker.register('./sw.js').catch(() => {});
        }
      } catch {}
    } catch (err) {
      showBootError(err);
    }
  }
})();
