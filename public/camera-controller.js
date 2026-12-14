(function exposeCameraController(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.createCampusCameraController = factory;
}(globalThis, function createCampusCameraController(options) {
  const { mediaDevices, storage, Scanner, mountId, onScan, onStatus, onCameras } = options;
  const storageKey = 'campushub.attendance.cameraId';
  let cameras = [];
  let selectedId = '';
  let scanner = null;
  let running = false;
  let starting = false;
  let startGeneration = 0;

  function status(message, kind = 'info') { if (onStatus) onStatus(message, kind); }
  function rememberedCamera() { try { return storage?.getItem(storageKey) || ''; } catch { return ''; } }
  function rememberCamera(deviceId) { try { storage?.setItem(storageKey, deviceId); } catch {} }

  function cameraError(error) {
    const name = error?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'Camera permission was denied. Allow camera access in your browser settings and try again.';
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No camera is available. Connect a webcam and refresh the camera list.';
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'The camera is unavailable or already in use by another application.';
    if (name === 'OverconstrainedError' || name === 'NotFoundException') return 'That camera is no longer available. Refresh the camera list and select another.';
    return 'Could not access the camera. Check its connection and browser permissions.';
  }

  async function requestPermission() {
    if (!mediaDevices?.getUserMedia) throw Object.assign(new Error('Camera access is not supported by this browser. Use a modern browser on localhost or HTTPS.'), { kind: 'unsupported' });
    let stream;
    try { stream = await mediaDevices.getUserMedia({ video: true, audio: false }); }
    catch (error) { throw Object.assign(new Error(cameraError(error)), { kind: 'permission', cause: error }); }
    for (const track of stream.getTracks()) track.stop();
  }

  async function refresh(askPermission = true) {
    if (!mediaDevices?.enumerateDevices) throw Object.assign(new Error('Camera detection is not supported by this browser. Use a modern browser on localhost or HTTPS.'), { kind: 'unsupported' });
    if (askPermission) await requestPermission();
    const devices = await mediaDevices.enumerateDevices();
    cameras = devices.filter((device) => device.kind === 'videoinput').map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Camera ${index + 1}`
    }));

    const remembered = rememberedCamera();
    if (selectedId && cameras.some((camera) => camera.deviceId === selectedId)) {
      // Keep the current selection after an in-place refresh.
    } else if (remembered && cameras.some((camera) => camera.deviceId === remembered)) selectedId = remembered;
    else selectedId = cameras[0]?.deviceId || '';

    if (!cameras.length && running) await stop();
    if (selectedId) rememberCamera(selectedId);
    onCameras?.(cameras.slice(), selectedId);
    return cameras.slice();
  }

  function select(deviceId) {
    if (!cameras.some((camera) => camera.deviceId === deviceId)) throw Object.assign(new Error('That camera is no longer available. Refresh the camera list.'), { kind: 'missing' });
    selectedId = deviceId;
    rememberCamera(selectedId);
    return selectedId;
  }

  async function stop() {
    startGeneration += 1;
    const previous = scanner;
    scanner = null;
    running = false;
    starting = false;
    if (previous) {
      try { await previous.stop(); } catch {}
      try { previous.clear(); } catch {}
    }
  }

  async function start(onDecoded = onScan) {
    if (!selectedId || !cameras.some((camera) => camera.deviceId === selectedId)) {
      throw Object.assign(new Error('Select an available camera, then try again.'), { kind: 'missing' });
    }
    if (typeof Scanner !== 'function') throw Object.assign(new Error('The QR scanner could not be loaded. Refresh the page and try again.'), { kind: 'unsupported' });
    if (starting) return;
    starting = true;
    const generation = ++startGeneration;
    const previous = scanner;
    scanner = null;
    running = false;
    if (previous) {
      try { await previous.stop(); } catch {}
      try { previous.clear(); } catch {}
    }
    let instance;
    try {
      instance = new Scanner(mountId);
      scanner = instance;
      await instance.start({ deviceId: { exact: selectedId } }, { fps: 10, qrbox: { width: 250, height: 250 } }, (decoded) => onDecoded?.(decoded), () => {});
      if (scanner !== instance || generation !== startGeneration) {
        try { await instance.stop(); } catch {}
        try { instance.clear(); } catch {}
        return;
      }
      running = true;
      status(`Scanning with ${cameras.find((camera) => camera.deviceId === selectedId)?.label || 'selected camera'}.`, 'active');
    } catch (error) {
      try { instance?.clear(); } catch {}
      if (scanner === instance) { scanner = null; running = false; }
      throw Object.assign(new Error(cameraError(error)), { kind: 'camera', cause: error });
    } finally {
      if (generation === startGeneration) starting = false;
    }
  }

  async function switchCamera(onDecoded = onScan) {
    await stop();
    if (!cameras.length) await refresh(false);
    if (!cameras.length) throw Object.assign(new Error('No camera is available. Connect a webcam and refresh the camera list.'), { kind: 'missing' });
    const currentIndex = cameras.findIndex((camera) => camera.deviceId === selectedId);
    const next = cameras[(currentIndex + 1 + cameras.length) % cameras.length];
    select(next.deviceId);
    await start(onDecoded);
    return next;
  }

  function onDeviceChange() {
    const previousSelection = selectedId;
    refresh(false).then((updated) => {
      if ((running || starting) && !updated.some((camera) => camera.deviceId === previousSelection)) {
        stop();
        status('The selected camera was disconnected. Choose another camera and start the scanner again.', 'error');
      }
      if (!updated.length) status('No camera is available. Connect a webcam and refresh the camera list.', 'error');
    }).catch(() => status('Could not refresh the camera list. Try refreshing the scanner.', 'error'));
  }

  mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

  return {
    refresh,
    select,
    start,
    stop,
    switchCamera,
    get cameras() { return cameras.slice(); },
    get selectedId() { return selectedId; },
    get running() { return running; },
    get starting() { return starting; },
    dispose() { mediaDevices?.removeEventListener?.('devicechange', onDeviceChange); return stop(); },
    cameraError
  };
}));
