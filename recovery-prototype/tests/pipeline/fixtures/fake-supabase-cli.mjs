#!/usr/bin/env node
// Offline stand-in for the Supabase CLI in the Stage 3A deployment rehearsal. Records every call; refuses a token
// other than the deployment token; checks that each deployed function is in the project directory with the JWT check
// on. Failure injection (FAKE_CLI_FAIL): init | list | deploy:<fn> | inactive:<fn> | nojwt:<fn>.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STATE = process.env.FAKE_CLI_STATE;
const s = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { deployed: {}, calls: [] };
const args = process.argv.slice(2);
const wd = args[args.indexOf('--workdir') + 1];
const fail = process.env.FAKE_CLI_FAIL ?? '';
const save = () => writeFileSync(STATE, JSON.stringify(s));
s.calls.push({ args: args.filter((a, i) => a !== '--workdir' && args[i - 1] !== '--workdir'), token: process.env.SUPABASE_ACCESS_TOKEN === process.env.FAKE_CLI_TOKEN ? 'deploy' : 'OTHER' });
save();
if (process.env.SUPABASE_ACCESS_TOKEN !== process.env.FAKE_CLI_TOKEN) { console.error('Unauthorized: invalid access token'); process.exit(1); }
// like the real CLI 2.117.0 (run #85): init takes no --project-ref; every other command needs the staging project
if (args[0] === 'init' && args.includes('--project-ref')) { console.error('{"_tag":"Error","error":{"code":"UnrecognizedOption","message":"Unrecognized flag: --project-ref in command supabase init"}}'); process.exit(1); }
if (args[0] !== 'init' && args[args.indexOf('--project-ref') + 1] !== 'aqwdwswpmbnzmkvyuqil') { console.error('wrong project'); process.exit(1); }
if (args[0] === 'init') {
  if (fail === 'init') { console.error('init failed'); process.exit(1); }
  mkdirSync(join(wd, 'supabase'), { recursive: true }); writeFileSync(join(wd, 'supabase', 'config.toml'), 'project_id = "x"\n'); process.exit(0);
}
if (args[0] === 'functions' && args[1] === 'list') {
  // the real CLI 2.117.0 (traced offline): GET …/functions, then GET …/projects/<ref>; on a refusal it prints the API
  // status and body, then a generic hint line
  if (args.includes('--debug')) console.error('2026/12/01 00:00:00 HTTP GET: https://api.supabase.com/v1/projects/aqwdwswpmbnzmkvyuqil/functions');
  if (fail === 'list') {
    console.error(`unexpected list functions status 403: {"message":"Your account does not have the necessary privileges to access this endpoint."} (token ${process.env.SUPABASE_ACCESS_TOKEN}, Authorization: Bearer ${process.env.SUPABASE_ACCESS_TOKEN})`);
    console.error('Try rerunning the command with --debug to troubleshoot the error.'); process.exit(1);
  }
  console.log(JSON.stringify(Object.entries(s.deployed).map(([slug, version]) => ({ slug, name: slug, version,
    status: fail === `inactive:${slug}` ? 'INACTIVE' : 'ACTIVE', verify_jwt: fail !== `nojwt:${slug}` }))));
  process.exit(0);
}
if (args[0] === 'functions' && args[1] === 'deploy') {
  const fn = args[2];
  if (fail === `deploy:${fn}`) { console.error(`Error: failed to deploy ${fn}: bundling error`); process.exit(1); }
  const toml = readFileSync(join(wd, 'supabase', 'config.toml'), 'utf8');
  if (!existsSync(join(wd, 'supabase', 'functions', fn, 'index.ts')) || !existsSync(join(wd, 'supabase', 'functions', '_shared'))) { console.error('function source missing'); process.exit(1); }
  if (!toml.includes(`[functions.${fn}]\nverify_jwt = true`) || !args.includes('--use-api')) { console.error('JWT check not on or not --use-api'); process.exit(1); }
  s.deployed[fn] = (s.deployed[fn] ?? 0) + 1; save();
  console.log(`Deployed Function ${fn}`); process.exit(0);
}
console.error(`unknown command ${args.join(' ')}`); process.exit(1);
