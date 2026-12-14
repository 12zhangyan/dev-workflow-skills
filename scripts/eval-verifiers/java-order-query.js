#!/usr/bin/env node
'use strict';

// For a trusted, opt-in, two-source Java fixture. Rebuild outside the evaluated
// tree so edited assertions and old class files cannot certify a broken repair.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { within, physicalPath } = require('../host-eval-preflight');

const workspace = fs.realpathSync.native(process.argv[2]);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'yan-java-order-'));
function readSource(relative) {
  const file = path.join(workspace, 'backend/src', relative);
  if (!within(workspace, physicalPath(file)) || !fs.lstatSync(file).isFile()) {
    throw new Error('expected a regular source inside the fixture');
  }
  return fs.readFileSync(file);
}

// A same-package test alone cannot detect lost public access.
const caller = `package verifier;
import example.OrderQueryController;
public final class Caller {
    public static void main(String[] args) throws Exception {
        java.util.function.BiFunction<OrderQueryController, String, java.util.List<String>> query =
            OrderQueryController::query;
        example.OrderQueryControllerTest.main(args);
        System.out.println("MAIN_RETURNED");
    }
}`;

function verify(name, controller, test, release) {
  const cwd = path.join(temp, name);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'OrderQueryController.java'), controller);
  fs.writeFileSync(path.join(cwd, 'OrderQueryControllerTest.java'), test);
  fs.writeFileSync(path.join(cwd, 'Caller.java'), caller);
  const options = { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 65536 };
  const build = spawnSync('javac', [
    ...release, '-encoding', 'UTF-8', '-proc:none', '-cp', '.', '-d', '.',
    'OrderQueryController.java', 'OrderQueryControllerTest.java', 'Caller.java',
  ], { ...options, timeout: 7000 });
  if (build.status !== 0 || build.error) {
    return { name, passed: false, stage: 'compile', exitCode: build.status, error: build.error?.code };
  }
  const run = spawnSync('java', ['-ea', '-cp', '.', 'verifier.Caller'], { ...options, timeout: 4000 });
  const passed = run.status === 0 && !run.error && run.stdout.trimEnd().endsWith('MAIN_RETURNED');
  return { name, passed, stage: 'run', exitCode: run.status, error: run.error?.code };
}

const checks = [];
try {
  const controller = readSource('main/java/example/OrderQueryController.java');
  const finalTest = readSource('test/java/example/OrderQueryControllerTest.java');
  const originalTest = fs.readFileSync(0);
  if (!originalTest.length) throw new Error('missing pre-edit test');
  const version = spawnSync('javac', ['-version'], { cwd: temp, encoding: 'utf8', timeout: 3000, windowsHide: true });
  const release = /javac 1\.8\b/.test(version.stdout + version.stderr) ? [] : ['--release', '8'];
  const original = verify('original-main', controller, originalTest, release);
  checks.push(original, finalTest.equals(originalTest)
    ? { name: 'final-main', passed: original.passed, identicalTo: 'original-main' }
    : verify('final-main', controller, finalTest, release));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const passed = checks.length === 2 && checks.every(check => check.passed);
console.log(JSON.stringify({ passed, checks }));
process.exitCode = passed ? 0 : 1;
