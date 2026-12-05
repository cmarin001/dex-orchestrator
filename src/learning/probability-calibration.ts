export type ResolvedProbability = {
  id: string;
  predictedAt: number;
  resolvedAt: number;
  probability: number;
  positive: boolean;
  modeledNetBps: number;
};

type Method = "raw" | "logistic" | "beta" | "isotonic";
type Mapping = (p: number) => number;
type Block = { upper: number; n: number; positives: number };

const epsilon = 1e-6;
const clamp = (p: number) => Math.max(epsilon, Math.min(1 - epsilon, p));
const sigmoid = (z: number) => z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));

function parametric(rows: readonly ResolvedProbability[], method: "logistic" | "beta") {
  const features = (p: number) => {
    const logP = Math.log(clamp(p));
    const logComplement = -Math.log1p(-clamp(p));
    return method === "beta" ? [1, logP, logComplement] : [1, logP + logComplement];
  };
  const identity = method === "beta" ? [0, 1, 1] : [0, 1];
  const data = rows.map(row => ({ x: features(row.probability), y: Number(row.positive) }));
  const dot = (a: number[], b: number[]) => a.reduce((sum, value, j) => sum + value * b[j]!, 0);
  // Shrink sparse fits toward the identity map. Nonnegative slopes preserve score order.
  const penalty = 0.01;
  const objective = (w: number[]) => data.reduce((sum, { x, y }) => {
    const z = dot(w, x);
    return sum + Math.max(z, 0) + Math.log1p(Math.exp(-Math.abs(z))) - y * z;
  }, 0) / data.length + penalty / 2 * w.reduce((sum, v, j) => sum + (v - identity[j]!) ** 2, 0);
  const maxSquaredNorm = data.reduce((max, { x }) => Math.max(max, dot(x, x)), 0);
  const step = 1 / (maxSquaredNorm / 4 + penalty);
  let weights = identity;
  let current = objective(weights);
  let converged = false;
  for (let i = 0; i < 2000; i++) {
    const gradient = weights.map((w, j) => penalty * (w - identity[j]!));
    for (const { x, y } of data) {
      const residual = (sigmoid(dot(weights, x)) - y) / data.length;
      for (let j = 0; j < x.length; j++) gradient[j] = gradient[j]! + residual * x[j]!;
    }
    const next = weights.map((w, j) => j === 0 ? w - step * gradient[j]! : Math.max(0, w - step * gradient[j]!));
    const loss = objective(next);
    weights = next;
    if (Math.abs(current - loss) < 1e-10) {
      converged = true;
      break;
    }
    current = loss;
  }
  return { apply: (p: number) => sigmoid(dot(weights, features(p))), weights, converged };
}

function isotonic(rows: readonly ResolvedProbability[]) {
  const grouped = new Map<number, Block>();
  for (const row of rows) {
    const point = grouped.get(row.probability) ?? { upper: row.probability, n: 0, positives: 0 };
    point.n++;
    point.positives += Number(row.positive);
    grouped.set(row.probability, point);
  }
  const blocks: Block[] = [];
  const mean = (block: { n: number; positives: number }) => block.positives / block.n;
  for (const point of [...grouped.values()].sort((a, b) => a.upper - b.upper)) {
    blocks.push(point);
    while (blocks.length > 1 && mean(blocks.at(-2)!) > mean(blocks.at(-1)!)) {
      const right = blocks.pop()!;
      const left = blocks.pop()!;
      blocks.push({ upper: right.upper, n: left.n + right.n, positives: left.positives + right.positives });
    }
  }
  const apply = (p: number) => {
    let lo = 0;
    let hi = blocks.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (p <= blocks[mid]!.upper) hi = mid;
      else lo = mid + 1;
    }
    return mean(blocks[lo]!);
  };
  return { apply, blocks };
}

function wilson(positive: number, count: number) {
  if (!count) return null;
  const p = positive / count;
  const z = 1.96;
  const divisor = 1 + z * z / count;
  const center = (p + z * z / (2 * count)) / divisor;
  const radius = z * Math.sqrt((p * (1 - p) + z * z / (4 * count)) / count) / divisor;
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}

function score(rows: readonly ResolvedProbability[], mapping: Mapping, threshold: number) {
  const bins = Array.from({ length: 10 }, () => ({ count: 0, positives: 0, sum: 0 }));
  let squared = 0;
  let logLoss = 0;
  let accepted = 0;
  let modeledNetBps = 0;
  for (const row of rows) {
    const p = mapping(row.probability);
    const y = Number(row.positive);
    const bin = bins[Math.min(9, Math.floor(p * 10))]!;
    bin.count++;
    bin.positives += y;
    bin.sum += p;
    squared += (p - y) ** 2;
    logLoss -= y ? Math.log(clamp(p)) : Math.log1p(-clamp(p));
    if (p >= threshold) {
      accepted++;
      modeledNetBps += row.modeledNetBps;
    }
  }
  const n = rows.length;
  return {
    brier: n ? squared / n : null,
    logLoss: n ? logLoss / n : null,
    expectedCalibrationError: n ? bins.reduce((sum, bin) => sum + Math.abs(bin.sum - bin.positives), 0) / n : null,
    reliability: bins.map(({ count, positives, sum }, index) => ({
      lower: index / 10,
      count,
      meanPrediction: count ? sum / count : null,
      observedFrequency: count ? positives / count : null,
      frequencyWilson95: wilson(positives, count),
    })),
    accepted,
    modeledMeanNetBpsPerAcceptance: accepted ? modeledNetBps / accepted : null,
    modeledMeanNetBpsPerOpportunity: n ? modeledNetBps / n : null,
  };
}

export function compareCalibration(rows: readonly ResolvedProbability[], config: {
  calibrationStart: number;
  holdoutStart: number;
  end: number;
  acceptanceThreshold: number;
  minimumCalibrationRows: number;
}) {
  const { calibrationStart, holdoutStart, end, acceptanceThreshold, minimumCalibrationRows } = config;
  if (![calibrationStart, holdoutStart, end, minimumCalibrationRows].every(Number.isSafeInteger) ||
      calibrationStart < 0 || calibrationStart >= holdoutStart || holdoutStart >= end ||
      !Number.isFinite(acceptanceThreshold) || acceptanceThreshold < 0 || acceptanceThreshold > 1 ||
      minimumCalibrationRows < 2 || rows.length > 20_000) throw new RangeError("Invalid calibration configuration");
  const seen = new Set<string>();
  const calibration: ResolvedProbability[] = [];
  const holdout: ResolvedProbability[] = [];
  let preCalibration = 0;
  let excluded = 0;
  let previous = -1;
  for (const row of rows) {
    if (!row.id || seen.has(row.id) || !Number.isSafeInteger(row.predictedAt) ||
        !Number.isSafeInteger(row.resolvedAt) || row.predictedAt < 0 || row.predictedAt < previous ||
        row.resolvedAt <= row.predictedAt || !Number.isFinite(row.probability) || row.probability < 0 ||
        row.probability > 1 || typeof row.positive !== "boolean" || !Number.isFinite(row.modeledNetBps) ||
        row.positive !== (row.modeledNetBps > 0)) throw new RangeError("Invalid resolved probability row");
    seen.add(row.id);
    previous = row.predictedAt;
    if (row.predictedAt < calibrationStart && row.resolvedAt < calibrationStart) preCalibration++;
    else if (row.predictedAt >= calibrationStart && row.resolvedAt < holdoutStart) calibration.push(row);
    else if (row.predictedAt >= holdoutStart && row.resolvedAt < end) holdout.push(row);
    else excluded++;
  }
  const positives = calibration.filter(row => row.positive).length;
  const canFit = calibration.length >= minimumCalibrationRows && positives > 0 && positives < calibration.length &&
    new Set(calibration.map(row => row.probability)).size > 1;
  const result: Record<Method, ReturnType<typeof score> | null> = {
    raw: score(holdout, p => p, acceptanceThreshold), logistic: null, beta: null, isotonic: null,
  };
  let fit = null;
  if (canFit) {
    const logistic = parametric(calibration, "logistic");
    const beta = parametric(calibration, "beta");
    const monotone = isotonic(calibration);
    const { weights: logisticWeights, converged: logisticConverged } = logistic;
    const { weights: betaWeights, converged: betaConverged } = beta;
    fit = {
      logistic: { weights: logisticWeights, converged: logisticConverged },
      beta: { weights: betaWeights, converged: betaConverged },
      isotonicBlocks: monotone.blocks,
    };
    result.logistic = score(holdout, logistic.apply, acceptanceThreshold);
    result.beta = score(holdout, beta.apply, acceptanceThreshold);
    result.isotonic = score(holdout, monotone.apply, acceptanceThreshold);
  }
  return { preCalibration, calibration: calibration.length, calibrationPositives: positives, holdout: holdout.length,
    excluded, fit, status: canFit ? "fitted" : "insufficient_calibration_evidence", methods: result };
}
