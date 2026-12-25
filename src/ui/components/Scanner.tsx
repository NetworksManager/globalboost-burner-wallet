/**
 * Camera QR scanner. Uses the browser's own barcode detector where there is
 * one and jsQR everywhere else. Frames never leave the page.
 */
import { useEffect, useRef, useState } from 'react';
import { Sheet } from './ui';

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

export function Scanner({ onResult, onClose, title = 'Scan a code' }: { onResult: (text: string) => void; onClose: () => void; title?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open the camera. Paste the address instead.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped || !video.current) return stream.getTracks().forEach((t) => t.stop());
        video.current.srcObject = stream;
        await video.current.play();
        const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
        const native = Native ? new Native({ formats: ['qr_code'] }) : null;
        const jsqr = native ? null : (await import('jsqr')).default;
        const loop = async () => {
          if (stopped || !video.current) return;
          const v = video.current;
          try {
            if (v.videoWidth > 0) {
              let found: string | null = null;
              if (native) found = (await native.detect(v))[0]?.rawValue ?? null;
              else if (jsqr) {
                const scale = Math.min(1, 640 / v.videoWidth);
                canvas.width = Math.round(v.videoWidth * scale);
                canvas.height = Math.round(v.videoHeight * scale);
                const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
                ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                found = jsqr(img.data, img.width, img.height)?.data ?? null;
              }
              if (found) {
                stopped = true;
                onResult(found);
                return;
              }
            }
          } catch {
            /* a bad frame: try the next one */
          }
          timer = setTimeout(loop, 160);
        };
        void loop();
      } catch (e) {
        const name = (e as Error).name;
        setError(name === 'NotAllowedError' ? 'Camera access was not allowed. Allow it in the browser, or paste the address instead.' : (e as Error).message || 'The camera could not be opened.');
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <Sheet title={title} onClose={onClose}>
      {error ? (
        <p className="muted">{error}</p>
      ) : (
        <div className="scanner">
          <video ref={video} playsInline muted />
        </div>
      )}
      <p className="small faint center" style={{ marginTop: 12 }}>
        Addresses, payment requests, shared burners and private keys all work.
      </p>
    </Sheet>
  );
}
