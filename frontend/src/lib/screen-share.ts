// ── Mesh screen share (Item 13, decision 2) ───────────────────────────
// Camera replacement on the frozen signaling wire: `replaceTrack` keeps
// the same sender/m-line, so there is ZERO renegotiation. While sharing
// the camera track is stopped (hardware light off); on stop the camera is
// re-acquired and swapped back — a stopped track can never be reused.
// Where `getDisplayMedia` does not exist the UI hides the control and
// `start` resolves false without an error path.

export type ShareReplaceTarget = {
  readonly replaceTrack: (track: MediaStreamTrack | null) => Promise<void>;
};

export type MeshShareDeps = {
  // Resolved at call time so peers that joined mid-share are included.
  readonly targets: () => readonly ShareReplaceTarget[];
  readonly getDisplayMedia: () => Promise<MediaStream>;
  readonly acquireCamera: () => Promise<MediaStream>;
  // The video track the local MediaStream currently renders (camera, or the
  // screen while sharing) — the controller stops it after the swap.
  readonly currentLocalVideo: () => MediaStreamTrack | null;
  // Swaps the video track inside the local MediaStream the UI renders
  // (addTrack/removeTrack keeps <video srcObject=stream> in sync).
  readonly onLocalStreamTrack: (
    next: MediaStreamTrack | null,
    previous: MediaStreamTrack | null,
  ) => void;
  // Fires on every share-state transition — including a stop triggered by
  // the OS share bar — so observers never hold a stale flag.
  readonly onSharingChange?: ((sharing: boolean) => void) | undefined;
  readonly onError: (message: string) => void;
};

export type MeshShareController = {
  readonly sharing: boolean;
  readonly start: () => Promise<boolean>;
  readonly stop: () => Promise<void>;
  // Teardown path: kills the screen track without re-acquiring the camera
  // (used when the whole call ends — the local stream dies anyway).
  readonly abort: () => void;
  readonly dispose: () => void;
};

export function canShareScreen(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices !== undefined &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
}

export function createMeshShareController(deps: MeshShareDeps): MeshShareController {
  let screenTrack: MediaStreamTrack | null = null;
  let disposed = false;

  const replaceEverywhere = async (track: MediaStreamTrack | null): Promise<void> => {
    for (const target of deps.targets()) {
      try {
        await target.replaceTrack(track);
      } catch {
        // A peer whose connection just closed fails here; the remaining
        // targets still get the swap.
      }
    }
  };

  const onScreenEnded = (): void => {
    void stop();
  };

  const stop = async (): Promise<void> => {
    const screen = screenTrack;
    if (screen === null) return;
    screenTrack = null;
    screen.removeEventListener('ended', onScreenEnded);

    // Re-acquire the camera first so the swap never shows a dead track.
    let nextCamera: MediaStream | null = null;
    try {
      nextCamera = await deps.acquireCamera();
    } catch {
      deps.onError('Could not access camera or microphone.');
    }
    const cameraTrack = nextCamera?.getVideoTracks()[0] ?? null;
    await replaceEverywhere(cameraTrack);
    deps.onLocalStreamTrack(cameraTrack, screen);
    try {
      screen.stop();
    } catch {}
    deps.onSharingChange?.(false);
  };

  const start = async (): Promise<boolean> => {
    if (disposed) return false;
    if (screenTrack !== null) return true;
    if (!canShareScreen()) return false;
    let stream: MediaStream;
    try {
      stream = await deps.getDisplayMedia();
    } catch {
      return false; // user cancelled the picker — not an error path
    }
    const track = stream.getVideoTracks()[0];
    if (track === undefined) return false;

    const camera = deps.currentLocalVideo();
    screenTrack = track;
    track.addEventListener('ended', onScreenEnded);
    await replaceEverywhere(track);
    deps.onLocalStreamTrack(track, camera);
    // The camera is released while its frames are not being sent.
    if (camera !== null) {
      try {
        camera.stop();
      } catch {}
    }
    deps.onSharingChange?.(true);
    return true;
  };

  const abort = (): void => {
    const screen = screenTrack;
    screenTrack = null;
    if (screen !== null) {
      screen.removeEventListener('ended', onScreenEnded);
      try {
        screen.stop();
      } catch {}
    }
  };

  const dispose = (): void => {
    disposed = true;
    abort();
  };

  return {
    get sharing() {
      return screenTrack !== null;
    },
    start,
    stop,
    abort,
    dispose,
  };
}
