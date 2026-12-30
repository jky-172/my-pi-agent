// Statistical evidence for one pre-registered comparison. Regression and authorization checks stay with the caller.
import assert from "node:assert/strict";

export type PairCounts = { wins: number; losses: number; bothHit: number; bothMiss: number; missing: number };

const tail = 0.025;
const minimumGain = 0.05;

/** Keep every registered pair in the denominator. An incomplete comparison cannot support inference. */
export function paired(counts: PairCounts) {
	const { wins, losses, bothHit, bothMiss, missing } = counts;
	for (const count of [wins, losses, bothHit, bothMiss, missing])
		assert(Number.isSafeInteger(count) && count >= 0, "invalid_pair_count");
	const discordant = wins + losses;
	const total = discordant + bothHit + bothMiss + missing;
	const { atLeast, mass, twoSided } = binomial(total);
	const net = (wins - losses) / total;
	const summary = { wins, losses, bothHit, bothMiss, missing, total, net };
	if (missing) return { ...summary, pValue: null, lower: null, upper: null, meetsThreshold: false };

	const pValue = twoSided(discordant, Math.max(wins, losses));
	const lower = limit(wins);
	const upper = -limit(losses);
	return { ...summary, pValue, lower, upper, meetsThreshold: net >= minimumGain && lower > 0 };

	// Fay & Lumbard (2021), doi:10.1002/sim.8829, equations 7 and 9–11.
	// Invert the lower tail of T(2B−1). Swapping wins and losses gives the opposite endpoint.
	function limit(x: number) {
		if (!discordant) return Math.expm1(Math.log(tail) / total);
		if (!x && discordant === total) return -1;
		const positive = atLeast(discordant, x, 0.5) < tail;
		// T is Beta(k+1, N-k), or exactly 1 if k=N. For a positive bound integrate
		// the complementary tail, reflecting B so both branches use a decreasing probability.
		const k = positive ? discordant - 1 : discordant;
		const needed = positive ? discordant - x + 1 : x;
		const target = positive ? 1 - tail : tail;
		const mean = (k + 1) / (total + 1);
		const sd = Math.sqrt((mean * (1 - mean)) / (total + 2));
		let low = 0;
		let high = 1;
		while (high - low > 1e-11) {
			const d = (low + high) / 2;
			const conditional = (t: number) => atLeast(discordant, needed, (1 - d / t) / 2);
			// Scale the integration grid to the beta density, including narrow peaks near 0 or 1.
			const probability =
				k === total
					? conditional(1)
					: integrate(
							(t) => total * mass(total - 1, k, t) * conditional(t),
							Math.max(d, mean - 40 * sd),
							Math.min(1, mean + 40 * sd),
						);
			if (probability > target) low = d;
			else high = d;
		}
		return (positive ? 1 : -1) * ((low + high) / 2);
	}
}

// Composite Simpson integration by halving the grid and reusing all preceding evaluations.
function integrate(f: (x: number) => number, a: number, b: number) {
	if (a >= b) return 0;
	let trapezoid = ((b - a) * (f(a) + f(b))) / 2;
	let previous = 0;
	for (let panels = 1; panels <= 131072; panels *= 2) {
		const step = (b - a) / panels;
		let sum = 0;
		for (let i = 0; i < panels; i++) sum += f(a + (i + 0.5) * step);
		const next = (trapezoid + step * sum) / 2;
		const estimate = (4 * next - trapezoid) / 3;
		if (panels >= 64 && Math.abs(estimate - previous) < 1e-9) return estimate;
		previous = estimate;
		trapezoid = next;
	}
	assert.fail("interval_not_converged");
}

/** Probability of a positive, significant gain of at least five points, before external vetoes. */
export function pairedPower(total: number, winRate: number, lossRate: number) {
	return powerCurve(total, winRate, lossRate)(total);
}

/** Enumerate in order because the discrete rejection threshold can make power decrease as N grows. */
export function minimumPairs(winRate: number, lossRate: number, maxPairs: number, target = 0.8) {
	assert(target > 0 && target <= 1, "invalid_power_target");
	const power = powerCurve(maxPairs, winRate, lossRate);
	for (let n = 1; n <= maxPairs; n++) if (power(n) >= target) return n;
	return null;
}

function powerCurve(maxPairs: number, winRate: number, lossRate: number) {
	const rate = winRate + lossRate;
	assert(winRate >= 0 && lossRate >= 0 && rate <= 1, "invalid_pair_rates");
	const { atLeast, mass } = binomial(maxPairs);
	// The first significant win count increases by at most one per additional discordant pair.
	const critical = [1];
	for (let m = 1; m <= maxPairs; m++) {
		const k = critical[m - 1];
		critical.push(atLeast(m, k, 0.5) < tail ? k : k + 1);
	}
	return (n: number) => {
		let probability = 0;
		// M ~ Binomial(N, winRate+lossRate), then wins given M ~ Binomial(M, winRate/rate).
		for (let m = 1; m <= n; m++) {
			const needed = Math.max(critical[m], Math.ceil((m + n * minimumGain) / 2));
			if (needed > m) continue;
			const weight = mass(n, m, rate);
			if (weight) probability += weight * atLeast(m, needed, winRate / rate);
		}
		// Unless every pair must be won, rounding must not certify 100% power.
		return Math.min(winRate === 1 ? 1 : 1 - Number.EPSILON / 2, probability);
	};
}

// The validation protocol bounds a registration at 10,000 pairs. Work in logs to avoid factorial overflow.
function binomial(size: number) {
	assert(Number.isSafeInteger(size) && size > 0 && size <= 10_000, "invalid_pair_total");
	const logs = [0];
	for (let i = 1; i <= size; i++) logs.push(logs[i - 1] + Math.log(i));
	function mass(n: number, k: number, p: number) {
		if (!k) return (1 - p) ** n;
		if (k === n) return p ** n;
		return Math.exp(logs[n] - logs[k] - logs[n - k] + k * Math.log(p) + (n - k) * Math.log1p(-p));
	}
	// P(X >= k) is also the CDF of Beta(k, n-k+1). Sum toward the nearer extreme.
	function atLeast(n: number, k: number, p: number): number {
		if (!k) return 1;
		if (p === 0.5 && 2 * k === n + 1) return 0.5;
		if (k <= n * p) return 1 - atLeast(n, n - k + 1, 1 - p);
		let term = mass(n, k, p);
		let sum = term;
		for (let i = k; i < n && term > sum * Number.EPSILON; i++) {
			term *= ((n - i) * p) / ((i + 1) * (1 - p));
			sum += term;
		}
		return sum;
	}
	function twoSided(n: number, k: number) {
		const p = 2 * atLeast(n, k, 0.5);
		if (p >= 2 ** -1022) return Math.min(1, p);
		// A one-sided tail can underflow even when the doubled value is representable.
		// Sum relative to the largest term, then apply the factor of two before rounding.
		let ratio = 1;
		let sum = 1;
		for (let i = k; i < n && ratio > sum * Number.EPSILON; i++) {
			ratio *= (n - i) / (i + 1);
			sum += ratio;
		}
		const log2 = 1 - n + (logs[n] - logs[k] - logs[n - k] + Math.log(sum)) / Math.LN2;
		// The smallest positive value denotes an upper bound for more extreme results.
		return 2 ** Math.max(-1074, log2);
	}
	return { mass, atLeast, twoSided };
}
