use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::ranker::Ranker;
use super::{Calibration, Error};

const SCHEMA: &str = "aw-fingerprint-bank-v1";

pub(crate) struct Model {
    pub id: String,
    pub display_name: String,
    pub family: String,
    pub family_name: String,
}

pub(crate) struct ReferenceData {
    pub built_at: String,
    pub algorithm_version: String,
    pub feature_version: String,
    pub challenge_version: String,
    pub source_tier: String,
    pub source_scope: String,
    pub source_commit: String,
    pub source_reference_sha256: String,
    pub bank_sha256: String,
    pub models: Vec<Model>,
    pub ranker: Ranker,
    pub calibration: Option<(Calibration, f64)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bank {
    schema: String,
    algorithm_version: String,
    challenge_version: String,
    built_at: String,
    source_tier: String,
    source_scope: String,
    source_commit: String,
    source_reference_sha256: String,
    feature: Feature,
    calibration: CalibrationRecord,
    models: Vec<BankModel>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Feature {
    version: String,
    dimension: usize,
    mean: Vec<f64>,
    scale: Vec<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CalibrationRecord {
    method: String,
    temperature: f64,
    validation: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BankModel {
    id: String,
    display_name: String,
    family: String,
    family_name: String,
    response_count: u64,
    weights: Vec<f64>,
    bias: f64,
}

fn finite(values: &[f64]) -> bool {
    values.iter().all(|value| value.is_finite())
}

pub(super) fn decode_data(bank: &[u8], bank_name: &str) -> Result<ReferenceData, Error> {
    let parsed: Bank = serde_json::from_slice(bank)
        .map_err(|_| Error::new(format!("Cannot read {bank_name}.")))?;
    let dimension = parsed.feature.dimension;
    let valid = parsed.schema == SCHEMA
        && parsed.algorithm_version.starts_with("aw-")
        && parsed.feature.version.starts_with("aw-")
        && dimension > 0
        && parsed.feature.mean.len() == dimension
        && parsed.feature.scale.len() == dimension
        && finite(&parsed.feature.mean)
        && finite(&parsed.feature.scale)
        && parsed.feature.scale.iter().all(|scale| *scale > 0.0)
        && parsed.calibration.temperature.is_finite()
        && parsed.calibration.temperature > 0.0
        && !parsed.models.is_empty()
        && parsed.models.iter().all(|model| {
            model.response_count > 0
                && model.weights.len() == dimension
                && finite(&model.weights)
                && model.bias.is_finite()
        });
    if !valid {
        return Err(Error::new(
            "This project-owned fingerprint bank is invalid.",
        ));
    }
    let bank_sha256 = format!("{:x}", Sha256::digest(bank));
    let calibration = Calibration {
        method: parsed.calibration.method,
        run: format!("top1={}", parsed.calibration.validation["top1"]),
        tau: parsed.calibration.temperature,
        sha256: Some(bank_sha256.clone()),
    };
    Ok(ReferenceData {
        built_at: parsed.built_at,
        algorithm_version: parsed.algorithm_version,
        feature_version: parsed.feature.version,
        challenge_version: parsed.challenge_version,
        source_tier: parsed.source_tier,
        source_scope: parsed.source_scope,
        source_commit: parsed.source_commit,
        source_reference_sha256: parsed.source_reference_sha256,
        bank_sha256: bank_sha256.clone(),
        ranker: Ranker {
            feature_mean: parsed.feature.mean,
            feature_scale: parsed.feature.scale,
            weights: parsed
                .models
                .iter()
                .map(|model| model.weights.clone())
                .collect(),
            bias: parsed.models.iter().map(|model| model.bias).collect(),
        },
        models: parsed
            .models
            .into_iter()
            .map(|model| Model {
                id: model.id,
                display_name: model.display_name,
                family: model.family,
                family_name: model.family_name,
            })
            .collect(),
        calibration: Some((calibration, parsed.calibration.temperature)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupted_structured_bank_is_rejected() {
        let mut value: Value =
            serde_json::from_slice(include_bytes!("assets/model_bank.json")).unwrap();
        value["feature"]["dimension"] = Value::from(1);
        assert!(decode_data(&serde_json::to_vec(&value).unwrap(), "bank").is_err());
    }
}
