// src/features/requests/components/SnipeAssetsPicker.tsx
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Laptop, X } from "lucide-react";
import { useMySnipeAssets } from "../hooks/useSnipeEquipo";

type Props = {
  selectedIds: number[];
  onChange: (ids: number[]) => void;

  accent: string;
};

const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: 9,
  fontWeight: 700,
  letterSpacing: 2,
  textTransform: "uppercase",
  color: "var(--txt-muted)",
  marginBottom: 7,
};

const noticeStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--txt-muted)",
  padding: "10px 13px",
  border: "1px dashed var(--border-subtle)",
  borderRadius: 6,
  lineHeight: 1.5,
};

export function SnipeEquipos({ selectedIds, onChange, accent }: Props) {
  const { data, isLoading, isError } = useMySnipeAssets();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Cerrar al hacer clic fuera o con Escape.
  useEffect(() => {
    if (!open) return;
    function onPointer(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node))
        setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const assets = data?.assets ?? [];
  const selected = assets.filter((a) => selectedIds.includes(a.id));

  function toggle(id: number) {
    onChange(
      selectedIds.includes(id)
        ? selectedIds.filter((x) => x !== id)
        : [...selectedIds, id],
    );
  }

  let body: React.ReactNode;
  if (isLoading) {
    body = <div style={noticeStyle}>Cargando tus equipos…</div>;
  } else if (isError || !data?.available) {
    body = (
      <div style={noticeStyle}>
        No cuentas con equipos asignados. Continua con tu solictud.
      </div>
    );
  } else if (assets.length === 0) {
    body = (
      <div style={noticeStyle}>
        No tienes equipos asignados en el inventario.
      </div>
    );
  } else {
    body = (
      <div ref={rootRef} style={{ position: "relative" }}>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          style={{
            width: "100%",
            minHeight: 42,
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            padding: "7px 13px",
            borderRadius: 6,
            cursor: "pointer",
            textAlign: "left",
            background: "transparent",
            color: "var(--txt)",
            fontFamily: "var(--font-body)",
            border: `1px solid ${open ? "rgba(0,200,255,0.4)" : "var(--border-subtle)"}`,
            transition: "border-color 0.15s",
          }}
        >
          {selected.length === 0 ? (
            <span style={{ fontSize: 13, color: "var(--txt-muted)", flex: 1 }}>
              Selecciona uno o más equipos
            </span>
          ) : (
            selected.map((a) => (
              <span
                key={a.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "3px 4px 3px 8px",
                  borderRadius: 4,
                  color: accent,
                  background: `${accent}14`,
                  border: `1px solid ${accent}35`,
                }}
              >
                {a.assetTag}
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`Quitar ${a.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(a.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      toggle(a.id);
                    }
                  }}
                  style={{
                    display: "inline-flex",
                    cursor: "pointer",
                    opacity: 0.7,
                    padding: 2,
                  }}
                >
                  <X size={11} />
                </span>
              </span>
            ))
          )}
          <ChevronDown
            size={14}
            style={{
              marginLeft: "auto",
              color: "var(--txt-muted)",
              flexShrink: 0,
              transform: open ? "rotate(180deg)" : "none",
              transition: "transform 0.15s",
            }}
          />
        </button>

        {open && (
          <div
            role="listbox"
            aria-multiselectable="true"
            style={{
              marginTop: 4,
              maxHeight: 220,
              overflowY: "auto",
              padding: 4,
              borderRadius: 8,
              background: "var(--bg-panel)",
              border: "1px solid var(--border-subtle)",
              boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
            }}
          >
            {assets.map((a) => {
              const isSel = selectedIds.includes(a.id);
              return (
                <label
                  key={a.id}
                  role="option"
                  aria-selected={isSel}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "8px 10px",
                    borderRadius: 6,
                    cursor: "pointer",
                    background: isSel ? `${accent}10` : "transparent",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isSel}
                    onChange={() => toggle(a.id)}
                    style={{ accentColor: accent, flexShrink: 0 }}
                  />
                  <Laptop
                    size={15}
                    style={{ color: "var(--txt-muted)", flexShrink: 0 }}
                  />
                  <span
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: "var(--txt)",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {a.label}
                    </span>
                    {a.serial && (
                      <span style={{ fontSize: 10, color: "var(--txt-muted)" }}>
                        Serial: {a.serial}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <span style={labelStyle}> Dispositivos (opcional)</span>
      {body}
    </div>
  );
}
