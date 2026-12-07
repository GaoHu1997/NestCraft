//! CR-120 project-owned linear discriminator.

use super::features::feature_vector;
use super::Sequence;

const REGULARITY_MAX: f64 = 0.98;

pub(crate) struct Ranker {
    pub feature_mean: Vec<f64>,
    pub feature_scale: Vec<f64>,
    pub weights: Vec<Vec<f64>>,
    pub bias: Vec<f64>,
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

fn median(values: Vec<f64>) -> f64 {
    let mut values = values;
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    if values.len() % 2 == 1 {
        values[middle]
    } else {
        (values[middle - 1] + values[middle]) / 2.0
    }
}

fn dot(left: &[f64], right: &[f64]) -> f64 {
    left.iter().zip(right).map(|(a, b)| a * b).sum()
}

fn nearby_pair_share(numbers: &[u32]) -> f64 {
    let mut close = 0usize;
    let mut pairs = 0usize;
    for lag in 1..=3 {
        for index in lag..numbers.len() {
            if numbers[index].abs_diff(numbers[index - lag]) <= 20 {
                close += 1;
            }
            pairs += 1;
        }
    }
    close as f64 / pairs.max(1) as f64
}

pub(crate) fn sequence_shape(numbers: &[Vec<u32>]) -> Sequence {
    let pairs: Vec<(f64, f64)> = numbers
        .iter()
        .map(|sequence| {
            let values: Vec<f64> = sequence.iter().map(|&value| f64::from(value)).collect();
            let centre = mean(&values);
            let variance = mean(
                &values
                    .iter()
                    .map(|value| (value - centre) * (value - centre))
                    .collect::<Vec<_>>(),
            );
            let steps = values.len() - 1;
            let autocorrelation = if variance > 0.0 {
                (0..steps)
                    .map(|index| (values[index + 1] - centre) * (values[index] - centre))
                    .sum::<f64>()
                    / steps as f64
                    / variance
            } else {
                1.0
            };
            let small_step_share = (0..steps)
                .filter(|&index| (values[index + 1] - values[index]).abs() <= 20.0)
                .count() as f64
                / steps as f64;
            (autocorrelation, small_step_share)
        })
        .collect();
    let autocorrelation = median(pairs.iter().map(|pair| pair.0).collect());
    let small_step_share = median(pairs.iter().map(|pair| pair.1).collect());
    let nearby = median(
        numbers
            .iter()
            .map(|sequence| nearby_pair_share(sequence))
            .collect(),
    );
    Sequence {
        autocorrelation,
        small_step_share,
        model_like: autocorrelation.abs() < REGULARITY_MAX
            && !(small_step_share >= REGULARITY_MAX && nearby >= REGULARITY_MAX),
    }
}

impl Ranker {
    /// Mean discriminative score across one to three valid numeric replies.
    pub(crate) fn rank(&self, numbers: &[Vec<u32>]) -> Option<Vec<f64>> {
        if numbers.is_empty() {
            return None;
        }
        let mut totals = vec![0.0; self.weights.len()];
        for sequence in numbers {
            let profile = feature_vector(sequence)?;
            if profile.len() != self.feature_mean.len() || profile.len() != self.feature_scale.len()
            {
                return None;
            }
            let standardised: Vec<f64> = profile
                .iter()
                .zip(&self.feature_mean)
                .zip(&self.feature_scale)
                .map(|((value, centre), scale)| (value - centre) / scale)
                .collect();
            for (index, (weights, bias)) in self.weights.iter().zip(&self.bias).enumerate() {
                totals[index] += dot(&standardised, weights) + bias;
            }
        }
        let divisor = numbers.len() as f64;
        for total in &mut totals {
            *total /= divisor;
        }
        totals
            .iter()
            .all(|score| score.is_finite())
            .then_some(totals)
    }
}

/// Closed-set softmax over the project-owned discriminator scores.
pub(crate) fn calibrate(scores: &[f64], temperature: f64) -> Vec<f64> {
    let maximum = scores.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let weights: Vec<f64> = scores
        .iter()
        .map(|score| ((score - maximum) / temperature).exp())
        .collect();
    let total = weights.iter().sum::<f64>();
    weights.iter().map(|weight| weight / total).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn softmax_is_normalised_and_stable() {
        let values = calibrate(&[1000.0, 999.0, 998.0], 2.0);
        assert!((values.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        assert_eq!(
            values.iter().copied().max_by(f64::total_cmp),
            Some(values[0])
        );
    }

    #[test]
    fn sorted_rules_are_not_model_like() {
        let shape = sequence_shape(&[(1..=200).collect()]);
        assert!(!shape.model_like);
    }
}
