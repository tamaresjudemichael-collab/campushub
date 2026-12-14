const assert = require('node:assert/strict');
const createCameraController = require('../public/camera-controller');

function makeHarness(options = {}) {
  const listeners = new Map();
  const tracks = [];
  const storageValues = new Map(options.storageValues || []);
  const starts = [];
  const scanners = [];
  const statuses = [];
  let devices = options.devices || [
    { kind: 'videoinput', deviceId: 'built-in-camera', label: 'Integrated Camera' },
    { kind: 'videoinput', deviceId: 'usb-camera', label: 'USB Camera' }
  ];
  const mediaDevices = {
    async getUserMedia() {
      if (options.permissionError) throw options.permissionError;
      return { getTracks: () => [{ stop: () => tracks.push('stopped') }] };
    },
    async enumerateDevices() { return devices; },
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
    disconnect(nextDevices) { devices = nextDevices; listeners.get('devicechange')?.(); }
  };
  class FakeScanner {
    constructor(mountId) { this.mountId = mountId; this.stopCount = 0; this.clearCount = 0; scanners.push(this); }
    async start(camera, _config, onScan) { starts.push(camera); this.onScan = onScan; if (options.scannerError) throw options.scannerError; }
    async stop() { this.stopCount += 1; }
    clear() { this.clearCount += 1; }
  }
  const controller = createCameraController({
    mediaDevices,
    storage: { getItem: (key) => storageValues.get(key) || null, setItem: (key, value) => storageValues.set(key, value) },
    Scanner: options.noScanner ? undefined : FakeScanner,
    mountId: 'qr-reader',
    onStatus: (message, kind) => statuses.push({ message, kind })
  });
  return { controller, mediaDevices, tracks, storageValues, starts, scanners, statuses };
}

async function main() {
  const app = makeHarness({ storageValues: [['campushub.attendance.cameraId', 'usb-camera']] });
  const cameras = await app.controller.refresh(true);
  assert.equal(cameras.length, 2);
  assert.equal(cameras[0].label, 'Integrated Camera');
  assert.equal(app.controller.selectedId, 'usb-camera', 'remembers the last selected camera');
  assert.equal(app.tracks.length, 1, 'stops the temporary permission stream');
  await app.controller.start((value) => assert.equal(value, 'opaque-scan-value'));
  assert.deepEqual(app.starts[0], { deviceId: { exact: 'usb-camera' } });
  app.scanners[0].onScan('opaque-scan-value');
  const switched = await app.controller.switchCamera();
  assert.equal(switched.deviceId, 'built-in-camera');
  assert.equal(app.scanners[0].stopCount, 1, 'stops the previous camera before switching');
  assert.equal(app.controller.selectedId, 'built-in-camera');
  assert.equal(app.storageValues.get('campushub.attendance.cameraId'), 'built-in-camera');
  await app.controller.stop();
  assert.equal(app.controller.running, false);

  await app.controller.select('usb-camera');
  await app.controller.start();
  app.mediaDevices.disconnect([{ kind: 'videoinput', deviceId: 'built-in-camera', label: 'Integrated Camera' }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(app.controller.running, false, 'stops if the active camera disconnects');
  assert.ok(app.statuses.some((item) => item.message.includes('disconnected')));
  await app.controller.dispose();

  const denied = makeHarness({ permissionError: Object.assign(new Error('Denied'), { name: 'NotAllowedError' }) });
  await assert.rejects(denied.controller.refresh(true), /permission was denied/i);
  await denied.controller.dispose();

  const unavailable = makeHarness({ devices: [] });
  assert.equal((await unavailable.controller.refresh(false)).length, 0);
  await assert.rejects(unavailable.controller.start(), /select an available camera/i);
  await unavailable.controller.dispose();

  const busyCamera = makeHarness({ scannerError: Object.assign(new Error('In use'), { name: 'NotReadableError' }) });
  await busyCamera.controller.refresh(false);
  await assert.rejects(busyCamera.controller.start(), /already in use/i);
  await busyCamera.controller.dispose();

  const unsupported = createCameraController({ mediaDevices: undefined, storage: undefined, Scanner: undefined, mountId: 'reader' });
  await assert.rejects(unsupported.refresh(), /not supported/i);
  await unsupported.dispose();
  console.log('Phase 7 mocked camera checks passed: permission stream cleanup, camera enumeration/selection, switch/stop, local preference, disconnect, permission denial, missing camera, busy camera, and unsupported browser.');
}

main().catch((error) => { console.error(`Phase 7 camera check failed: ${error.message}`); process.exitCode = 1; });
