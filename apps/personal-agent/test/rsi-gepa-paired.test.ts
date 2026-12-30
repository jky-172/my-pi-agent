// Public McNemar examples and synthetic paired outcomes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { minimumPairs, paired, pairedPower } from "../scripts/rsi/gepa-funsearch/paired.ts";

const empty = { wins: 0, losses: 0, bothHit: 0, bothMiss: 0, missing: 0 };

function close(actual: number | null, expected: number, tolerance = 1e-8) {
	assert(actual !== null && Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

test("five wins out of thirty cannot pass, and the net threshold includes ties", () => {
	const five = paired({ ...empty, wins: 5, bothHit: 25 });
	assert.equal(five.total, 30);
	assert.equal(five.net, 5 / 30);
	assert.equal(five.pValue, 0.0625);
	close(five.lower, -0.007410524);
	close(five.upper, 0.347211699);
	assert(!five.meetsThreshold);
	const six = paired({ ...empty, wins: 6, bothHit: 50, bothMiss: 64 });
	assert.equal(six.pValue, 0.03125);
	assert(six.lower !== null && six.lower > 0 && six.net === 0.05 && six.meetsThreshold);
	const diluted = paired({ ...empty, wins: 6, bothMiss: 115 });
	assert.equal(diluted.pValue, six.pValue);
	assert(diluted.lower !== null && diluted.lower > 0 && !diluted.meetsThreshold);
});

test("Fay–Lumbard bounds reproduce the exact2x2 matched-pair example and swap signs", () => {
	// mcnemarExactDP(x=1,m=8,n=21), Mike's Biostatistics Book, §9.6.
	const result = paired({ ...empty, wins: 1, losses: 7, bothHit: 12, bothMiss: 1 });
	close(result.pValue, 0.0703125);
	close(result.lower, -0.54549962, 2e-6);
	close(result.upper, 0.02044939, 2e-6);
	const swapped = paired({ ...empty, wins: 7, losses: 1, bothMiss: 13 });
	assert.equal(result.pValue, swapped.pValue);
	assert(result.lower !== null && result.upper !== null);
	assert.equal(swapped.upper, -result.lower);
	assert.equal(swapped.lower, -result.upper);
});

test("one loss changes the exact threshold even with no tied pairs", () => {
	const seven = paired({ ...empty, wins: 7, losses: 1 });
	const eight = paired({ ...empty, wins: 8, losses: 1 });
	close(seven.pValue, 0.0703125);
	close(eight.pValue, 0.0390625);
	assert(seven.lower !== null && seven.lower < 0 && !seven.meetsThreshold);
	assert(eight.lower !== null && eight.lower > 0 && eight.meetsThreshold);
});

test("all ties have finite uncertainty, and all wins or losses include the correct endpoint", () => {
	const tied = paired({ ...empty, bothMiss: 9, bothHit: 21 });
	assert.equal(tied.pValue, 1);
	assert.equal(tied.net, 0);
	assert(!tied.meetsThreshold);
	close(tied.lower, 0.025 ** (1 / 30) - 1);
	close(tied.upper, 1 - 0.025 ** (1 / 30));
	const wins = paired({ ...empty, wins: 6 });
	const losses = paired({ ...empty, losses: 6 });
	close(wins.lower, 0.067334338);
	assert.equal(wins.upper, 1);
	assert.equal(losses.lower, -1);
	close(losses.upper, -0.067334338);
	assert(wins.meetsThreshold && !losses.meetsThreshold);
});

test("a missing pair stays in N and blocks inference despite six wins", () => {
	const counts = { ...empty, wins: 6, bothHit: 2, bothMiss: 1, missing: 1 };
	assert.deepEqual(paired(counts), {
		...counts,
		total: 10,
		net: 0.6,
		pValue: null,
		lower: null,
		upper: null,
		meetsThreshold: false,
	});
	assert(!paired({ ...empty, missing: 10 }).meetsThreshold);
});

test("power includes both the exact test and five-point gate, with a bounded pre-study size search", () => {
	close(pairedPower(80, 0.1, 0), 0.823083475583693);
	assert.equal(minimumPairs(0.1, 0, 80), 78);
	assert.equal(minimumPairs(0.1, 0, 77), null);
	assert(pairedPower(121, 0.1, 0) < pairedPower(120, 0.1, 0));
	// Positive rejection region only, marginalizing over ties and both discordant directions.
	close(pairedPower(100, 0.5, 0.3), 0.569312329468201);
	assert.equal(pairedPower(80, 0, 0), 0);
	assert.equal(pairedPower(80, 0, 1), 0);
	assert.equal(minimumPairs(1, 0, 6), 6);
	assert.equal(minimumPairs(0.8, 0, 100, 1), null);
});

test("large registrations do not lose a central binomial tail to factorial overflow", () => {
	const balanced = paired({ ...empty, wins: 3000, losses: 3000, bothHit: 4000 });
	assert.equal(balanced.pValue, 1);
	assert(balanced.lower !== null && balanced.lower < 0 && balanced.upper === -balanced.lower);
	const sparse = paired({ ...empty, wins: 6, bothMiss: 9994 });
	assert(sparse.lower !== null && sparse.lower > 0 && !sparse.meetsThreshold);
	const concentrated = paired({ ...empty, wins: 5000, bothMiss: 5000 });
	assert(concentrated.lower !== null && concentrated.lower > 0.48 && concentrated.lower < 0.5);
});

test("invalid counts, study sizes and probability inputs are rejected", () => {
	for (const wins of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
		assert.throws(() => paired({ ...empty, wins }), /invalid_pair_count/);
	assert.throws(() => paired(empty), /invalid_pair_total/);
	assert.throws(() => paired({ ...empty, bothHit: 10_000, missing: 1 }), /invalid_pair_total/);
	assert.throws(() => pairedPower(80, -0.1, 0.2), /invalid_pair_rates/);
	assert.throws(() => pairedPower(80, 0.9, 0.2), /invalid_pair_rates/);
	assert.throws(() => minimumPairs(0.1, 0, 80, 1.1), /invalid_power_target/);
});
