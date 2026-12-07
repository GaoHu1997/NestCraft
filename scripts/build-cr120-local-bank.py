#!/usr/bin/env python3
"""Build the project-owned CR-120 numeric fingerprint bank.

The input is the locally cached public reference snapshot. The output contains
only aggregate model prototypes and calibration metadata; raw model replies do
not enter the application bundle.
"""

from __future__ import annotations

import hashlib
import json
import math
import statistics
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[1]
REFERENCE_DIR = ROOT / "docs/参考/lm-detector/e2d7592151c2d0002c5c942dba35400dcd950701"
REFERENCE = REFERENCE_DIR / "data/unified_reference.jsonl"
COMMIT = "e2d7592151c2d0002c5c942dba35400dcd950701"
ASSET = ROOT / "src-tauri/src/commands/model_probe/fingerprint/assets/model_bank.json"
MANIFEST = ROOT / "src-tauri/src/commands/model_probe/fingerprint/assets/manifest.json"
TEMPLATES = ROOT / "src-tauri/src/commands/model_probe/fingerprint/assets/templates.json"

VALUE_MAX = 355
DISTRIBUTION_BINS = 71
LAST_DIGIT_BINS = 10
BLOCKS = 8
BLOCK_BINS = 16
TRANSITION_LAGS = (1, 2, 3, 5, 8, 13)
TRANSITION_FEATURES = 7
STEP_BINS = 16
SUMMARY_FEATURES = 8
FEATURE_VERSION = "aw-numeric-profile-v1"
ALGORITHM_VERSION = "aw-shrunk-lda-v1"
SCHEMA = "aw-fingerprint-bank-v1"
CHALLENGE_VERSION = "multilingual-292-332-v2"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def number_runs(text: str) -> list[list[int]]:
    runs: list[list[int]] = []
    current: list[int] = []
    token: list[str] = []
    previous_was_digit = False

    def flush_token() -> None:
        nonlocal current
        if not token:
            return
        raw = "".join(token)
        trimmed = raw.lstrip("0")
        if trimmed and len(trimmed) <= 3:
            value = int(trimmed)
            if 1 <= value <= VALUE_MAX:
                current.append(value)
                return
        if current:
            runs.append(current)
            current = []

    for char in text:
        if char.isascii() and char.isdigit():
            token.append(char)
            previous_was_digit = True
            continue
        flush_token()
        token.clear()
        if previous_was_digit and char.isalpha() and current:
            runs.append(current)
            current = []
        previous_was_digit = False
    flush_token()
    if current:
        runs.append(current)
    return runs


def parse_numbers(text: str) -> list[int]:
    runs = number_runs(text)
    return max(runs, key=len) if runs else []


def minimum_numbers(expected: int) -> int:
    return max(80, math.ceil(expected * 0.55))


def proportions(counts: list[float]) -> list[float]:
    total = sum(counts)
    return [value / total for value in counts]


def mean(values: list[float]) -> float:
    return sum(values) / len(values)


def feature_vector(numbers: list[int]) -> list[float]:
    if len(numbers) < 2:
        raise ValueError("feature extraction requires at least two numbers")

    distribution = [0.5] * DISTRIBUTION_BINS
    last_digits = [0.5] * LAST_DIGIT_BINS
    for value in numbers:
        distribution[min(DISTRIBUTION_BINS - 1, (value - 1) * DISTRIBUTION_BINS // VALUE_MAX)] += 1
        last_digits[value % 10] += 1

    block_histograms: list[float] = []
    count = len(numbers)
    for block in range(BLOCKS):
        start = block * count // BLOCKS
        end = (block + 1) * count // BLOCKS
        bins = [0.5] * BLOCK_BINS
        for value in numbers[start:end]:
            bins[min(BLOCK_BINS - 1, (value - 1) * BLOCK_BINS // VALUE_MAX)] += 1
        block_histograms.extend(proportions(bins))

    centred = [value - mean(numbers) for value in numbers]
    variance = mean([value * value for value in centred])
    standard_deviation = max(math.sqrt(variance), 1.0)

    transitions: list[float] = []
    for lag in TRANSITION_LAGS:
        pairs = list(zip(numbers, numbers[lag:]))
        differences = [right - left for left, right in pairs]
        products = [centred[index + lag] * centred[index] for index in range(count - lag)]
        transitions.extend(
            [
                mean(products) / (standard_deviation * standard_deviation),
                mean([abs(value) for value in differences]) / VALUE_MAX,
                sum(value > 0 for value in differences) / len(differences),
                sum(value == 0 for value in differences) / len(differences),
                sum(abs(value) <= 10 for value in differences) / len(differences),
                sum(abs(value) <= 25 for value in differences) / len(differences),
                sum(abs(value) <= 50 for value in differences) / len(differences),
            ]
        )

    steps = [0.5] * STEP_BINS
    for left, right in zip(numbers, numbers[1:]):
        scaled = max(-0.999, min(0.999, (right - left) / VALUE_MAX))
        index = min(STEP_BINS - 1, int((scaled + 1.0) * 0.5 * STEP_BINS))
        steps[index] += 1

    half = count // 2
    first_half = numbers[:half]
    second_half = numbers[half:]
    parity_switches = sum((left ^ right) & 1 for left, right in zip(numbers, numbers[1:]))
    second_differences = [
        abs(numbers[index + 1] - 2 * numbers[index] + numbers[index - 1])
        for index in range(1, count - 1)
    ]
    sorted_numbers = sorted(numbers)
    median = sorted_numbers[count // 2]
    summary = [
        mean(numbers) / VALUE_MAX,
        standard_deviation / VALUE_MAX,
        len(set(numbers)) / count,
        (max(numbers) - min(numbers)) / (VALUE_MAX - 1),
        (mean(first_half) - mean(second_half)) / VALUE_MAX,
        parity_switches / (count - 1),
        median / VALUE_MAX,
        mean(second_differences) / VALUE_MAX,
    ]

    vector = (
        proportions(distribution)
        + proportions(last_digits)
        + block_histograms
        + transitions
        + proportions(steps)
        + summary
    )
    expected_dimension = (
        DISTRIBUTION_BINS
        + LAST_DIGIT_BINS
        + BLOCKS * BLOCK_BINS
        + len(TRANSITION_LAGS) * TRANSITION_FEATURES
        + STEP_BINS
        + SUMMARY_FEATURES
    )
    if len(vector) != expected_dimension:
        raise AssertionError(f"unexpected feature dimension: {len(vector)}")
    return vector


def quantile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    weight = position - lower
    return ordered[lower] * (1.0 - weight) + ordered[upper] * weight


def rounded(values: list[float], digits: int = 8) -> list[float]:
    return [round(value, digits) for value in values]


def rms_distance(left: list[float], right: list[float]) -> float:
    return math.sqrt(mean([(a - b) * (a - b) for a, b in zip(left, right)]))


def fit_shrunk_lda(
    matrix: np.ndarray,
    labels: np.ndarray,
    model_count: int,
    shrink: float = 0.25,
) -> tuple[np.ndarray, np.ndarray]:
    centroids = np.stack([matrix[labels == index].mean(axis=0) for index in range(model_count)])
    residuals = np.concatenate(
        [matrix[labels == index] - centroids[index] for index in range(model_count)]
    )
    covariance = residuals.T @ residuals / len(residuals)
    average_variance = float(np.trace(covariance) / covariance.shape[0])
    regularised = (1.0 - shrink) * covariance + shrink * np.eye(covariance.shape[0]) * average_variance
    inverse = np.linalg.pinv(regularised, hermitian=True)
    weights = centroids @ inverse
    bias = -0.5 * np.sum(centroids * weights, axis=1)
    return weights, bias


def evaluate_five_fold(
    matrix: np.ndarray,
    labels: np.ndarray,
    model_count: int,
) -> tuple[float, list[float]]:
    folds = np.empty(len(labels), dtype=int)
    for model_index in range(model_count):
        indices = np.flatnonzero(labels == model_index)
        np.random.default_rng(20261204 + model_index).shuffle(indices)
        folds[indices] = np.arange(len(indices)) % 5
    hits: list[bool] = []
    margins: list[float] = []
    for fold in range(5):
        train = folds != fold
        test = ~train
        centre = matrix[train].mean(axis=0)
        scale = np.maximum(matrix[train].std(axis=0), 1e-6)
        standardised = (matrix - centre) / scale
        weights, bias = fit_shrunk_lda(
            standardised[train], labels[train], model_count
        )
        scores = standardised[test] @ weights.T + bias
        prediction = scores.argmax(axis=1)
        truth = labels[test]
        hits.extend((prediction == truth).tolist())
        correct = scores[np.arange(len(truth)), truth]
        scores[np.arange(len(truth)), truth] = -np.inf
        margins.extend((correct - scores.max(axis=1)).tolist())
    return sum(hits) / len(hits), margins


def main() -> None:
    if not REFERENCE.is_file():
        raise SystemExit(f"reference snapshot missing: {REFERENCE}")

    rows = [json.loads(line) for line in REFERENCE.read_text(encoding="utf-8").splitlines() if line.strip()]
    by_model: dict[str, list[dict]] = defaultdict(list)
    metadata: dict[str, dict] = {}
    conditions: dict[str, list[dict]] = defaultdict(list)

    for row in rows:
        model = row["model"]
        model_id = model["id"]
        metadata[model_id] = model
        request = row.get("request") or {}
        source = row.get("source") or {}
        condition = {
            "format": request.get("format") or "chat_completions",
            "reasoning_effort": request.get("reasoning_effort"),
            "temperature": request.get("temperature"),
            "max_tokens": request.get("max_tokens"),
            "channel": source.get("channel"),
            "collectedAt": row.get("created_at"),
        }
        if condition not in conditions[model_id]:
            conditions[model_id].append(condition)
        for sample in row.get("samples", []):
            expected = int(sample.get("expected_count") or 0)
            if expected <= 0 or sample.get("finish_reason") in {"length", "max_tokens"}:
                continue
            numbers = parse_numbers(sample.get("text") or "")
            if len(numbers) < minimum_numbers(expected):
                continue
            numbers = numbers[:expected]
            by_model[model_id].append(
                {
                    "condition": sample.get("condition"),
                    "channel": sample.get("actual_channel") or source.get("channel"),
                    "vector": feature_vector(numbers),
                }
            )

    model_ids = sorted(by_model)
    if not model_ids:
        raise SystemExit("no valid reference samples")
    dimension = len(by_model[model_ids[0]][0]["vector"])
    all_vectors = [sample["vector"] for model_id in model_ids for sample in by_model[model_id]]
    feature_mean = [mean([vector[index] for vector in all_vectors]) for index in range(dimension)]
    feature_scale = []
    for index, centre in enumerate(feature_mean):
        scale = math.sqrt(mean([(vector[index] - centre) ** 2 for vector in all_vectors]))
        feature_scale.append(max(scale, 1e-6))

    def standardise(vector: list[float]) -> list[float]:
        return [(value - centre) / scale for value, centre, scale in zip(vector, feature_mean, feature_scale)]

    model_index = {model_id: index for index, model_id in enumerate(model_ids)}
    matrix = np.asarray(
        [
            standardise(sample["vector"])
            for model_id in model_ids
            for sample in by_model[model_id]
        ],
        dtype=np.float64,
    )
    label_values = np.asarray(
        [model_index[model_id] for model_id in model_ids for _ in by_model[model_id]],
        dtype=np.int64,
    )
    top_one, margins = evaluate_five_fold(matrix, label_values, len(model_ids))
    weights, bias = fit_shrunk_lda(matrix, label_values, len(model_ids))
    positive_margins = [margin for margin in margins if margin > 0]
    calibration_basis = positive_margins or [abs(margin) + 1e-3 for margin in margins]
    temperature = max(quantile(calibration_basis, 0.5) / 2.2, 1e-4)

    models = []
    for index, model_id in enumerate(model_ids):
        model = metadata[model_id]
        channel_counts = Counter(sample["channel"] or "unknown" for sample in by_model[model_id])
        models.append(
            {
                "id": model_id,
                "displayName": model.get("display_name") or model_id,
                "family": model.get("family") or "unknown",
                "familyName": model.get("family_name") or "Unknown",
                "responseCount": len(by_model[model_id]),
                "sources": dict(sorted(channel_counts.items())),
                "weights": rounded(weights[index].tolist()),
                "bias": round(float(bias[index]), 8),
            }
        )

    bank = {
        "schema": SCHEMA,
        "algorithmVersion": ALGORITHM_VERSION,
        "challengeVersion": CHALLENGE_VERSION,
        "builtAt": "2026-12-04",
        "sourceTier": "C",
        "sourceScope": "公开混合渠道；算法为本项目独立实现，来源样本未逐条独立复核",
        "sourceCommit": COMMIT,
        "sourceReferenceSha256": sha256(REFERENCE),
        "feature": {
            "version": FEATURE_VERSION,
            "dimension": dimension,
            "mean": rounded(feature_mean),
            "scale": rounded(feature_scale),
        },
        "calibration": {
            "method": "five-fold-shrunk-lda-v1",
            "temperature": round(temperature, 8),
            "validation": {
                "sampleCount": len(margins),
                "foldCount": 5,
                "top1": round(top_one, 8),
                "medianMargin": round(statistics.median(margins), 8),
            },
        },
        "models": models,
        "samplingConditions": {model_id: conditions[model_id] for model_id in model_ids},
    }

    ASSET.parent.mkdir(parents=True, exist_ok=True)
    ASSET.write_text(
        json.dumps(bank, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    manifest = {
        "version": "fp-aw-20261204",
        "schema": SCHEMA,
        "algorithm": ALGORITHM_VERSION,
        "sourceTier": "C",
        "sourceCommit": COMMIT,
        "sourceReferenceSha256": bank["sourceReferenceSha256"],
        "files": {
            "model_bank.json": sha256(ASSET),
            "templates.json": sha256(TEMPLATES),
        },
    }
    MANIFEST.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(
        json.dumps(
            {
                "asset": str(ASSET.relative_to(ROOT)),
                "bytes": ASSET.stat().st_size,
                "sha256": manifest["files"]["model_bank.json"],
                "models": len(models),
                "samples": len(margins),
                "dimension": dimension,
                "fiveFoldTop1": bank["calibration"]["validation"]["top1"],
                "temperature": bank["calibration"]["temperature"],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
