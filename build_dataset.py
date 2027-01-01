"""Build the v2 offline bundle. The raw directory is input-only."""
import argparse
import csv
import json
import math
import re
from collections import Counter
from copy import deepcopy
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP, getcontext
from itertools import product
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
INPUT = ROOT.parent / "nga_posts" / "raw_data"
OUTPUT = ROOT / "data.js"
CLASSES = dict(AirCarrier="CV", Battleship="BB", Cruiser="CA", Destroyer="DD", Submarine="SS")
LABELS = dict(CV="航母", BB="战列", CA="巡洋", DD="驱逐", SS="潜艇")
SERVERS = dict(asia="亚服", eu="欧服", com="美服")
OBSERVED = (10, 8, 6)
TIERS = tuple(range(5, 12))
BINS = 25
LIMITS = dict(low=47.5, high=55.0, metricMin=10, rankMin=500, priorN=300, lowSlope=0.1)
BANDS = ("low", "mid", "high")
FACTORS = dict(frags="frags", **{"def": "def"}, dmg="damage", pot="pot",
               surv="surv", spot="spot", cap="cap")
F7_DECIMALS = dict(frags=4, **{"def": 3}, dmg=1, pot=1, surv=3, spot=1, cap=3)
F7_QUANT = {k: Decimal("1e-" + str(d)) for k, d in F7_DECIMALS.items()}
METRICS = (*FACTORS.values(), "wins")
FIELDS = ("players", "games", "xp", *METRICS)
BD_WINDOW = "12.3–12.8"
RHO = 0.45  # Applied with P*A normalized to unit mean, W measured in pp.
ZERO_TOL, MASS_TOL = 1e-8, 1e-7
getcontext().prec = 48


def require(condition, message):
    """Keep contract checks active even under python -O."""
    if not condition:
        raise AssertionError(message)


def csv_number(text, source):
    try:
        x = Decimal(text.strip())
    except InvalidOperation as exc:
        raise ValueError(f"{source}: invalid numeric field {text!r}") from exc
    require(x.is_finite() and x >= 0 and math.isfinite(float(x)), f"{source}: bad number {x}")
    return x


def integer(v, where):
    n = int(v)
    require(v == n and 0 <= n <= 2**53 - 1, f"{where}: invalid integer {v}")
    return n


def read_block(rows, start, col, metric, name):
    block = rows[start:start + BINS]
    require(len(block) == BINS, f"{name}: expected {BINS} bins")
    result = []
    for line, row in enumerate(block, start + 1):
        context = f"{name} line {line}"
        values = [csv_number(x, context) for x in row[col:col + 3 + len(LABELS)]]
        require(len(values) == 3 + len(LABELS), f"{context}: missing class")
        idx, p, wr, *data = values
        require(wr <= 1, f"{context}: account win rate outside [0,1]")
        if metric in ("wins", "surv"):
            require(max(data) <= 1, f"{context}: invalid {metric} rate")
            data = [v * 100 for v in data]
        result.append(dict(bin=integer(idx, context), players=integer(p, context),
                           wr=float(wr * 100), **dict(zip(LABELS, map(float, data)))))
    for k in ("bin", "wr"):
        require(all(a[k] < b[k] for a, b in zip(result, result[1:])),
                f"{name}: {k} is not strictly increasing")
    end = start + BINS
    if end < len(rows) and len(rows[end]) > col:
        require(not re.fullmatch(r"\d+", rows[end][col].strip()), f"{name}: extra bin")
    return result


def read_csv(path):
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.reader(f))


def parse_bd(rows, activity):
    sections = {}
    for i, row in enumerate(rows):
        if not row:
            continue
        match = re.fullmatch(r"Tier 10 (\w+):", row[0].strip())
        if not match or match[1] not in METRICS:
            continue
        key = match[1]
        require(key not in sections, f"duplicate BD metric {key}")
        columns = [j for j, cell in enumerate(rows[i + 2]) if cell.strip() == "#"]
        require(len(columns) == len(OBSERVED), f"{key}: expected three tier blocks")
        sections[key] = {t: read_block(rows, i + 3, col, key, f"{key} T{t}")
                         for t, col in zip(OBSERVED, columns)}
    require(set(sections) == set(METRICS), f"BD metrics missing {set(METRICS)-set(sections)}")
    act = {}
    for i, row in enumerate(activity):
        if not row:
            continue
        m = re.search(r"Tier (10|8|6) average", row[0])
        if m:
            tier = int(m[1])
            require(tier not in act, f"duplicate activity T{tier}")
            act[tier] = read_block(activity, i + 3, 0, "activity", f"activity T{tier}")
    require(set(act) == set(OBSERVED), "missing player activity tier")
    canonical = sections["wins"][10]
    indices = [r["bin"] for r in canonical]
    for key, levels in {**sections, "activity": act}.items():
        for t, block in levels.items():
            require([r["bin"] for r in block] == indices, f"{key} T{t}: bin mismatch")
    xs = np.array([r["wr"] for r in canonical])
    require(xs[0] < 50 < xs[-1] and all(m.any() for m in masks(xs)), "invalid W support")
    return xs, sections["wins"], act


def masks(xs):
    low, high = LIMITS["low"], LIMITS["high"]
    return np.array([xs < low, (xs >= low) & (xs < high), xs >= high])


def difference2(xs):
    """Second derivative on a non-uniform grid, with no endpoint extrapolation."""
    h = np.diff(xs)
    require(np.all(h > 0), "W nodes must strictly increase")
    d2 = np.zeros((len(xs) - 2, len(xs)))
    for i, (left, right) in enumerate(zip(h, h[1:])):
        d2[i, i:i + 3] = (2 / (left + right)) * np.array(
            [1 / left, -1 / left - 1 / right, 1 / right])
    return d2


def curvature(xs, rates, weights, label):
    """Solve the equality-constrained weighted least-squares problem via KKT."""
    require(len(xs) == len(rates) == len(weights) == BINS, f"{label}: expected 25 bins")
    require(np.all(np.isfinite(weights)) and np.all(weights >= 0), f"{label}: invalid P*A")
    grouped = masks(xs) * weights
    mass = grouped.sum(axis=1)
    require(np.all(mass > 0), f"{label}: missing prior bracket")
    M = grouped / mass[:, None]
    centroids, wr3 = M @ xs, M @ rates
    X3 = np.column_stack((np.ones(3), centroids - 50))
    alpha, beta = np.linalg.lstsq(X3, wr3 - 50, rcond=None)[0]
    raw = rates - (50 + alpha + beta * (xs - 50))
    d2 = difference2(xs)
    w = weights / weights.mean()
    Q = np.diag(w) + RHO * (d2.T @ d2)
    kkt = np.block([[Q, M.T], [M, np.zeros((3, 3))]])
    sol = np.linalg.solve(kkt, np.r_[w * raw, np.zeros(3)])
    R, mu = sol[:-3], sol[-3:]
    means = M @ R
    require(np.max(np.abs(means)) < ZERO_TOL, f"{label}: curvature means {means}")
    require(np.max(np.abs(Q @ R + M.T @ mu - w * raw)) < ZERO_TOL, f"{label}: KKT error")
    return dict(centroids=centroids.tolist(), weights=weights.tolist(), wr=rates.tolist(),
                wr3=wr3.tolist(), resid=R.tolist(),
                diagnostics=dict(means=means.tolist(), r50=float(np.interp(50, xs, R))))


def make_curves(xs, wins, activity):
    inputs, out = {}, {}
    for t in OBSERVED:
        inputs[t] = {}
        for cls in LABELS:
            rates = np.array([r[cls] for r in wins[t]], dtype=float)
            pa = np.array([r["players"] * r[cls] for r in activity[t]], dtype=float)
            inputs[t][cls] = rates, pa
    for tier, source in ((6, [6]), (8, [8]), (10, [10]), (7, [6, 8]), (9, [8, 10])):
        # Interpolate inputs, then constrain under this tier's own P*A.
        kind = "observed" if len(source) == 1 else "interpolated"
        classes = {}
        for cls in LABELS:
            rates, weights = np.mean([inputs[t][cls] for t in source], axis=0)
            classes[cls] = curvature(xs, rates, weights, f"T{tier} {cls}")
        out[str(tier)] = dict(curvature_source=kind, centroid_source=kind,
                              source_tiers=source, classes=classes)
    for tier, src in ((5, 6), (11, 10)):
        level = deepcopy(out[str(src)])
        level.update(curvature_source="borrowed", centroid_source="borrowed", source_tiers=[src])
        out[str(tier)] = level
    return out


def tilt(xs, curve, games, label):
    """Fit two log mass ratios. Their Jacobian is a difference of group moments."""
    pa = np.asarray(curve["weights"], dtype=float)
    idx = masks(xs)
    prior = pa / pa.sum()
    target = np.asarray(games, dtype=float) / sum(games) if sum(games) else np.zeros(3)

    def fallback(reason):
        original = curve["centroids"]
        return dict(eu12=original, tilted=original.copy()), dict(
            mode="eu12", reason=reason, target=target.tolist(), achieved=(idx @ prior).tolist(),
            coefficients=None, max_error=None)

    if np.any(target <= 0):
        return fallback("分服场次存在空档")
    if np.any(idx @ prior <= 0):
        return fallback("经验先验存在空档")
    u = (xs - 50.0) / 10.0
    features = np.column_stack([u, u * u])
    logw = np.full_like(pa, -np.inf)
    positive = pa > 0
    logw[positive] = np.log(prior[positive])
    log_target = np.log(target[[0, 2]]) - np.log(target[1])

    def evaluate(theta):
        logs = logw + features @ theta
        # Group-wise log-sum-exp remains finite for strongly tilted tails.
        masked = np.where(idx, logs, -np.inf)
        scale = masked.max(axis=1)
        vals = np.exp(masked - scale[:, None])
        sums = vals.sum(axis=1)
        conditional = vals / sums[:, None]
        log_mass = scale + np.log(sums)
        moments = conditional @ features
        f = log_mass[[0, 2]] - log_mass[1] - log_target
        jac = moments[[0, 2]] - moments[1]
        mass = np.exp(log_mass - log_mass.max())
        return f, jac, mass / mass.sum(), conditional @ xs

    ab = np.zeros(2)
    for _ in range(80):
        f, jac, achieved, coords = evaluate(ab)
        error = float(np.max(np.abs(achieved - target)))
        if error < 1e-12:
            break
        if not np.all(np.isfinite(jac)) or np.linalg.cond(jac) > 1e13:
            return fallback("倾斜矩退化")
        step = np.linalg.solve(jac, f)
        for backtrack in range(40):
            trial = ab - step * (0.5 ** backtrack)
            f_trial = evaluate(trial)[0]
            if np.linalg.norm(f_trial) < np.linalg.norm(f):
                ab = trial
                break
        else:
            break
    _, _, achieved, coords = evaluate(ab)
    error = float(np.max(np.abs(achieved - target)))
    require(error < MASS_TOL, f"{label}: calibration failed {error}")
    require(np.all(np.diff(coords) > 0), f"{label}: invalid tilted centroids")
    return dict(eu12=curve["centroids"], tilted=coords.tolist()), dict(
        mode="tilted", reason=None, target=target.tolist(), achieved=achieved.tolist(),
        coefficients=ab.tolist(), max_error=error)


# ShipTool's compact JS is data, never evaluated. Validate the whole contents
# of every bracket, including signed, hex and scientific-notation literals.
NUMBER = r"[-+]?(?:0[xX][a-fA-F0-9]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)"
SHIP = re.compile(
    r"\{\s*name:\s*`((?:\\.|[^`\\])*)`,\s*id:\s*(" + NUMBER + r"),\s*index:\s*`([^`]*)`,"
    r"\s*tier:\s*(" + NUMBER + r"),\s*brackets:\s*\[([^\]]*)\]\s*\}")
BRACKET = re.compile(r"\{([^{}]*)\}")
PAIR = re.compile(r"(\w+)\s*:\s*(" + NUMBER + r")")
COUNT_FIELDS = ("games", "wins", "surv")


def number(text, where):
    require(re.fullmatch(NUMBER, text), f"{where}: invalid numeric literal {text}")
    v = Decimal(int(text, 16)) if "x" in text.lower() else Decimal(text)
    require(v.is_finite() and v >= 0 and math.isfinite(float(v)), f"{where}: bad number {v}")
    return v


def check_counts(row, where):
    require(row["wins"] <= row["games"] and row["surv"] <= row["games"],
            f"{where}: wins/survival exceed games")


def read_bracket(body, where):
    row = {}
    for part in body.strip().rstrip(",").split(",") if body.strip() else ():
        m = PAIR.fullmatch(part.strip())
        require(m and m[1] not in row, f"{where}: malformed or duplicate field {part!r}")
        row[m[1]] = number(m[2], f"{where} {m[1]}")
    # An empty object is allowed only as an entirely empty sub-bracket.
    if row:
        require(all(k in row for k in FIELDS), f"{where}: missing {set(FIELDS)-set(row)}")
    else:
        row = dict.fromkeys(FIELDS, Decimal(0))
    check_counts(row, where)
    return row


def add_rows(rows):
    return {k: sum(row[k] for row in rows) for k in FIELDS}


def combine(brackets):
    return [add_rows(group) for group in zip(*brackets)]


def parse_shiptool(text, region):
    header = text.split("[", 1)[0]

    def field(name, quoted):
        pattern = r"(?:\bvar\s+|,\s*)" + name + r"\s*=\s*"
        match = re.search(pattern + (r"`([^`]+)`" if quoted else f"({NUMBER})(?=\\s*,)"), header)
        require(match, f"{region}: missing header {name}")
        return match[1] if quoted else integer(number(match[1], region), name)

    version, reg, span = (field(k, True) for k in "etn")
    require(reg.lower() == region, f"{region}: header region is {reg}")
    total, records = field("i", False), field("r", False)
    ships = {}
    for m in SHIP.finditer(text):
        name, id_s, index, tier_s, body = m.groups()
        sid = str(integer(number(id_s, region), "ship ID"))
        label = f"{region} {sid} {name}"
        require(sid not in ships, f"{label}: duplicate ID")
        tier = integer(number(tier_s, label), "tier")
        parts = BRACKET.findall(body)
        require(len(parts) == 9 and re.fullmatch(r"[\s,]*", BRACKET.sub("", body)),
                f"{label}: expected nine sub-brackets")
        sub = [read_bracket(b, f"{label} bracket {j+1}") for j, b in enumerate(parts)]
        b3 = [add_rows(sub[j:j + 3]) for j in (0, 3, 6)]
        for row in b3:
            check_counts(row, label)
            for key in COUNT_FIELDS:
                row[key] = integer(row[key], f"{label} {key}")
        ships[sid] = dict(name=name.replace(r"\`", "`"), tier=tier, index=index, brackets=b3)
    count = len(re.findall(r"\bbrackets\s*:", text))
    require(count == len(ships) > 0, f"{region}: parsed {len(ships)}/{count} ships")
    return dict(version=version, span=span, games=total, player_records=records, ships=ships)


def merge_servers(sources):
    versions = {r["version"] for r in sources.values()}
    spans = {r["span"] for r in sources.values()}
    require(len(versions) == len(spans) == 1, f"ShipTool version mismatch {versions} / {spans}")
    merged = {}
    for source in sources.values():
        for sid, ship in source["ships"].items():
            if sid not in merged:
                merged[sid] = deepcopy(ship)
            else:
                dest = merged[sid]
                require((ship["tier"], ship["index"]) == (dest["tier"], dest["index"]),
                        f"{sid}: conflicting tier/index")
                dest["brackets"] = combine([dest["brackets"], ship["brackets"]])
    return dict(version=next(iter(versions)), span=next(iter(spans)), ships=merged,
                games=sum(v["games"] for v in sources.values()),
                player_records=sum(v["player_records"] for v in sources.values()))


def make_catalog(ships, names):
    catalog, excluded = {}, {}
    for sid, s in ships.items():
        m = names.get(sid)
        if s["tier"] not in TIERS:
            excluded[sid] = "outside_tier"
        elif not m:
            excluded[sid] = "unknown_id"
        elif m.get("type") not in CLASSES:
            excluded[sid] = "unknown_class"
        else:
            require(int(m.get("tier", s["tier"])) == s["tier"], f"{sid}: inconsistent tier")
            catalog[sid] = dict(id=sid, en=s["name"], tier=s["tier"], cls=CLASSES[m["type"]],
                                zh=m.get("name_zh-cn") or m.get("name_zh-tw") or s["name"])
    return catalog, excluded


def compact(brackets):
    games = [b["games"] for b in brackets]
    wins = [b["wins"] for b in brackets]
    f7 = dict(g=games.copy())
    for key, row in zip(BANDS, brackets):
        n = row["games"]
        if n < LIMITS["metricMin"]:
            f7[key] = None
        else:
            item = {}
            for k, field in FACTORS.items():
                val = Decimal(row[field]) * (100 if k == "surv" else 1) / n
                item[k] = float(val.quantize(F7_QUANT[k], rounding=ROUND_HALF_UP))
            f7[key] = item
    return dict(g=games, w=wins, f7=f7)


def build_region(name, raw, catalog, excluded, xs, curves):
    groups, ships, class_summary = {}, {}, {}
    parsed, rejected = Counter(), Counter()
    for sid, ship in raw["ships"].items():
        br = ship["brackets"]
        for field in COUNT_FIELDS:
            parsed[field] += sum(b[field] for b in br)
        if sid in excluded:
            rejected[excluded[sid]] += sum(b["games"] for b in br)
            continue
        m = catalog[sid]
        if not any(b["games"] for b in br):
            rejected["no_games"] += 0
            continue
        ships[sid] = compact(br)
        groups.setdefault((m["tier"], m["cls"]), []).append(br)
    for (tier, cls), rows in sorted(groups.items()):
        key = f"{tier}_{cls}"
        item = compact(combine(rows))
        curve = curves[str(tier)]["classes"][cls]
        coords, info = tilt(xs, curve, item["g"], f"{name} {key}")
        item.update(centroids=coords, calibration=info)
        class_summary[key] = item
    for k in ("g", "w"):
        for j in range(3):
            require(sum(v[k][j] for v in ships.values()) == sum(v[k][j] for v in class_summary.values()),
                    f"{name} ship/class conservation {k} bracket {j}")
    valid_games = sum(sum(v["g"]) for v in ships.values())
    excluded_games = sum(rejected.values())
    require(valid_games + excluded_games == parsed["games"], f"{name}: coverage mismatch")
    require(parsed["games"] == raw["games"],
            f"{name}: parsed {parsed['games']} vs header {raw['games']}")
    eligible = sum(min(v["g"]) >= LIMITS["rankMin"] for v in ships.values())
    coverage = dict(header_games=raw["games"], parsed_games=parsed["games"],
                    parsed_wins=parsed["wins"], parsed_surv=parsed["surv"],
                    valid_games=valid_games, excluded_games=excluded_games,
                    excluded_by_reason=dict(rejected), parsed_ships=len(raw["ships"]),
                    valid_ships=len(ships), excluded_ships=len(raw["ships"]) - len(ships),
                    rank_eligible=eligible, player_records=raw["player_records"])
    return dict(version=raw["version"], span=raw["span"], games=raw["games"],
                player_records=raw["player_records"], ships=ships, classes=class_summary), coverage


def make_bundle(xs, wins, act, names, raw):
    curves = make_curves(xs, wins, act)
    merged = merge_servers(raw)
    catalog, excluded = make_catalog(merged["ships"], names)
    regions, coverage = {}, {}
    for name, source in {"all": merged, **raw}.items():
        regions[name], coverage[name] = build_region(name, source, catalog, excluded, xs, curves)
    for field in ("header_games", "parsed_games", "valid_games", "excluded_games",
                  "parsed_wins", "parsed_surv", "player_records"):
        require(coverage["all"][field] == sum(coverage[r][field] for r in SERVERS),
                f"server coverage mismatch {field}")
    for sid, ship in regions["all"]["ships"].items():
        parts = [regions[r]["ships"][sid] for r in SERVERS if sid in regions[r]["ships"]]
        for key in ("g", "w"):
            require(ship[key] == list(map(sum, zip(*(p[key] for p in parts)))),
                    f"server totals mismatch {key} {sid}")
    level_info = [v["diagnostics"] for t in curves.values() for v in t["classes"].values()]
    calibration = [c["calibration"] for r in regions.values() for c in r["classes"].values()]
    errors = [v["max_error"] for v in calibration if v["mode"] == "tilted"]
    diagnostics = dict(curve_count=len(level_info), tilted_count=len(errors),
                       fallback_count=len(calibration) - len(errors),
                       max_residual_mean=max(abs(x) for v in level_info for x in v["means"]),
                       max_mass_error=max(errors, default=None))
    meta = make_meta(xs, merged["version"], merged["span"], coverage, diagnostics)
    return dict(meta=meta, bd=curves, catalog=catalog, regions=regions)


def make_meta(xs, version, span, coverage, diagnostics):
    prefix, patch = version.rsplit(".", 1)
    first = int(patch) - int(span) + 1
    window = f"{prefix}.{first}–{version}" if first >= 0 else f"截至 {version} 的 {span} 个版本"
    return dict(
        schema=2, version=version, span=span, st_window=window, bd_window=BD_WINDOW,
        W25=xs.tolist(), support=[float(xs[0]), float(xs[-1])],
        tiers=list(TIERS), observed=list(OBSERVED), class_labels=LABELS,
        surface=["CV", "BB", "CA", "DD"], region_labels=dict(all="三服合并", **SERVERS),
        coverage=coverage, thresholds=LIMITS, diagnostics=diagnostics,
        smoothing=dict(rho=RHO, normalization="P×A 归一至均值 1", zero_tol=ZERO_TOL),
        tilt=dict(u="(W−50)/10", mass_tol=MASS_TOL),
        brackets=dict(low=f"W < {LIMITS['low']:.1f}%",
                      mid=f"{LIMITS['low']:.1f}% ≤ W < {LIMITS['high']:.1f}%",
                      high=f"W ≥ {LIMITS['high']:.1f}%"),
        factor_r=dict(frags=0.890, **{"def": 0.877}, dmg=0.529, pot=0.414, surv=0.414,
                      spot=0.170, cap=0.046,
                      method="沿用原项目高分段去趋势相关系数，未在本次分服样本重估。仅作历史关联参考，不代表因果关系。"))


class LegacyCentroids:
    """Outer bounds on the unrounded v1 centroid errors, for preview recovery.

    The v1 raw fit used printed rates. Its EB fit used integer wins and a
    printed class rate. Both used the same unrounded x across all servers.
    Keep the intercept constraint on mean(dx) and the slope constraints on
    (dx_L-dx_M, dx_H-dx_M). Ignoring their dependence only widens the set.
    """
    def __init__(self, x, interpolated):
        self.mean = sum(x) / 3 - 50
        self.z = [v - 50 - self.mean for v in x]
        self.var = sum(v*v for v in self.z)
        # The two interpolated centroids were already rounded before v1 OLS.
        self.eps = 1e-8 if interpolated else 0.00050001
        self.mu = [-self.eps, self.eps]
        e = 2 * self.eps
        self.poly = [(-e, -e), (0, -e), (e, 0), (e, e), (0, e), (-e, 0)]

    @staticmethod
    def clip(poly, a, b, limit):
        result = []
        for (x, y), (u, v) in zip(poly, poly[1:] + poly[:1]):
            p, q = a*x + b*y - limit, a*u + b*v - limit
            if p <= 0:
                result.append((x, y))
            if p * q < 0:
                t = p / (p-q)
                result.append((x + (u-x)*t, y + (v-y)*t))
        return result

    def compatible(self, rates, fit, commit=False):
        a, b = fit
        y = sum(rates) / 3
        dy = [v-y for v in rates]
        z, e = self.z, self.eps
        # ybar - 50 = alpha + beta * (xbar - 50)
        error = 0.00050001 + 0.000050001 * (abs(self.mean) + e)
        target = y - 50 - a - b*self.mean
        ends = [b*v for v in self.mu]
        if min(ends) > target + error or max(ends) < target - error:
            return False
        # Expand cov(x+dx,y) - b*var(x+dx) around the displayed x. Enclose
        # the quadratic remainder by |b|*3e² plus the slope rounding error.
        center = b*self.var - sum(t*d for t, d in zip(z, dy))
        l, _, h = [d - 2*b*t for t, d in zip(z, dy)]
        var_max = self.var + 2*e*sum(map(abs, z)) + 3*e*e
        width = 0.000050001 * var_max + abs(b)*3*e*e
        values = [l*u + h*v for u, v in self.poly]
        if min(values) > center + width or max(values) < center - width:
            return False
        if commit:
            if b:
                ends = [(target + delta) / b for delta in (-error, error)]
                self.mu = [max(self.mu[0], min(ends)), min(self.mu[1], max(ends))]
            poly = self.clip(self.poly, l, h, center + width)
            self.poly = self.clip(poly, -l, -h, width - center)
            require(self.poly and self.mu[0] <= self.mu[1], "inconsistent v1 centroid constraints")
        return True



def preview_bundle(old=None):
    """Explicit v1 recovery only. Never invoked as a fallback for raw-data errors.

    A rate printed to .01 pp constrains the numerator to an integer interval.
    Intersect that interval with sums across servers and ships. Keep both ends
    inclusive at rounding ties. An unresolved numerator MUST stay null.
    """
    if old is None:
        text = OUTPUT.read_text(encoding="utf-8").strip()
        prefix = "window.WOWS_DATA = "
        require(text.startswith(prefix) and text.endswith(";"), "expected an existing offline bundle")
        old = json.loads(text[len(prefix):-1])
    if old["meta"].get("preview"):
        return old
    require("schema" not in old["meta"], "refusing to downgrade v2")
    xs = np.asarray(old["meta"]["W25"])
    require(len(xs) == BINS and np.all(np.diff(xs) > 0), "invalid legacy W grid")
    catalog, regions, coverage, curves = old["catalog"], {}, {}, {}
    for tier in TIERS:
        source = [tier] if tier in OBSERVED else {5: [6], 7: [6, 8], 9: [8, 10], 11: [10]}[tier]
        kind = "observed" if tier in OBSERVED else "borrowed" if len(source) == 1 else "interpolated"
        classes = {}
        for cls, c in old["bd"][str(tier)]["classes"].items():
            item = {k: c[k] for k in ("centroids", "wr", "wr3", "resid")}
            item["diagnostics"] = dict(means=[None] * 3, r50=float(np.interp(50, xs, item["resid"])))
            classes[cls] = item
        curves[str(tier)] = dict(curvature_source=kind, centroid_source=kind,
                                 source_tiers=source, classes=classes)

    def bounds(n, rate):
        if n == 0:
            return [0, 0]
        hundredths = integer(Decimal(str(rate)) * 100, "legacy rate")
        lo = max(0, ((2 * hundredths - 1) * n + 19999) // 20000)
        hi = min(n, (2 * hundredths + 1) * n // 20000)
        require(lo <= hi, f"inconsistent legacy rate {rate}/{n}")
        return [lo, hi]

    def entry(g, rates, high):
        # Never recycle the v1 high-group substitute for groups with <10 games.
        if g[2] < LIMITS["metricMin"]:
            high = None
        elif isinstance(high, list):
            high = dict(zip(("dmg", "frags", "def", "pot", "surv", "spot", "cap"), high, strict=True))
        else:
            high = {k: high[k] for k in FACTORS}
        return dict(g=g, legacy_rates=rates, win_bounds=[bounds(n, r) for n, r in zip(g, rates)],
                    f7=dict(g=g, low=None, mid=None, high=high))

    constraints = []
    for region, src in old["regions"].items():
        ships = {sid: entry(s["g"], s["w"], s["f7"]) for sid, s in src["ships"].items()}
        groups = {}
        for key, summary in src["classes"].items():
            t, cls = key.split("_")
            c = entry(summary["games"], summary["wr"], summary["hi7"])
            coords = curves[t]["classes"][cls]["centroids"]
            c["centroids"] = dict(eu12=coords, tilted=None)
            c["calibration"] = dict(mode="eu12", reason="旧包没有 P×A", target=[n / sum(c["g"]) for n in c["g"]])
            groups[key] = c
            constraints.append((c, [row for sid, row in ships.items()
                                    if str(catalog[sid]["tier"]) == t and catalog[sid]["cls"] == cls]))
        regions[region] = dict(games=src["games"], version=src["version"], span=src["span"],
                               player_records=src["players"], ships=ships, classes=groups)
        coverage[region] = dict(header_games=src["games"], player_records=src["players"],
                                valid_ships=len(ships), rank_eligible=sum(min(s["g"]) >= LIMITS["rankMin"]
                                                                      for s in ships.values()),
                                valid_games=sum(sum(c["g"]) for c in groups.values()),
                                parsed_games=None, excluded_games=None)
    for section in ("ships", "classes"):
        for key, total in regions["all"][section].items():
            constraints.append((total, [regions[r][section][key] for r in SERVERS if key in regions[r][section]]))

    def narrow(box, lo, hi):
        new = [max(box[0], lo), min(box[1], hi)]
        require(new[0] <= new[1], "inconsistent legacy win counts")
        changed = new != box
        box[:] = new
        return changed

    prior_models, candidates = {}, []
    for region, src in old["regions"].items():
        for sid, original in src["ships"].items():
            tier, cls = catalog[sid]["tier"], catalog[sid]["cls"]
            k = f"{tier}_{cls}"
            source = {11: 10, 5: 6}.get(tier, tier)
            ref = (source, cls)
            if ref not in prior_models:
                coords = curves[str(source)]["classes"][cls]["centroids"]
                prior_models[ref] = LegacyCentroids(coords, tier in (7, 9))
            model = prior_models[ref]
            s = regions[region]["ships"][sid]
            if original["ab"][0] is not None:
                require(model.compatible(original["w"], original["ab"], True),
                        f"{sid}: incompatible v1 raw fit")
            candidates.append((s, model, src["classes"][k]["wr"], original["eb"]))

    changed = True
    while changed:
        changed = False
        for total, children in constraints:
            for j in range(3):
                rest = total["g"][j] - sum(s["g"][j] for s in children)
                require(rest >= 0, "inconsistent legacy games")
                boxes = [s["win_bounds"][j] for s in children]
                lo, hi = sum(b[0] for b in boxes), rest + sum(b[1] for b in boxes)
                parent = total["win_bounds"][j]
                changed |= narrow(parent, lo, hi)
                for b in boxes:
                    changed |= narrow(b, parent[0] - (hi - b[1]), parent[1] - (lo - b[0]))
        pending = []
        for row, model, rate, old_eb in candidates:
            feasible = []
            for wins in product(*(range(lo, hi + 1) for lo, hi in row["win_bounds"])):
                # Reproduce only the v1 rounding constraint. Never use these
                # old coefficients to predict a v2 rate.
                y = [100 * (v + 300 * (r / 100)) / (n + 300)
                     for v, r, n in zip(wins, rate, row["g"])]
                if model.compatible(y, old_eb):
                    feasible.append((wins, y))
            require(feasible, "no integer numerator consistent with v1")
            for j, box in enumerate(row["win_bounds"]):
                values = [w[j] for w, _ in feasible]
                changed |= narrow(box, min(values), max(values))
            if len(feasible) == 1:
                require(model.compatible(feasible[0][1], old_eb, True), "v1 fit contradiction")
                changed = True
            else:
                pending.append((row, model, rate, old_eb))
        candidates = pending
    for key, region in regions.items():
        for s in [*region["classes"].values(), *region["ships"].values()]:
            s["w"] = [lo if lo == hi else None for lo, hi in s["win_bounds"]]
        coverage[key]["resolved_ships"] = sum(None not in s["w"] for s in region["ships"].values())
    meta = make_meta(xs, regions["all"]["version"], regions["all"]["span"], coverage, {})
    meta.update(schema="v1-preview", preview=True, recovery="count_bounds_and_v1_ols")
    return dict(meta=meta, bd=curves, catalog=catalog, regions=regions)



def from_raw():
    xs, wins, act = parse_bd(read_csv(INPUT / "6month_data.csv"), read_csv(INPUT / "player_activity.csv"))
    names = json.loads((INPUT / "ships.json").read_text(encoding="utf-8-sig"))["ships"]
    raw = {r: parse_shiptool((INPUT / f"stats-{r}-3.js").read_text(encoding="utf-8-sig"), r)
           for r in SERVERS}
    return make_bundle(xs, wins, act, names, raw)


def build():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-only", action="store_true",
                        help="Prepare a marked, incomplete preview from an existing v1 data.js only.")
    args = parser.parse_args()
    write_bundle(preview_bundle() if args.bundle_only else from_raw())


def write_bundle(bundle):
    # Validate and serialize entirely in memory before replacing the only output.
    payload = json.dumps(bundle, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    text = f"window.WOWS_DATA = {payload};\n"
    OUTPUT.write_text(text, encoding="utf-8", newline="\n")
    require(OUTPUT.read_text(encoding="utf-8") == text, "data.js write verification failed")
    meta = bundle["meta"]
    if meta.get("preview"):
        print("PREVIEW ONLY | No raw inputs read. KKT, calibration and original counts are unverified.")
        for name, c in meta["coverage"].items():
            print(f"{name:5s} {c['resolved_ships']} / {c['valid_ships']} ships with unique win counts")
        return
    print(f"v2 {meta['st_window']} | {len(bundle['catalog'])} catalog ships | {OUTPUT.stat().st_size:,} bytes")
    print("region   header      parsed       valid    excluded    ships  eligible")
    for name, c in meta["coverage"].items():
        print(f"{name:5s} {c['header_games']:11,d} {c['parsed_games']:11,d} {c['valid_games']:11,d}"
              f" {c['excluded_games']:10,d} {c['valid_ships']:8,d} {c['rank_eligible']:8,d}")
    print(f"PASS coverage, contracts, KKT and centroid calibration: {meta['diagnostics']}")


if __name__ == "__main__":
    build()
