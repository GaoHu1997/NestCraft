import {invoke} from "@/api";
import type {DeploymentSelection} from "./deploymentSelection";
export interface DeploymentScope {projectId:string;sessionId:string;hostId:string;bindingId?:string;selection?:DeploymentSelection}
export interface DeploymentCandidate {projectId:string;projectName:string;sessionId:string;sessionTitle:string;permissionMode:string|null;sameHost:boolean;canWrite:boolean}
export interface DeploymentBinding {scope:DeploymentScope;projectName:string;sessionTitle:string;writeAllowed:boolean;expiresAt:number}
export interface DeploymentContext {scope:DeploymentScope;writeAllowed:boolean}
export interface Step {stepId:string;phase:"preflight"|"install"|"configure"|"activate";script:string;cwd:"release"|"remote-root";env:Record<string,string>;timeoutMs:number;expectedExitCodes:number[];changes:string;reversibility:"reversible"|"compensating"|"irreversible";cancelPolicy:"after-current-step"|"process-group"}
export interface DeploymentSpec {
  schemaVersion:2;kind:"software-deployment";name:string;remoteRoot:string;releaseId:string;
  targetRequirements:{os:"linux";architectures:string[];requiredTools:string[];privilege:"current-user"|"sudo-noninteractive";minimumFreeBytes:number;supervisor:"setsid"|"systemd-transient"};
  artifacts:Array<{sourcePath:string;relativePath:string;mode:"0600"|"0700"}>;steps:Step[];
  service:{kind:"custom"|"systemd-user"|"systemd-system";identity:string;definition:string;startScript:string;statusScript:string;stopScript:string;ownership:{marker:"release-manifest";expectedReleaseId:string}};
  healthChecks:Array<{checkId:string;kind:"loopback-http"|"script";url:string|null;expectedStatus:number|null;expectedBodySha256:string|null;identityProof:"service-identity-json-v1";expectedRelease:string;script:string|null;attemptTimeoutMs:number;totalTimeoutMs:number;consecutiveSuccesses:number}>;
  rollback:{requireRollback:boolean;script:string;timeoutMs:number;residualChanges:string[];verifyPreviousHealth:boolean};executionBudgetMs:number;retentionDays:number;
}
export interface FrozenPlan {planId:string;manifestHash:string;planRevision:number;status:string;approvalMarker:string;manifest:{spec:DeploymentSpec;target:Record<string,unknown>;targetHash:string;runnerHash:string;createdAt:number;artifacts:Array<{sourcePath:string;relativePath:string;sizeBytes:number;sha256:string;mode:string}>}}
export interface Stage {state:string;stepId:string|null;exitCode:number|null;reasonCode:string|null;verifiedReleaseId:string|null}
export interface Receipt {revision:number;state:string;phase:string;stepId:string|null;occurredAtMs:number;cancelAck:string|null;lockReleased:boolean;installResult:Stage;serviceResult:Stage;healthResult:Stage;compensationResult:Stage;changes:string[];residualChanges:string[];healthAttempts:number;healthObservations:unknown[];reasonCode:string|null}
export interface Event {sequence:number;stream:string;output:string;occurredAt:number;outputTruncated:boolean;exitCode:number|null}
export interface Job {planId:string;jobId:string;remoteRunId:string;manifestHash:string;revision:number;state:string;completed:boolean;receipt:Receipt|null;cancelNonce:string|null}
export interface EventPage {plan:FrozenPlan;job:Job;events:Event[];nextSequence:number|null;truncatedBeforeSequence:number|null}
export interface History {planId:string;name:string;releaseId:string;status:string}
export const deploymentApi={
 begin:(hostId:string)=>invoke<{selectionId:string}>("server_deployment_scope_begin",{hostId}),
 candidates:(hostId:string)=>invoke<DeploymentCandidate[]>("server_deployment_scope_candidates",{hostId}),
 bind:(hostId:string,selectionId:string,sessionId:string)=>invoke<DeploymentBinding>("server_deployment_scope_bind",{hostId,selectionId,sessionId}),
 selection:(selection:DeploymentSelection)=>invoke<{scope:DeploymentScope;page:EventPage}>("server_deployment_selection",{selection}),
 context:(scope:DeploymentScope)=>invoke<DeploymentContext>("server_deployment_context",{scope}),
 list:(scope:DeploymentScope)=>invoke<{plans:History[];limit:number}>("server_deployment_list",{scope}),
 plan:(scope:DeploymentScope,planId:string)=>invoke<FrozenPlan>("server_deployment_plan",{scope,planId}),
 prepare:(scope:DeploymentScope,operationId:string,deploymentSpec:DeploymentSpec)=>invoke<FrozenPlan>("server_deployment_prepare",{scope,operationId,deploymentSpec}),
 requestApproval:(scope:DeploymentScope,planId:string)=>invoke<{requestId:string}>("server_deployment_request_approval",{scope,planId}),
 status:(scope:DeploymentScope,planId:string,afterSequence=0)=>invoke<EventPage>("server_deployment_status",{scope,planId,afterSequence,limit:100}),
 reconcile:(scope:DeploymentScope,planId:string,expectedRevision:number)=>invoke<EventPage>("server_deployment_reconcile",{scope,planId,expectedRevision}),
 cancel:(scope:DeploymentScope,planId:string,expectedRevision:number)=>invoke<EventPage>("server_deployment_cancel",{scope,planId,expectedRevision}),
};
