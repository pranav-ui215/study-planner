"use client";

import { X } from "lucide-react";

interface PagePreviewModalProps {
  title: string;
  subtitle?: string;
  dataUrl: string;
  onClose: () => void;
}

export function PagePreviewModal({ title, subtitle, dataUrl, onClose }: PagePreviewModalProps) {
  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <strong>{title}</strong>
            {subtitle ? <div style={{ fontSize: "0.78rem", color: "#64748b" }}>{subtitle}</div> : null}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close preview">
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
