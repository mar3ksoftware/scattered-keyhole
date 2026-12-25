import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { canShareScreen, createMeshShareController, type MeshShareDeps } from './screen-share';

type FakeTrack = {
  readonly id: string;
  enabled: boolean;
  stopped: boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  stop: () => void;
};

function fakeTrack(id: string): FakeTrack {
  const listeners = new Map<string, () => void>();
  return {
    id,
    enabled: true,
    stopped: false,
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    stop() {
      this.stopped = true;
    },
    // Test seam: fire the OS "ended" event.
    fire(type: string): void {
      listeners.get(type)?.();
    },
  } as FakeTrack;
}

function asTrack(track: FakeTrack): MediaStreamTrack {
  return track as unknown as MediaStreamTrack;
}

function streamOf(...tracks: FakeTrack[]): MediaStream {
  return { getVideoTracks: () => tracks.map(asTrack) } as unknown as MediaStream;
}

type Recorder = {
  readonly deps: MeshShareDeps;
  readonly replacements: (string | null)[];
  readonly swaps: readonly (readonly [string | null, string | null])[];
  readonly sharingChanges: boolean[];
  readonly cameraAcquires: () => number;
  readonly errors: string[];
};

function recorder(camera: FakeTrack): Recorder {
  const screen = fakeTrack('screen');
  const replacements: (string | null)[] = [];
  const swaps: (readonly [string | null, string | null])[] = [];
  const sharingChanges: boolean[] = [];
  const errors: string[] = [];
  let acquires = 0;
  let current: FakeTrack = camera;

  const deps: MeshShareDeps = {
    targets: () => [
      {
        replaceTrack: async (track) => {
          replacements.push(track === null ? null : (track as unknown as FakeTrack).id);
        },
      },
    ],
    getDisplayMedia: async () => streamOf(screen),
    acquireCamera: async () => {
      acquires += 1;
      // Every acquire hands back a fresh camera (a stopped one is dead).
      current = fakeTrack(`camera${acquires + 1}`);
      return streamOf(current);
    },
    currentLocalVideo: () => asTrack(current),
    onLocalStreamTrack: (next, previous) => {
      swaps.push([
        next === null ? null : (next as unknown as FakeTrack).id,
        previous === null ? null : (previous as unknown as FakeTrack).id,
      ]);
    },
    onSharingChange: (sharing) => sharingChanges.push(sharing),
    onError: (message) => errors.push(message),
  };

  return {
    deps,
    replacements,
    swaps,
    sharingChanges,
    cameraAcquires: () => acquires,
    errors,
    // Expose the screen track for the ended-event test.
    ...({ screen } as object),
  } as Recorder & { screen: FakeTrack };
}

// Node has no getDisplayMedia — stub navigator for the duration of a test.
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function stubShareSupport(): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getDisplayMedia: async () => streamOf(fakeTrack('screen')) } },
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  if (originalNavigator !== undefined) {
    Object.defineProperty(globalThis, 'navigator', originalNavigator);
  }
});

test('start swaps the screen onto every sender and stops the camera', async () => {
  stubShareSupport();
  const camera = fakeTrack('camera1');
  const r = recorder(camera);
  const controller = createMeshShareController(r.deps);

  assert.equal(controller.sharing, false);
  const started = await controller.start();
  assert.equal(started, true);
  assert.equal(controller.sharing, true);
  assert.deepEqual(r.replacements, ['screen'], 'the sender now carries the screen');
  assert.deepEqual(r.swaps, [['screen', 'camera1']], 'the local stream renders the screen');
  assert.equal(camera.stopped, true, 'the camera hardware is released while sharing');
  assert.deepEqual(r.sharingChanges, [true]);
  assert.deepEqual(r.errors, []);
});

test('stop re-acquires the camera and swaps it back', async () => {
  stubShareSupport();
  const camera = fakeTrack('camera1');
  const r = recorder(camera);
  const controller = createMeshShareController(r.deps);

  await controller.start();
  await controller.stop();

  assert.equal(controller.sharing, false);
  assert.equal(r.cameraAcquires(), 1, 'exactly one camera re-acquire on stop');
  assert.deepEqual(r.replacements, ['screen', 'camera2'], 'the fresh camera replaces the screen');
  assert.deepEqual(
    r.swaps,
    [
      ['screen', 'camera1'],
      ['camera2', 'screen'],
    ],
    'the local stream goes back to a live camera track',
  );
  const screen = (r as unknown as { screen: FakeTrack }).screen;
  assert.equal(screen.stopped, true, 'the screen track is released');
  assert.deepEqual(r.sharingChanges, [true, false]);
});

test('the OS share bar ending the track runs the full stop path', async () => {
  stubShareSupport();
  const r = recorder(fakeTrack('camera1'));
  const controller = createMeshShareController(r.deps);
  const screen = (r as unknown as { screen: FakeTrack }).screen;

  await controller.start();
  screen.fire('ended');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(controller.sharing, false);
  assert.equal(r.cameraAcquires(), 1, 'the camera comes back after the OS stop');
  assert.deepEqual(r.sharingChanges, [true, false]);
});

test('abort kills the screen without re-acquiring the camera', async () => {
  stubShareSupport();
  const r = recorder(fakeTrack('camera1'));
  const controller = createMeshShareController(r.deps);
  const screen = (r as unknown as { screen: FakeTrack }).screen;

  await controller.start();
  controller.abort();

  assert.equal(controller.sharing, false);
  assert.equal(screen.stopped, true);
  assert.equal(r.cameraAcquires(), 0, 'teardown must not touch the camera');
});

test('cancelling the OS picker is not an error path', async () => {
  stubShareSupport();
  const r = recorder(fakeTrack('camera1'));
  const failing: MeshShareDeps = {
    ...r.deps,
    getDisplayMedia: async () => {
      throw new Error('NotAllowedError');
    },
  };
  const controller = createMeshShareController(failing);
  assert.equal(await controller.start(), false);
  assert.equal(controller.sharing, false);
  assert.deepEqual(r.errors, [], 'a cancelled picker shows no error');
});

test('canShareScreen reflects the platform capability', () => {
  assert.equal(canShareScreen(), false, 'node has no display media API');
  stubShareSupport();
  assert.equal(canShareScreen(), true);
});
