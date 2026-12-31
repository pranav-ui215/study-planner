"use client";

import { X } from "lucide-react";
import { useEffect } from "react";

interface PagePreviewModalProps {
  title: string;
  subtitle?: string;
  dataUrl: string;
  onClose: () => void;
}

export function PagePreviewModal({ title, subtitle, dataUrl, onClose }: PagePreviewModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <strong>{title}</strong>
            {subtitle ? <div className="muted-note">{subtitle}</div> : null}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close preview" autoFocus>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <img src={dataUrl} alt={title} />
        </div>
      </div>
    </div>
  );
}
