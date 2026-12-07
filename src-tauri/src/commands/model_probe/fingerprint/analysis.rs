use super::data::ReferenceData;
use super::features::{minimum_numbers, parse_numbers, raw_out_of_range_count, requested_numbers};
use super::ranker::{calibrate, sequence_shape};
use super::{
    Analysis, AnalysisResult, Decision, Diagnostic, Error, Evidence, ModelVersion, Output,
    ProbabilityStatus,
};

pub(crate) const SCORING_FAILED: &str =
    "The project-owned fingerprint bank could not calculate a finite score.";
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

fn evidence(label: &str, reason: String, method: &str) -> Evidence {
    Evidence {
        insufficient: true,
        label: label.into(),
        reason,
        threshold: None,
        method: method.into(),
    }
}

pub(crate) fn analyze_outputs(
    outputs: &[Output],
    data: &ReferenceData,
    strict: bool,
) -> Result<Analysis, Error> {
    if outputs.is_empty()
        || outputs.len() > 3
        || outputs
            .iter()
            .any(|output| output.expected_count == 0 || output.expected_count > MAX_SAFE_INTEGER)
    {
        return Err(Error::new(
            "Each fingerprint round needs one to three outputs with a positive expected count.",
        ));
    }
    let prepared: Vec<(&str, u64)> = outputs
        .iter()
        .map(|output| (output.text.as_str(), output.expected_count))
        .collect();
    score(&prepared, data, strict)
}

pub(crate) fn join(numbers: &[u32]) -> String {
    numbers
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

pub(crate) fn score(
    outputs: &[(&str, u64)],
    data: &ReferenceData,
    strict: bool,
) -> Result<Analysis, Error> {
    let parsed: Vec<Vec<u32>> = outputs
        .iter()
        .map(|(text, _)| parse_numbers(text))
        .collect();
    let diagnostics: Vec<Diagnostic> = outputs
        .iter()
        .zip(&parsed)
        .enumerate()
        .map(|(index, ((text, expected), numbers))| {
            let minimum = minimum_numbers(*expected);
            Diagnostic {
                index,
                parsed_numbers: numbers.len(),
                minimum_numbers: minimum,
                accepted: numbers.len() as u64 >= minimum,
                raw_out_of_range_count: raw_out_of_range_count(text),
            }
        })
        .collect();
    let scored: Vec<Vec<u32>> = parsed
        .iter()
        .zip(outputs)
        .map(|(numbers, (_, expected))| requested_numbers(numbers, *expected).to_vec())
        .collect();
    let accepted: Vec<Vec<u32>> = scored
        .iter()
        .zip(&diagnostics)
        .filter(|(_, diagnostic)| diagnostic.accepted)
        .map(|(numbers, _)| numbers.clone())
        .collect();
    let used = accepted.len();
    let sequence = (used > 0).then(|| sequence_shape(&accepted));
    let model_like = sequence.as_ref().is_some_and(|shape| shape.model_like);
    let mut analysis = Analysis {
        decision: Decision::Unscorable,
        prediction: String::new(),
        prediction_name: "Not scored".into(),
        family_prediction: String::new(),
        family_prediction_name: String::new(),
        results: Vec::new(),
        ranking_score: None,
        probability: None,
        probability_status: ProbabilityStatus::Unavailable,
        probability_scope: None,
        calibration: None,
        used_outputs: used,
        diagnostics,
        sequence,
        method: data.algorithm_version.clone(),
        model_version: ModelVersion {
            base_sha256: data.bank_sha256.clone(),
        },
        evidence: evidence(
            "Not enough valid samples",
            format!("Received {used}/3 valid samples. Three valid samples are required."),
            "complete-three-answers",
        ),
    };
    let partial = !strict && used > 0 && used < 3 && outputs.len() <= 3;
    if !partial && (outputs.len() != 3 || used != 3) {
        return Ok(analysis);
    }
    if !model_like {
        analysis.decision = Decision::NotModel;
        analysis.prediction_name = "Not a model reply".into();
        analysis.evidence = evidence(
            "Not like a language model reply",
            "The sequence has a strongly sorted, regular, or repeated shape. No ranking was produced."
                .into(),
            "sequence-shape",
        );
        return Ok(analysis);
    }
    let ranking = data
        .ranker
        .rank(if partial { &accepted } else { &scored })
        .ok_or_else(|| Error::new(SCORING_FAILED))?;
    let calibration = if partial {
        None
    } else {
        data.calibration.as_ref()
    };
    let probabilities = calibration.map(|(_, temperature)| calibrate(&ranking, *temperature));
    let mut order: Vec<usize> = (0..ranking.len()).collect();
    order.sort_by(|&left, &right| ranking[right].total_cmp(&ranking[left]));
    analysis.results = order
        .iter()
        .map(|&index| {
            let model = &data.models[index];
            AnalysisResult {
                model: model.id.clone(),
                display_name: model.display_name.clone(),
                family: model.family.clone(),
                family_name: model.family_name.clone(),
                score: ranking[index],
                probability: probabilities.as_ref().map(|values| values[index]),
            }
        })
        .collect();
    let first = &data.models[order[0]];
    analysis.prediction = first.id.clone();
    analysis.prediction_name = first.display_name.clone();
    analysis.family_prediction = first.family.clone();
    analysis.family_prediction_name = first.family_name.clone();
    analysis.ranking_score = Some(ranking[order[0]]);
    if partial {
        analysis.decision = Decision::Partial;
        analysis.method = format!("{}-partial", data.algorithm_version);
        analysis.evidence = evidence(
            "Partial sample ranking",
            format!("Ranked {used} valid sample(s). Confidence requires three valid samples."),
            "partial-sample-ranking",
        );
        return Ok(analysis);
    }
    analysis.decision = Decision::Scored;
    analysis.probability = analysis.results[0].probability;
    if let Some((calibration, _)) = calibration {
        analysis.probability_status = ProbabilityStatus::ReferenceCalibrated;
        analysis.probability_scope = Some("reference-closed-set".into());
        analysis.calibration = Some(calibration.clone());
        analysis.evidence = evidence(
            "Reference closed-set score",
            "The value is a softmax over the project-owned reference bank, not proof of provider identity."
                .into(),
            "project-owned-shrunk-lda",
        );
    }
    Ok(analysis)
}
