// Run against the debug reference host, with a file-mode export waiting in its inbox.
// The reference page uses the raw transport. Exercise the actual client on the same WebView.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const serial = process.argv[2];
if (!/^emulator-\d+$/.test(serial)) throw new Error('Pass the Android emulator serial.');
const adb = (...args) =>
  execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 5000 }).trim();
const pid = adb('shell', 'pidof', 'org.mieweb.cordovahost');
if (!/^\d+$/.test(pid)) throw new Error('Open the Cordova reference host first.');

// This function runs in the WebView. Keep the result for manual checks after the test.
async function checkFiles(pulse) {
  const account = { serverOrigin: 'https://host.test', userId: 'host-test' };
  await pulse.configure({ hostName: 'Host test', uploadMode: 'file' });
  const { namespace } = await pulse.setAccount(account);
  const result = (await pulse.pendingResults()).find((r) => r.status === 'completed' && r.export);
  if (!result) throw new Error('Export a short clip in file mode and leave it unacknowledged.');

  async function check(url, status, type) {
    const response = await fetch(url);
    if (response.status !== status) throw new Error(url + ' returned ' + response.status);
    if (type && response.headers.get('Content-Type') !== type) throw new Error('Bad MIME ' + url);
    return response;
  }

  const video = await check(result.export.webUrl, 200, 'video/mp4');
  const bytes = await video.arrayBuffer();
  if (bytes.byteLength !== result.export.bytes) throw new Error('Incomplete MP4');
  const project = await check(result.project.webUrl, 200, 'application/json');
  const document = await project.json();
  if (document.format !== 'pulse-project' || document.version !== 2) {
    throw new Error('Expected a v2 project');
  }

  const root = '/__pulsekit__/' + namespace + '/';
  for (const path of ['account.json', 'catalog.json', 'results/' + result.requestId + '.json']) {
    await check(root + path, 404);
  }
  await pulse.setAccount(null);
  try {
    await check(result.export.webUrl, 404);
  } finally {
    await pulse.setAccount(account);
  }
  await check(result.project.webUrl, 200, 'application/json');

  // The facade keeps the first occurrence of a JSON key. The file handler must see the
  // same sign-out, even though the standard Android JSONObject parser keeps the last.
  const reply = await window.PulseKit.call(
    '{"v":1,"callId":"duplicate","args":{},"method":"setAccount","method":"prewarm",' +
      '"client":{"contract":{"major":1,"minor":1},"version":"host-test"}}',
  );
  try {
    if (JSON.parse(reply).result?.namespace !== null) throw new Error('Expected sign-out');
    await check(result.export.webUrl, 404);
  } finally {
    await pulse.setAccount(account);
  }
  return { requestId: result.requestId, bytes: bytes.byteLength };
}

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../../packages/pulse-embed/src/index.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'PulseClientTest',
  write: false,
});

const port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
let socket;
try {
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json());
  const page = pages.find((p) => p.url === 'https://localhost/index.html');
  if (!page) throw new Error('Expected the debug host at https://localhost/index.html');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  const result = await new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(20000);
    deadline.onabort = () => reject(new Error('WebView timed out'));
    socket.onerror = () => reject(new Error('WebView connection failed'));
    socket.onopen = () => {
      const expression =
        bundle.outputFiles[0].text + '\n(' + checkFiles + ')(PulseClientTest.getPulse())';
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      );
    };
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.id !== 1) return;
      const details = reply.result?.exceptionDetails;
      const error = reply.error?.message ?? details?.exception?.description ?? details?.text;
      if (error) reject(new Error(error));
      else resolve(reply.result.result.value);
    };
  });
  console.log('Cordova Android export and account isolation passed', result);
} finally {
  // Restore the page's original raw event subscription even if a check failed.
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 2, method: 'Page.reload' }));
  }
  socket?.close();
  adb('forward', '--remove', 'tcp:' + port);
}
