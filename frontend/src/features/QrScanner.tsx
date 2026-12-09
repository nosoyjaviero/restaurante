import { useEffect, useRef, useState } from "react";
import { BrowserMultiFormatReader } from "@zxing/browser";
import { X } from "lucide-react";

type Props = {
  title: string;
  description: string;
  onScan: (value: string) => void;
  onClose: () => void;
};

function QrScanner({ title, description, onScan, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const [error, setError] = useState("");
  onScanRef.current = onScan;
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!videoRef.current) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("El navegador bloquea la cámara en esta dirección. Abre Mesa usando el enlace HTTPS de la red local y acepta la advertencia de certificado la primera vez.");
      return;
    }
    let active = true;
    let controls: { stop: () => void } | undefined;
    const reader = new BrowserMultiFormatReader();
    void reader.decodeFromConstraints(
      { video: { facingMode: { ideal: "environment" } } },
      videoRef.current,
      (result, _decodeError, scannerControls) => {
      controls = scannerControls;
      if (!active || !result) return;
      active = false;
      controls.stop();
      onScanRef.current(result.getText());
      onCloseRef.current();
    }).then((scannerControls) => {
      controls = scannerControls;
      if (!active) controls.stop();
    }).catch((cameraError: unknown) => {
      if (!active) return;
      const errorName = cameraError instanceof Error ? cameraError.name : "";
      if (errorName === "NotAllowedError" || errorName === "PermissionDeniedError") {
        setError("No se concedió permiso para usar la cámara. Actívalo en los ajustes del navegador y vuelve a intentarlo.");
      } else if (errorName === "NotFoundError" || errorName === "DevicesNotFoundError") {
        setError("No se encontró una cámara disponible en este dispositivo.");
      } else if (errorName === "NotReadableError" || errorName === "TrackStartError") {
        setError("La cámara está ocupada por otra aplicación. Ciérrala y vuelve a intentarlo.");
      } else {
        console.error("No se pudo iniciar la cámara para escanear el QR.", cameraError);
        setError("No se pudo iniciar la cámara. Comprueba los permisos del navegador y vuelve a intentarlo.");
      }
    });
    return () => {
      active = false;
      controls?.stop();
    };
  }, []);

  return <div className="scanner-backdrop" role="presentation" onClick={onClose}>
    <section className="scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="qr-scanner-title" onClick={(event) => event.stopPropagation()}>
      <header><div><h2 id="qr-scanner-title">{title}</h2><p>{description}</p></div><button className="icon-button" onClick={onClose} aria-label="Cerrar escáner"><X size={18} /></button></header>
      <video ref={videoRef} className="scanner-video" muted playsInline />
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="scanner-hint">Se requiere permiso de cámara y conexión HTTPS. Si aparece una advertencia de certificado de Mesa, continúa al sitio para habilitar la cámara.</p>
    </section>
  </div>;
}

export default QrScanner;
