#!/usr/bin/env node
'use strict';

const fs = require('fs');
const assert = require('assert/strict');

function conditionReasons(before, after, prefix = '') {
  const reasons = [];
  for (const field of ['host', 'version', 'case', 'model', 'invocation']) {
    if (!before[field] || before[field] !== after[field]) reasons.push(prefix + field + ' missing or different');
  }
  if (before.effort !== after.effort || (before.host === 'codex' && !before.effort)) reasons.push(prefix + 'effort missing or different');
  for (const field of ['fixtureHead', 'contractSha256', 'promptSha256', 'graderSha256']) {
    if (!before.provenance?.[field] || before.provenance[field] !== after.provenance?.[field]) reasons.push(prefix + field + ' missing or different');
  }
  return reasons;
}

function runReasons(label, result) {
  const reasons = [];
  if (result.provenance?.modelSelection !== 'explicit') reasons.push(label + ' model is not pinned');
  if (!result.isolation?.skillSnapshot?.sha256) reasons.push(label + ' skill fingerprint missing');
  if (typeof result.assessment?.passed !== 'boolean') reasons.push(label + ' assessment missing');
  if (result.assessment?.execution?.passed !== true) reasons.push(label + ' host execution incomplete');
  return reasons;
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function sameSkillWarnings(beforeSha, afterSha) {
  return beforeSha && beforeSha === afterSha
    ? ['before and after use the same skill fingerprint; this is a noise (A/A) sample, not a version comparison']
    : [];
}

const runsOf = result => result.kind !== 'series' ? [result] : Array.isArray(result.runs) ? result.runs : [];
const isBaseline = result => (runsOf(result)[0] || result).invocation === 'none';

function seriesReasons(label, result) {
  const runs = runsOf(result);
  const reasons = [];
  if (!runs.length) reasons.push(label + ' series has no runs');
  if (result.kind === 'series' && result.reps !== runs.length) reasons.push(label + ' declared reps missing or different from run count');
  runs.forEach((run, index) => {
    const name = label + ' run ' + (index + 1);
    reasons.push(...conditionReasons(runs[0], run, name + ' '), ...runReasons(name, run));
    if (run.isolation?.skillSnapshot?.sha256 !== runs[0].isolation?.skillSnapshot?.sha256) reasons.push(name + ' skill fingerprint differs within series');
  });
  return reasons;
}

// 提升对比的两臂提示词本就不同，所以改核共享的任务提示哈希；其余条件与版本对比一样必须一致。
function liftConditionReasons(baseline, skilled) {
  const reasons = [];
  for (const field of ['host', 'version', 'case', 'model']) {
    if (!baseline[field] || baseline[field] !== skilled[field]) reasons.push(field + ' missing or different');
  }
  if (baseline.effort !== skilled.effort || (baseline.host === 'codex' && !baseline.effort)) reasons.push('effort missing or different');
  for (const field of ['fixtureHead', 'contractSha256', 'graderSha256']) {
    if (!baseline.provenance?.[field] || baseline.provenance[field] !== skilled.provenance?.[field]) reasons.push(field + ' missing or different');
  }
  return reasons;
}

function compareLift(before, after) {
  const [baselineResult, skilledResult] = isBaseline(before) ? [before, after] : [after, before];
  const sides = { baseline: runsOf(baselineResult), skill: runsOf(skilledResult) };
  const reasons = [...seriesReasons('baseline', baselineResult), ...seriesReasons('skill', skilledResult)];
  const reference = sides.baseline[0];
  const expectedOutcome = reference?.assessment?.outcome;
  for (const [label, runs] of Object.entries(sides)) {
    runs.forEach((run, index) => {
      const name = label + ' run ' + (index + 1);
      if (!run.provenance?.taskPromptSha256 || run.provenance.taskPromptSha256 !== reference?.provenance?.taskPromptSha256) reasons.push(name + ' taskPromptSha256 missing or different');
      const outcome = run.assessment?.outcome;
      if (outcome?.required !== true || typeof outcome.passed !== 'boolean') reasons.push(name + ' outcome verifier verdict missing');
      for (const field of ['verifier', 'verifierSha256']) {
        if (!outcome?.[field] || outcome[field] !== expectedOutcome?.[field]) reasons.push(name + ' ' + field + ' missing or different');
      }
      const { taskPassed, workspaceDrift, assertions } = run.assessment || {};
      if ([taskPassed, workspaceDrift?.allowed, assertions?.passed].some(value => typeof value !== 'boolean')) {
        reasons.push(name + ' task evidence missing; rerun with the current runner');
      } else if (taskPassed !== (workspaceDrift.allowed && assertions.passed && outcome?.passed)) {
        reasons.push(name + ' task verdict conflicts with write scope, assertions or verifier');
      }
      if (run.lift !== true) reasons.push(name + ' was not run with --lift; arms must share the skill-neutral task and outcome-only grading');
    });
  }
  sides.baseline.forEach((run, index) => {
    if (run.assessment?.selection?.noSkillReadVerified === false) reasons.push('baseline run ' + (index + 1) + ' read a SKILL.md; it is not a no-skill baseline');
  });
  if (sides.baseline.length && sides.skill.length) reasons.push(...liftConditionReasons(sides.baseline[0], sides.skill[0]));
  if (sides.baseline.length !== sides.skill.length) reasons.push('series sizes differ');
  const comparable = reasons.length === 0;
  const describe = runs => {
    const taskPassed = runs.filter(run => run.assessment?.taskPassed === true).length;
    return { runs: runs.length, taskPassed, taskPassRate: runs.length ? taskPassed / runs.length : null };
  };
  const baseline = describe(sides.baseline);
  const skill = {
    ...describe(sides.skill),
    invocation: sides.skill[0]?.invocation,
    skillSha256: sides.skill[0]?.isolation?.skillSnapshot?.sha256,
    skillMechanicsPassed: sides.skill.filter(run => run.assessment?.skillMechanicsPassed === true).length,
  };
  const delta = field => {
    const baselineMedian = median(sides.baseline.map(run => run.metrics?.[field]));
    const skillMedian = median(sides.skill.map(run => run.metrics?.[field]));
    return comparable && baselineMedian !== null && skillMedian !== null ? skillMedian - baselineMedian : null;
  };
  const warnings = [];
  if (sides.baseline.some(run => run.assessment?.selection?.noSkillReadVerified !== true)) {
    warnings.push('baseline skill isolation is self-reported on this host; only Codex command events verify that no SKILL.md was read');
  }
  return {
    kind: 'skill-lift', comparable, reasons, warnings,
    conditions: { host: sides.baseline[0]?.host, case: sides.baseline[0]?.case, model: sides.baseline[0]?.model, effort: sides.baseline[0]?.effort },
    baseline, skill,
    taskPassRateLift: comparable ? skill.taskPassRate - baseline.taskPassRate : null,
    medianDeltas: { durationMs: delta('durationMs'), outputChars: delta('outputChars') },
    limitation: 'Lift compares task outcomes only (host execution, write boundary, assertions, outcome verifier); skill receipts are excluded. It is a sampled difference for one case under recorded conditions, not a population rate or proof the skill is worth its cost. Read every failing run on both arms.',
  };
}

function compare(before, after) {
  if (isBaseline(before) !== isBaseline(after)) return compareLift(before, after);
  if (before.kind === 'series' || after.kind === 'series') return compareSeries(before, after);
  const reasons = [...conditionReasons(before, after), ...runReasons('before', before), ...runReasons('after', after)];
  const comparable = reasons.length === 0;
  const delta = field => comparable && Number.isFinite(before.metrics?.[field]) && Number.isFinite(after.metrics?.[field])
    ? after.metrics[field] - before.metrics[field] : null;
  return {
    comparable, reasons,
    warnings: sameSkillWarnings(before.isolation?.skillSnapshot?.sha256, after.isolation?.skillSnapshot?.sha256),
    conditions: { host: before.host, case: before.case, model: before.model, effort: before.effort, invocation: before.invocation },
    before: { skillSha256: before.isolation?.skillSnapshot?.sha256, passed: before.assessment?.passed },
    after: { skillSha256: after.isolation?.skillSnapshot?.sha256, passed: after.assessment?.passed },
    deltas: { durationMs: delta('durationMs'), outputChars: delta('outputChars'), loadedResourceCount: delta('loadedResourceCount') },
    limitation: 'One matched pair is a regression sample, not an improvement rate. Unrecorded host settings and service variability remain uncontrolled.',
  };
}

function compareSeries(before, after) {
  const sides = { before: runsOf(before), after: runsOf(after) };
  const reasons = [...seriesReasons('before', before), ...seriesReasons('after', after)];
  if (sides.before.length && sides.after.length) reasons.push(...conditionReasons(sides.before[0], sides.after[0]));
  if (sides.before.length !== sides.after.length) reasons.push('series sizes differ');
  const comparable = reasons.length === 0;
  const describe = runs => {
    const passed = runs.filter(run => run.assessment?.passed === true).length;
    return { skillSha256: runs[0]?.isolation?.skillSnapshot?.sha256, runs: runs.length, passed, passRate: runs.length ? passed / runs.length : null };
  };
  const delta = field => {
    const beforeMedian = median(sides.before.map(run => run.metrics?.[field]));
    const afterMedian = median(sides.after.map(run => run.metrics?.[field]));
    return comparable && beforeMedian !== null && afterMedian !== null ? afterMedian - beforeMedian : null;
  };
  const beforeSummary = describe(sides.before);
  const afterSummary = describe(sides.after);
  return {
    comparable, reasons,
    warnings: sameSkillWarnings(beforeSummary.skillSha256, afterSummary.skillSha256),
    conditions: { host: sides.before[0]?.host, case: sides.before[0]?.case, model: sides.before[0]?.model, effort: sides.before[0]?.effort, invocation: sides.before[0]?.invocation },
    before: beforeSummary,
    after: afterSummary,
    passRateDelta: comparable ? afterSummary.passRate - beforeSummary.passRate : null,
    medianDeltas: { durationMs: delta('durationMs'), outputChars: delta('outputChars'), loadedResourceCount: delta('loadedResourceCount') },
    limitation: 'Matched series show a sampled pass-rate difference under recorded conditions, not a population rate. Read every failing run; graders can mistake quoted text for behavior. Any incomplete host run rejects the series; rerun it rather than dropping runs.',
  };
}

function selfTest() {
  const result = {
    host: 'codex', version: 'fixture', case: 'sample', model: 'fixed', effort: 'high', invocation: 'native',
    provenance: { fixtureHead: 'head', contractSha256: 'contract', promptSha256: 'prompt', graderSha256: 'grader', modelSelection: 'explicit' },
    isolation: { skillSnapshot: { sha256: 'old' } }, assessment: { passed: true, execution: { passed: true } }, metrics: { durationMs: 10, outputChars: 100 },
  };
  const changed = structuredClone(result);
  changed.isolation.skillSnapshot.sha256 = 'new';
  changed.metrics.durationMs = 20;
  assert.equal(compare(result, changed).comparable, true);
  assert.equal(compare(result, changed).deltas.durationMs, 10);
  for (const field of ['host', 'version', 'case', 'model', 'effort', 'invocation']) {
    assert.equal(compare(result, { ...changed, [field]: 'different' }).comparable, false, field);
  }
  for (const field of Object.keys(result.provenance)) {
    assert.equal(compare(result, { ...changed, provenance: { ...changed.provenance, [field]: null } }).comparable, false, field);
  }
  assert.equal(compare(result, { ...changed, assessment: undefined }).comparable, false);
  assert.equal(compare(result, { ...changed, assessment: { passed: false, execution: { passed: true } } }).comparable, true);
  const timeout = compare({ ...result, assessment: { passed: false, execution: { passed: false, timedOut: true } } }, changed);
  assert.equal(timeout.comparable, false);
  assert.equal(timeout.deltas.durationMs, null);
  const series = runs => ({ kind: 'series', reps: runs.length, runs });
  const failing = structuredClone(changed);
  failing.assessment.passed = false;
  const seriesResult = compare(series([result, result]), series([changed, failing]));
  assert.equal(seriesResult.comparable, true);
  assert.equal(seriesResult.before.passRate, 1);
  assert.equal(seriesResult.after.passRate, 0.5);
  assert.equal(seriesResult.passRateDelta, -0.5);
  assert.equal(seriesResult.medianDeltas.durationMs, 10);
  assert.deepEqual(seriesResult.warnings, []);
  assert.equal(compare(series([result]), series([result])).warnings.length, 1);
  assert.equal(compare(result, result).warnings.length, 1);
  const incomplete = structuredClone(changed);
  incomplete.assessment.execution.passed = false;
  assert.equal(compare(series([result, result]), series([changed, incomplete])).comparable, false);
  assert.equal(compare(series([result, result]), series([changed])).comparable, false);
  const truncated = compare(series([result, result]), { ...series([changed, changed]), reps: 3 });
  assert.equal(truncated.comparable, false, 'equal surviving run counts can hide a missing run');
  assert.equal(truncated.passRateDelta, null);
  assert.equal(truncated.medianDeltas.durationMs, null);
  const drifted = structuredClone(changed);
  drifted.isolation.skillSnapshot.sha256 = 'other';
  assert.equal(compare(series([result, result]), series([changed, drifted])).comparable, false);
  const unmeasured = structuredClone(changed);
  delete unmeasured.metrics.durationMs;
  assert.equal(compare(series([result]), series([unmeasured])).medianDeltas.durationMs, null);
  const skilled = structuredClone(result);
  skilled.invocation = 'explicit';
  skilled.lift = true;
  skilled.provenance.taskPromptSha256 = 'task';
  const outcome = { required: true, verifier: 'query-contract', verifierSha256: 'verifier', passed: true };
  skilled.assessment = { passed: true, taskPassed: true, skillMechanicsPassed: true, execution: { passed: true },
    workspaceDrift: { allowed: true }, assertions: { passed: true }, outcome };
  const baselineRun = structuredClone(skilled);
  baselineRun.invocation = 'none';
  baselineRun.provenance.promptSha256 = 'baseline-prompt';
  baselineRun.isolation.skillSnapshot.sha256 = 'none';
  baselineRun.assessment = { ...baselineRun.assessment, passed: false, taskPassed: false, skillMechanicsPassed: null,
    outcome: { ...outcome, passed: false }, selection: { noSkillReadVerified: true } };
  const lift = compare(series([baselineRun, baselineRun]), series([skilled, skilled]));
  assert.equal(lift.kind, 'skill-lift');
  assert.equal(lift.comparable, true, lift.reasons.join('; '));
  assert.equal(lift.taskPassRateLift, 1);
  assert.deepEqual(lift.warnings, []);
  assert.equal(compare(series([skilled]), series([baselineRun])).taskPassRateLift, 1, 'lift must not depend on argument order');
  assert.equal(compare(baselineRun, { ...skilled, provenance: { ...skilled.provenance, taskPromptSha256: 'other' } }).comparable, false, 'different task');
  assert.equal(compare(baselineRun, { ...skilled, model: 'other' }).comparable, false, 'different model');
  const receiptFailure = structuredClone(skilled);
  receiptFailure.assessment.passed = receiptFailure.assessment.skillMechanicsPassed = false;
  assert.equal(compare(baselineRun, receiptFailure).taskPassRateLift, 1, 'a failed receipt does not negate a valid task outcome');
  const boundaryFailure = structuredClone(skilled);
  boundaryFailure.assessment.workspaceDrift.allowed = false;
  assert.equal(compare(baselineRun, boundaryFailure).comparable, false, 'scope failure contradicts task success');
  boundaryFailure.assessment.passed = boundaryFailure.assessment.taskPassed = false;
  assert.equal(compare(baselineRun, boundaryFailure).taskPassRateLift, 0, 'failed tasks count even if the verifier passed');
  const assertionFailure = structuredClone(skilled);
  assertionFailure.assessment.assertions.passed = false;
  assert.equal(compare(baselineRun, assertionFailure).comparable, false, 'failed assertions contradict task success');
  for (const [label, edit] of [
    ['missing sample', side => { side.reps++; }],
    ['changed task', side => { side.runs[1].provenance.taskPromptSha256 = 'different'; }],
    ['missing task', side => { delete side.runs[1].provenance.taskPromptSha256; }],
    ['older grader', side => { side.runs[1].provenance.graderSha256 = 'older'; }],
    ['missing outcome', side => { delete side.runs[1].assessment.outcome; }],
    ['no verifier', side => { side.runs[1].assessment.outcome.required = false; }],
    ['missing verdict', side => { delete side.runs[1].assessment.outcome.passed; }],
    ['missing scope', side => { delete side.runs[1].assessment.workspaceDrift; }],
    ['missing assertions', side => { delete side.runs[1].assessment.assertions; }],
    ['changed verifier', side => { side.runs[1].assessment.outcome.verifierSha256 = 'different'; }],
  ]) {
    for (const arm of [0, 1]) {
      const pair = [baselineRun, skilled].map(run => series([run, structuredClone(run)]));
      edit(pair[arm]);
      const rejected = compare(...pair);
      assert.equal(rejected.comparable, false, label + ' on arm ' + arm);
      assert.equal(rejected.taskPassRateLift, null);
      assert.equal(rejected.medianDeltas.durationMs, null);
    }
  }
  const prior = structuredClone(skilled);
  prior.assessment.outcome.verifierSha256 = 'old-verifier';
  assert.equal(compare(baselineRun, prior).comparable, false, 'different verifiers across arms');
  const contradiction = structuredClone(skilled);
  contradiction.assessment.outcome.passed = false;
  assert.equal(compare(baselineRun, contradiction).comparable, false, 'task success requires a successful outcome verifier');
  const contaminated = structuredClone(baselineRun);
  contaminated.assessment.selection.noSkillReadVerified = false;
  assert.equal(compare(contaminated, skilled).comparable, false, 'baseline that read a skill');
  const legacy = structuredClone(skilled);
  delete legacy.assessment.taskPassed;
  assert.equal(compare(baselineRun, legacy).comparable, false, 'result without task outcome');
  assert.equal(compare(baselineRun, { ...skilled, lift: false }).comparable, false, 'skill arm run on the skill-naming prompt');
  const selfReported = structuredClone(baselineRun);
  selfReported.assessment.selection.noSkillReadVerified = null;
  assert.equal(compare(selfReported, skilled).warnings.length, 1);
  console.log('ok paired eval comparison rejects incompatible or unpinned results');
  console.log('ok skill-lift comparison matches the shared task and rejects contaminated or legacy baselines');
  console.log('ok series comparison reports pass rates and rejects incomplete or mixed series');
}

if (process.argv[2] === '--self-test') selfTest();
else if (process.argv.length !== 4) {
  console.error('Usage: node scripts/compare-host-evals.js <before.json> <after.json> | --self-test');
  process.exitCode = 2;
} else {
  try {
    const result = compare(...process.argv.slice(2).map(file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))));
    console.log(JSON.stringify(result, null, 2));
    if (!result.comparable) process.exitCode = 2;
  } catch (error) {
    console.error('ERROR: ' + error.message);
    process.exitCode = 2;
  }
}
