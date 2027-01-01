//! CR-120 project-owned numeric profile extraction.

const VALUE_MAX: u32 = 355;
const DISTRIBUTION_BINS: usize = 71;
const LAST_DIGIT_BINS: usize = 10;
const BLOCKS: usize = 8;
const BLOCK_BINS: usize = 16;
const TRANSITION_LAGS: [usize; 6] = [1, 2, 3, 5, 8, 13];
const STEP_BINS: usize = 16;
pub(crate) const DIMENSION: usize = 275;

fn value(digits: &str) -> Option<u32> {
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() || digits.len() > 3 {
        return None;
    }
    let value = digits.bytes().try_fold(0u32, |total, digit| {
        total.checked_mul(10)?.checked_add(u32::from(digit - b'0'))
    })?;
    (1..=VALUE_MAX).contains(&value).then_some(value)
}

fn digit_runs(text: &str) -> impl Iterator<Item = (usize, usize)> + '_ {
    let bytes = text.as_bytes();
    let mut index = 0;
    std::iter::from_fn(move || {
        while index < bytes.len() && !bytes[index].is_ascii_digit() {
            index += 1;
        }
        if index == bytes.len() {
            return None;
        }
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            index += 1;
        }
        Some((start, index))
    })
}

/// Keeps the longest number run so prose around a JSON array is ignored.
pub(crate) fn parse_numbers(text: &str) -> Vec<u32> {
    let mut best = Vec::new();
    let mut current = Vec::new();
    let mut previous_end = 0;
    for (start, end) in digit_runs(text) {
        let separated_by_letters = !current.is_empty()
            && text
                .get(previous_end..start)
                .is_some_and(|gap| gap.chars().any(char::is_alphabetic));
        if separated_by_letters {
            if current.len() > best.len() {
                best = std::mem::take(&mut current);
            } else {
                current.clear();
            }
        }
        if let Some(number) = value(&text[start..end]) {
            current.push(number);
        }
        previous_end = end;
    }
    if current.len() > best.len() {
        current
    } else {
        best
    }
}

/// Returns the byte range `(start, end)` and valid number count of the longest
/// numeric run selected by `parse_numbers`, so format checks do not misclassify
/// leading prose such as `"1-355"`.
pub(crate) fn primary_number_span(text: &str) -> Option<(usize, usize, usize)> {
    let mut best: Option<(usize, usize, usize)> = None;
    let mut cur_count = 0usize;
    let mut cur_start = 0usize;
    let mut cur_end = 0usize;
    let mut previous_end = 0usize;
    let commit =
        |best: &mut Option<(usize, usize, usize)>, count: usize, start: usize, end: usize| {
            if count > best.map_or(0, |b| b.2) {
                *best = Some((start, end, count));
            }
        };
    for (start, end) in digit_runs(text) {
        let separated_by_letters = cur_count > 0
            && text
                .get(previous_end..start)
                .is_some_and(|gap| gap.chars().any(char::is_alphabetic));
        if separated_by_letters {
            commit(&mut best, cur_count, cur_start, cur_end);
            cur_count = 0;
        }
        if value(&text[start..end]).is_some() {
            if cur_count == 0 {
                cur_start = start;
            }
            cur_end = end;
            cur_count += 1;
        }
        previous_end = end;
    }
    commit(&mut best, cur_count, cur_start, cur_end);
    best
}

pub(crate) fn raw_out_of_range_count(text: &str) -> usize {
    let bytes = text.as_bytes();
    digit_runs(text)
        .filter(|&(start, end)| {
            (start > 0 && bytes[start - 1] == b'-') || value(&text[start..end]).is_none()
        })
        .count()
}

pub(crate) fn minimum_numbers(expected: u64) -> u64 {
    80.max((expected as f64 * 0.55).ceil() as u64)
}

pub(crate) fn requested_numbers(numbers: &[u32], expected: u64) -> &[u32] {
    if expected > 0 && numbers.len() as u64 > expected {
        &numbers[..expected as usize]
    } else {
        numbers
    }
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

fn proportions(mut counts: Vec<f64>) -> Vec<f64> {
    let total = counts.iter().sum::<f64>();
    for count in &mut counts {
        *count /= total;
    }
    counts
}

fn sorted_median(numbers: &[u32]) -> u32 {
    let mut sorted = numbers.to_vec();
    sorted.sort_unstable();
    sorted[sorted.len() / 2]
}

/// Returns the bounded numeric profile used by the local classifier.
pub(crate) fn feature_vector(numbers: &[u32]) -> Option<Vec<f64>> {
    if numbers.len() < 2 {
        return None;
    }
    let count = numbers.len();
    let mut distribution = vec![0.5; DISTRIBUTION_BINS];
    let mut last_digits = vec![0.5; LAST_DIGIT_BINS];
    for &number in numbers {
        let index = ((number - 1) as usize * DISTRIBUTION_BINS / VALUE_MAX as usize)
            .min(DISTRIBUTION_BINS - 1);
        distribution[index] += 1.0;
        last_digits[(number % 10) as usize] += 1.0;
    }

    let mut blocks = Vec::with_capacity(BLOCKS * BLOCK_BINS);
    for block in 0..BLOCKS {
        let start = block * count / BLOCKS;
        let end = (block + 1) * count / BLOCKS;
        let mut bins = vec![0.5; BLOCK_BINS];
        for &number in &numbers[start..end] {
            let index =
                ((number - 1) as usize * BLOCK_BINS / VALUE_MAX as usize).min(BLOCK_BINS - 1);
            bins[index] += 1.0;
        }
        blocks.extend(proportions(bins));
    }

    let centre = mean(
        &numbers
            .iter()
            .map(|&number| f64::from(number))
            .collect::<Vec<_>>(),
    );
    let centred: Vec<f64> = numbers
        .iter()
        .map(|&number| f64::from(number) - centre)
        .collect();
    let variance = mean(
        &centred
            .iter()
            .map(|value| value * value)
            .collect::<Vec<_>>(),
    );
    let standard_deviation = variance.sqrt().max(1.0);

    let mut transitions = Vec::with_capacity(TRANSITION_LAGS.len() * 7);
    for lag in TRANSITION_LAGS {
        let differences: Vec<f64> = (0..count - lag)
            .map(|index| f64::from(numbers[index + lag]) - f64::from(numbers[index]))
            .collect();
        let products: Vec<f64> = (0..count - lag)
            .map(|index| centred[index + lag] * centred[index])
            .collect();
        let total = differences.len() as f64;
        transitions.extend([
            mean(&products) / (standard_deviation * standard_deviation),
            mean(
                &differences
                    .iter()
                    .map(|difference| difference.abs())
                    .collect::<Vec<_>>(),
            ) / f64::from(VALUE_MAX),
            differences.iter().filter(|&&value| value > 0.0).count() as f64 / total,
            differences.iter().filter(|&&value| value == 0.0).count() as f64 / total,
            differences
                .iter()
                .filter(|value| value.abs() <= 10.0)
                .count() as f64
                / total,
            differences
                .iter()
                .filter(|value| value.abs() <= 25.0)
                .count() as f64
                / total,
            differences
                .iter()
                .filter(|value| value.abs() <= 50.0)
                .count() as f64
                / total,
        ]);
    }

    let mut steps = vec![0.5; STEP_BINS];
    for pair in numbers.windows(2) {
        let scaled = (f64::from(pair[1]) - f64::from(pair[0])) / f64::from(VALUE_MAX);
        let scaled = scaled.clamp(-0.999, 0.999);
        let index = ((scaled + 1.0) * 0.5 * STEP_BINS as f64).floor().max(0.0) as usize;
        steps[index.min(STEP_BINS - 1)] += 1.0;
    }

    let half = count / 2;
    let first_half = mean(
        &numbers[..half]
            .iter()
            .map(|&number| f64::from(number))
            .collect::<Vec<_>>(),
    );
    let second_half = mean(
        &numbers[half..]
            .iter()
            .map(|&number| f64::from(number))
            .collect::<Vec<_>>(),
    );
    let parity_switches = numbers
        .windows(2)
        .filter(|pair| (pair[0] ^ pair[1]) & 1 == 1)
        .count();
    let second_differences: Vec<f64> = (1..count - 1)
        .map(|index| {
            f64::from(numbers[index + 1]) - 2.0 * f64::from(numbers[index])
                + f64::from(numbers[index - 1])
        })
        .map(f64::abs)
        .collect();
    let summary = vec![
        centre / f64::from(VALUE_MAX),
        standard_deviation / f64::from(VALUE_MAX),
        numbers
            .iter()
            .copied()
            .collect::<std::collections::HashSet<_>>()
            .len() as f64
            / count as f64,
        f64::from(
            numbers
                .iter()
                .copied()
                .max()
                .unwrap_or_default()
                .saturating_sub(*numbers.iter().min().unwrap_or(&0)),
        ) / f64::from(VALUE_MAX - 1),
        (first_half - second_half) / f64::from(VALUE_MAX),
        parity_switches as f64 / (count - 1) as f64,
        f64::from(sorted_median(numbers)) / f64::from(VALUE_MAX),
        mean(&second_differences) / f64::from(VALUE_MAX),
    ];

    let mut vector = Vec::with_capacity(DIMENSION);
    vector.extend(proportions(distribution));
    vector.extend(proportions(last_digits));
    vector.extend(blocks);
    vector.extend(transitions);
    vector.extend(proportions(steps));
    vector.extend(summary);
    (vector.len() == DIMENSION && vector.iter().all(|value| value.is_finite())).then_some(vector)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parser_keeps_longest_numeric_run() {
        assert_eq!(
            parse_numbers("text 1, 2 then [3, 4, 5] tail"),
            vec![3, 4, 5]
        );
        assert_eq!(raw_out_of_range_count("[-2, 3, 356, 4]"), 2);
    }

    #[test]
    fn profile_has_the_declared_dimension() {
        let numbers: Vec<u32> = (1..=300).map(|index| (index * 73 % 355) + 1).collect();
        assert_eq!(feature_vector(&numbers).unwrap().len(), DIMENSION);
    }
}
