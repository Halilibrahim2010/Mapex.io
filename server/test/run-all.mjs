// Birleşik test çalıştırıcısı: tüm birim/başsız testler + izole sunucu
// gerektiren uçtan uca testler. Sunucuyu kendisi geçici bir portta ve geçici
// admin kopyasıyla başlatır; shared/adminSettings.json'a dokunulmaz.
//
// Kullanım:
//   node test/run-all.mjs          # hepsi
//   node test/run-all.mjs --unit   # yalnızca sunucu gerektirmeyenler
//   node test/run-all.mjs --e2e    # yalnızca sunucu gerektirenler
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(__dirname, '..');
const root = path.join(serverDir, '..');

const UNIT_TESTS = [
  'assets.test.mjs',
  'client-imports.mjs',
  'gameplay.test.mjs',
  'world-collision.test.mjs',
  'events-ui.test.mjs',
  'weather.test.mjs',
  'blood-moon.test.mjs',
  'menu.test.mjs',
  'time-skip.test.mjs',
  'settings.test.mjs',
  'commands.test.mjs',
  'auth.test.mjs',
  'chat.test.mjs',
  'pickup-feedback.test.mjs',
  'ui-layout.test.mjs',
  'inventory-controls.test.mjs',
  'tutorial.test.mjs',
  'accounts-file.test.mjs',
  'trade.test.mjs',
  'trade-panel.test.mjs',
  'world-content.test.mjs',
  'wildlife.test.mjs',
  'archery.test.mjs',
  'weapons.test.mjs',
  'tent.test.mjs',
  'cooking.test.mjs',
  'golden-fish.test.mjs',
  'minimap.test.mjs',
  'frost.test.mjs',
  'shop-paging.test.mjs',
  'achievements-paging.test.mjs',
  'help-paging.test.mjs',
  'durability-ui.test.mjs',
  'achievement-progress.test.mjs',
  'consume-cooldown.test.mjs',
  'sand-wraith.test.mjs',
  'durability-warn.test.mjs',
  'low-health-overlay.test.mjs',
  'fishing-lure.test.mjs',
  'local-enemy-weather.test.mjs',
  'enemy-kill-feedback.test.mjs',
  'combat-feedback.test.mjs',
  'knockback.test.mjs',
  'local-enemy-anim.test.mjs',
  'local-enemy-leaving.test.mjs',
  'particle-biome.test.mjs',
  'offline-hurt-feedback.test.mjs',
  'polish.test.mjs',
  'performance.test.mjs',
  'enemy-philosophy.test.mjs',
  'security-rules.test.mjs',
  'bestiary.test.mjs',
  'map-ping.test.mjs',
  'ember-totem.test.mjs',
  'flame-oil.test.mjs',
  'wolf.test.mjs',
  'drop-eviction.test.mjs',
  'wildlife-codex.test.mjs',
  'ember-lantern.test.mjs'
];

const E2E_TESTS = [
  'flow.test.js',
  'e2e-harvest.mjs',
  'e2e-sync.mjs',
  'e2e-chat.mjs',
  'e2e-chat-clients.mjs',
  'e2e-auth.mjs',
  'e2e-commands.mjs',
  'e2e-gameplay.mjs',
  'e2e-trade.mjs',
  'e2e-wildlife.mjs',
  'e2e-map-ping.mjs',
  'http-assets.mjs',
  'auth-http.mjs'
];

const args = new Set(process.argv.slice(2));
const runUnit = !args.has('--e2e') || args.has('--unit');
const runE2e = !args.has('--unit') || args.has('--e2e');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function runTest(file, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(__dirname, file)], {
      cwd: serverDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d.toString(); });
    child.stderr.on('data', (d) => { output += d.toString(); });
    child.on('close', (code) => {
      resolve({ file, code: code || 0, output, ms: Date.now() - started });
    });
  });
}

function waitForServer(url, timeoutMs = 8000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url + '/');
        if (res.status < 500) return resolve();
      } catch (error) { /* henüz açılmadı */ }
      if (Date.now() - started > timeoutMs) return reject(new Error('sunucu başlatılamadı: ' + url));
      setTimeout(attempt, 100);
    };
    attempt();
  });
}

async function startServer(port, adminFile, worldStateFile, accountFile) {
  const child = spawn(process.execPath, [path.join(serverDir, 'server.js')], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      MAPEX_ADMIN_FILE: adminFile,
      MAPEX_WORLD_FILE: worldStateFile,
      MAPEX_ACCOUNT_FILE: accountFile,
      MAPEX_ALLOW_TEST_HOOKS: '1'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  const url = `http://localhost:${port}`;
  try {
    await waitForServer(url);
  } catch (error) {
    child.kill();
    throw new Error(error.message + '\n' + log);
  }
  return { child, url, getLog: () => log };
}

async function main() {
  let failed = 0;
  const summary = [];
  const envBase = { ...process.env };

  if (runUnit) {
    console.log('\n== Birim / başsız testler ==');
    for (const file of UNIT_TESTS) {
      const result = await runTest(file, envBase);
      summary.push(result);
      console.log(`${result.code === 0 ? 'PASS' : 'FAIL'}  ${file} (${result.ms} ms)`);
      if (result.code !== 0) {
        failed++;
        console.log(result.output);
      }
    }
  }

  if (runE2e) {
    console.log('\n== Uçtan uca testler (izole sunucu) ==');
    const port = await getFreePort();
    const adminFile = path.join(os.tmpdir(), `mapex-runner-admin-${process.pid}.json`);
    const worldStateFile = path.join(os.tmpdir(), `mapex-runner-world-${process.pid}.json`);
    const accountFile = path.join(os.tmpdir(), `mapex-runner-accounts-${process.pid}.json`);
    try { fs.unlinkSync(worldStateFile); } catch (error) { /* yoksay */ }
    try { fs.unlinkSync(accountFile); } catch (error) { /* yoksay */ }
    const sourceAdmin = path.join(root, 'shared', 'adminSettings.json');
    let initialAdmin = { admins: [], blocked: [] };
    try {
      initialAdmin = JSON.parse(fs.readFileSync(sourceAdmin, 'utf8'));
    } catch (error) { /* varsayılan */ }
    fs.writeFileSync(adminFile, JSON.stringify(initialAdmin, null, 2) + '\n');
    const server = await startServer(port, adminFile, worldStateFile, accountFile);
    const env = {
      ...envBase,
      SERVER_URL: server.url,
      BASE_URL: server.url,
      MAPEX_ADMIN_FILE: adminFile,
      MAPEX_WORLD_FILE: worldStateFile,
      MAPEX_ALLOW_TEST_HOOKS: '1'
    };
    try {
      for (const file of E2E_TESTS) {
        const result = await runTest(file, env);
        summary.push(result);
        console.log(`${result.code === 0 ? 'PASS' : 'FAIL'}  ${file} (${result.ms} ms)`);
        if (result.code !== 0) {
          failed++;
          console.log(result.output);
        }
      }
    } finally {
      try { server.child.kill(); } catch (error) { /* yoksay */ }
      try { fs.unlinkSync(adminFile); } catch (error) { /* yoksay */ }
      try { fs.unlinkSync(worldStateFile); } catch (error) { /* yoksay */ }
      try { fs.unlinkSync(accountFile); } catch (error) { /* yoksay */ }
    }
  }

  const total = summary.length;
  console.log(`\n${total - failed}/${total} test dosyası geçti`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error('Test çalıştırıcı hatası:', error.message);
  process.exit(1);
});
