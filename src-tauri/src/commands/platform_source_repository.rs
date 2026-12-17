use super::*;

fn module_key(path: &str) -> String {
    let parts: Vec<_> = path.split('/').collect();
    if let Some(index) = parts.iter().position(|part| *part == "modules") {
        if let Some(name) = parts.get(index + 1) {
            return (*name).into();
        }
    }
    let name = parts.last().copied().unwrap_or(path);
    if parts.iter().any(|part| *part == "commands") {
        return name.split(['_', '.']).next().unwrap_or(name).into();
    }
    parts
        .iter()
        .find(|part| !["src", "src-tauri", "public", "components", "api"].contains(part))
        .copied()
        .unwrap_or(name)
        .split('.')
        .next()
        .unwrap_or(name)
        .into()
}

fn shards(
    files: impl Iterator<Item = SourceFileSummary>,
    capacity: usize,
) -> Vec<Vec<SourceFileSummary>> {
    let mut modules = BTreeMap::<String, Vec<SourceFileSummary>>::new();
    for file in files {
        modules
            .entry(module_key(&file.relative_path))
            .or_default()
            .push(file);
    }
    let mut modules: Vec<_> = modules.into_iter().collect();
    modules.sort_by(|left, right| {
        right
            .1
            .len()
            .cmp(&left.1.len())
            .then_with(|| left.0.cmp(&right.0))
    });
    let count = modules
        .iter()
        .map(|(_, files)| files.len())
        .sum::<usize>()
        .div_ceil(capacity.max(1))
        .clamp(1, 24);
    let mut groups = vec![Vec::new(); count];
    for (_, files) in modules {
        for chunk in files.chunks(capacity.max(1)) {
            let target = groups
                .iter()
                .enumerate()
                .min_by_key(|(_, group)| group.len())
                .map(|(index, _)| index)
                .unwrap_or(0);
            groups[target].extend(chunk.iter().cloned());
        }
    }
    groups
}

fn merge(
    proposals: Vec<SemanticProposal>,
    state: &State,
    snapshot: &SourceSnapshotIdentity,
) -> Result<SemanticProposal, AnalysisError> {
    let mut combined = SemanticProposal {
        schema_version: 1,
        snapshot_id: snapshot.snapshot_id.clone(),
        manifest_hash: snapshot.manifest_hash.clone(),
        claims: Vec::new(),
        nodes: Vec::new(),
        unknowns: Vec::new(),
        coverage: ProposalCoverage {
            analyzed_file_ids: Vec::new(),
            omitted: Vec::new(),
        },
    };
    let mut analyzed = BTreeSet::new();
    for (index, mut proposal) in proposals.into_iter().enumerate() {
        let prefix = format!("part{}-", index + 1);
        for claim in &mut proposal.claims {
            claim.id = format!("{prefix}{}", claim.id);
        }
        for node in &mut proposal.nodes {
            node.local_id = format!("{prefix}{}", node.local_id);
            node.parent_local_id = node
                .parent_local_id
                .as_ref()
                .map(|id| format!("{prefix}{id}"));
            for id in &mut node.claim_ids {
                *id = format!("{prefix}{id}");
            }
            for scenario in &mut node.scenarios {
                scenario.local_id = format!("{prefix}{}", scenario.local_id);
                for id in &mut scenario.claim_ids {
                    *id = format!("{prefix}{id}");
                }
                for acceptance in &mut scenario.acceptance {
                    acceptance.local_id = format!("{prefix}{}", acceptance.local_id);
                    for id in &mut acceptance.claim_ids {
                        *id = format!("{prefix}{id}");
                    }
                }
            }
        }
        analyzed.extend(proposal.coverage.analyzed_file_ids);
        combined.claims.extend(proposal.claims);
        combined.nodes.extend(proposal.nodes);
        combined.unknowns.extend(proposal.unknowns);
    }
    combined.coverage.analyzed_file_ids = analyzed.iter().cloned().collect();
    combined.coverage.omitted = state
        .files
        .keys()
        .filter(|id| !analyzed.contains(*id))
        .map(|id| OmittedFile {
            file_id: id.clone(),
            reason: "本轮未形成可核验的完整业务分析，保留为未覆盖项".into(),
        })
        .collect();
    combined.unknowns.push("目录地图、声明片段和按需正文读取不等同逐行语义覆盖；部分实现细节与历史设计意图仍需人工核对。".into());
    combined.unknowns.sort();
    combined.unknowns.dedup();
    if combined.nodes.len() > 256
        || combined.claims.len() > 1024
        || serde_json::to_vec(&combined)
            .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT", AnalysisPhase::Finalize))?
            .len()
            > MAX_PROPOSAL_BYTES
    {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED", AnalysisPhase::Finalize));
    }
    Ok(combined)
}

pub(super) async fn run(
    ctx: &Execution<'_>,
    state: &mut State,
) -> Result<SemanticProposal, AnalysisError> {
    for index in 0..512 {
        let cursor = state
            .allowed_cursors
            .difference(&state.seen_cursors)
            .next()
            .cloned();
        let Some(cursor) = cursor else {
            break;
        };
        state.manifest(
            ctx,
            &format!("__repository_manifest_{index}"),
            ManifestArgs { cursor, limit: 100 },
        )?;
    }
    let capacity = ctx
        .target
        .view
        .budget
        .context_window
        .saturating_sub(ctx.target.view.budget.max_output_tokens)
        .saturating_sub(16384)
        / 2048;
    let groups = shards(
        state.files.values().cloned(),
        capacity.clamp(1, 512) as usize,
    );
    let map: Vec<_> = groups.iter().enumerate().map(|(index, group)| json!({"stage":index+1,"paths":group.iter().map(|file| &file.relative_path).collect::<Vec<_>>()})).collect();
    let mut proposals = Vec::new();
    for (index, group) in groups.iter().enumerate() {
        ctx.check()?;
        let scope_rules = if groups.len() == 1 {
            "This input covers the repository in one context. Infer its distinct user-facing business outcomes and group them into Epics, Features and Stories across frontend/backend boundaries. Cover the major domains present in the source, including their storage, authorization, error and state constraints. Keep the proposal concise enough to submit: approximately 16-32 Stories, no more than 48 nonredundant claims, short scenario and acceptance text. Prefer evidenceRef strings. Do not reproduce one claim per file or long planning prose."
        } else {
            "This is a bounded repository shard. Return a concise business capability tree: usually one Epic, one or two Features, and two to four Stories grouping related user outcomes. Use six to twelve nonredundant claims; each Story may have normal and error/permission scenarios when the evidence supports them. Avoid long planning, one claim per source file, repeating source prose, or one Story per function. Use the returned evidenceRef strings."
        };
        let mut messages = vec![
            ChatMsg::System(format!("{RULES}\n{SHAPE_RULES}\n{scope_rules} The repository map is metadata, not evidence. Source pages below are partial declaration-centered excerpts, not full files; request additional relevant lines when necessary. Submit this shard now rather than reading other shards. The host saves validated shard proposals and merges the tree after all shards. Unknown original design/intent must remain unknown.")),
            ChatMsg::User(encoded(&json!({"intent":ctx.intent,"repositoryMap":map,"stage":index+1,"stages":groups.len(),"fileIds":group.iter().map(|file| json!({"fileId":file.file_id,"path":file.relative_path})).collect::<Vec<_>>()}))?),
        ];
        for (file_index, file) in group.iter().enumerate() {
            let ranges = match ctx.reader.suggested_ranges(file) {
                Ok(ranges) => ranges,
                Err(failure) if read_tool_error(&failure)?.is_some() => continue,
                Err(failure) => return Err(failure),
            };
            for (range_index, (start, end)) in ranges.into_iter().enumerate() {
                let call_id = format!("__shard_{}_file_{file_index}_{range_index}", index + 1);
                match state.source(
                    ctx,
                    &call_id,
                    json!({"path":file.relative_path,"offset":start,"limit":end-start+1}),
                    MAX_SOURCE_PAGE_BYTES + 8192,
                ) {
                    Ok(content) => messages.push(ChatMsg::User(content)),
                    Err(failure) if read_tool_error(&failure)?.is_some() => (),
                    Err(failure) => return Err(failure),
                }
            }
        }
        let remaining = ctx
            .target
            .view
            .budget
            .max_rounds
            .saturating_sub(state.request_ordinal);
        let stages_left = groups.len() - index;
        let rounds = (remaining / stages_left as u32)
            .min(if groups.len() == 1 { 16 } else { 5 })
            .max(1);
        let proposal = run_analysis_rounds(ctx, state, messages, rounds).await?;
        ctx.sink
            .append_stage(ctx.run, index as u32 + 1, &proposal)?;
        proposals.push(proposal);
    }
    merge(proposals, state, &ctx.intent.snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grouping_keeps_modules_together_and_covers_all_paths() {
        let files: Vec<_> = [
            "src/modules/chat/a.ts",
            "src/modules/chat/b.ts",
            "src/modules/git/a.ts",
            "src-tauri/src/commands/chat.rs",
            "src-tauri/src/commands/git.rs",
        ]
        .into_iter()
        .map(|path| SourceFileSummary {
            file_id: path.into(),
            relative_path: path.into(),
            source_hash: bytes_hash(b""),
            line_count: 0,
            redaction_count: 0,
        })
        .collect();
        let groups = shards(files.into_iter(), 3);
        assert_eq!(groups.iter().map(Vec::len).sum::<usize>(), 5);
        assert!(groups.iter().any(|group| group.len() == 3
            && group
                .iter()
                .all(|file| module_key(&file.relative_path) == "chat")));
    }

    #[test]
    fn large_context_preserves_a_single_repository_view() {
        let files = (0..440).map(|index| SourceFileSummary {
            file_id: format!("file-{index}"),
            relative_path: format!("src/module{index}/main.ts"),
            source_hash: bytes_hash(b""),
            line_count: 0,
            redaction_count: 0,
        });
        let groups = shards(files, 464);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].len(), 440);
    }
}
