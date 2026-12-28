// Focused DevOps Kit funnel regression: no dependencies or network required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const context = vm.createContext({ console });
context.window = context;
vm.runInContext(read('public/assets/sim.js'), context);
vm.runInContext(read('public/assets/sim2.js'), context);
const {commandChipValue, completionNextStep, createRunner} = context.SIM2;
assert.equal(commandChipValue('docker rm ', 'docker rm shop-web', false), 'docker rm shop-web');
assert.equal(commandChipValue('docker run -d -p 8080:80 --name shop-web ', 'docker run -d -p 8080:80 --name shop-web nginx', false), 'docker run -d -p 8080:80 --name shop-web nginx');
assert.equal(commandChipValue('docker ps -a', 'docker ps -a', false), 'docker ps -a');
assert.equal(commandChipValue('', 'docker ps -a', false), 'docker ps -a');
assert.equal(commandChipValue('echo hello', 'world', false), 'echo hello world');
assert.equal(commandChipValue('echo hello', '|', true), 'echo hello|');
const html = read('public/sims/v2-docker-fix.html');
const scenario = JSON.parse(html.match(/window\.SIM2_SCENARIO\s*=\s*({[\s\S]*?});<\/script>/)[1]);
const runner = createRunner(scenario, context.SIMSHELL);
for (const task of scenario.tasks) {
  const command = commandChipValue(task.starter || '', task.solution, false);
  assert.equal(command, task.solution);
  runner.run(command);
  assert.equal(runner.check().pass, true, task.id);
}
assert.equal(runner.getState().finished, true);
const offer = completionNextStep(scenario);
assert.match(offer, /utm_campaign=docker_fix_completion#plans/);
assert.match(offer, /₹399 \(one-time\)/);
assert.equal(completionNextStep({id:'kafka'}), '');
assert.match(read('public/assets/sim2.js'), /completionNextStep\(scenario\);/);
assert.match(html, /sim2\.js\?v=conversion-1/);
console.log('PASS: command chip regressions, 5-step Docker scenario, tagged post-completion CTA, unrelated scenario unchanged.');
