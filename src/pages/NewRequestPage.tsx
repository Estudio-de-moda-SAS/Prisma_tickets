// src/pages/NewRequestPage.tsx
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useGraphServices } from "@/graph/GraphServicesProvider";
import { requestKeys } from "@/features/requests/hooks/useRequests";
import { useCurrentUser } from "@/features/requests/hooks/useCurrentUser";
import { useColumnMap } from "@/features/requests/hooks/useColumnMap";
import {
  useBoardTeams,
  useLabelsByTeamId,
  useBoardTemplates,
  getTemplateDefinition,
} from "@/features/requests/hooks/useBoardMetadata";
import { teamColors, getTeamIcon } from "@/components/layout/siderbarConstants";
import { config } from "@/config";
import { apiClient } from "@/lib/apiClient";
import { compressImage } from "@/lib/compressImage";
import type { Prioridad } from "@/features/requests/types";
import { useRole } from "@/auth/roles";
import { PRIORIDADES } from "@/features/requests/types";
import type {
  BoardTeam,
  BoardTemplate,
} from "@/features/requests/hooks/useBoardMetadata";
import type {
  TemplateExtraField,
  ConditionalField,
  MultiConditionalField,
} from "@/features/requests/templates/types";
import {
  isConditionalField,
  isMultiConditionalField,
  makeEmptySimpleField,
  getOptionColor,
} from "@/features/requests/templates/types";
import {
  Upload,
  X,
  FileText,
  Image,
  File as FileIcon2,
  Plus,
  Trash2,
  ShieldAlert,
  Lock,
  ExternalLink,
} from "lucide-react";
import { useIsMobile } from "@/components/hooks/useMediaQuery";
import { SnipeEquipos } from "@/features/requests/components/Snipe_Equipos";

type Step = "equipo" | "template" | "form";

const MAX_ATTACHMENTS = 5;

const PRI_COLOR: Record<Prioridad, string> = {
  baja: "#b2bec3",
  media: "#74b9ff",
  alta: "#fdcb6e",
  critica: "#ff4757",
};

function fmtBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(new Error("Error leyendo archivo"));
    reader.readAsDataURL(file);
  });
}

function AttachmentIcon({ mime }: { mime: string }) {
  if (mime.startsWith("image/")) return <Image size={13} />;
  if (mime === "application/pdf" || mime.includes("text"))
    return <FileText size={13} />;
  return <FileIcon2 size={13} />;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label
      style={{
        display: "block",
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: 2,
        textTransform: "uppercase",
        color: "var(--txt-muted)",
        marginBottom: 7,
      }}
    >
      {children}
    </label>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        marginBottom: 20,
      }}
    >
      <span
        style={{
          fontFamily: "var(--font-display)",
          fontSize: 9,
          fontWeight: 700,
          letterSpacing: 3,
          textTransform: "uppercase",
          color: "var(--accent)",
          background: "rgba(0,200,255,0.07)",
          border: "1px solid rgba(0,200,255,0.18)",
          padding: "3px 10px",
          borderRadius: 3,
          flexShrink: 0,
        }}
      >
        {children}
      </span>
      <div style={{ flex: 1, height: 1, background: "var(--border-subtle)" }} />
    </div>
  );
}

function inputStyle(focused: boolean, error = false): React.CSSProperties {
  const borderColor = error
    ? "rgba(255,71,87,0.55)"
    : focused
      ? "rgba(0,200,255,0.4)"
      : "var(--border-subtle)";
  return {
    width: "100%",
    background: "transparent",
    border: `1px solid ${borderColor}`,
    borderRadius: 6,
    padding: "10px 13px",
    color: "var(--txt)",
    fontFamily: "var(--font-body)",
    fontSize: 13,
    outline: "none",
    boxSizing: "border-box",
    transition: "border-color 0.15s",
  };
}

function FieldError({
  show,
  text = "Este campo es obligatorio.",
}: {
  show: boolean;
  text?: string;
}) {
  if (!show) return null;
  return (
    <span
      style={{
        display: "flex",
        alignItems: "center",
        gap: 5,
        marginTop: 6,
        fontSize: 10,
        color: "var(--danger)",
      }}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
        <circle cx="5" cy="5" r="4.5" stroke="currentColor" strokeWidth="1.2" />
        <line
          x1="5"
          y1="2.5"
          x2="5"
          y2="5.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <circle cx="5" cy="7" r="0.5" fill="currentColor" />
      </svg>
      {text}
    </span>
  );
}

function cardStyle(accent: string): React.CSSProperties {
  return {
    background: "var(--bg-panel)",
    border: `1px solid ${accent}20`,
    borderRadius: 10,
    padding: "20px 22px",
    position: "relative",
    overflow: "hidden",
  };
}

/* ============================================================
   Normalización legacy: convierte ramas objeto → array
   ============================================================ */
function normalizeBranch(field: TemplateExtraField): TemplateExtraField {
  if (field.type === "multiconditional") {
    const mf = field as MultiConditionalField;
    const opts = Array.isArray(mf.options) ? mf.options : [];
    return {
      ...mf,
      options: opts.map((o) => ({
        ...o,
        fields: Array.isArray(o.fields) ? o.fields.map(normalizeBranch) : [],
      })),
    };
  }
  if (field.type !== "conditional") return field;
  const cf = field as ConditionalField;
  const toArray = (v: unknown): TemplateExtraField[] => {
    if (Array.isArray(v))
      return (v as TemplateExtraField[]).map(normalizeBranch);
    if (v && typeof v === "object")
      return [normalizeBranch(v as TemplateExtraField)];
    return [makeEmptySimpleField(0)];
  };
  return {
    ...cf,
    trueBranch: toArray(cf.trueBranch),
    falseBranch: toArray(cf.falseBranch),
  };
}

function normalizeSchema(schema: TemplateExtraField[]): TemplateExtraField[] {
  return (schema ?? []).map(normalizeBranch);
}

/* Quita campos desactivados (enabled === false) en cualquier nivel/rama.
   Solo afecta la CAPTURA en creación — no la visualización de datos ya guardados. */
function filterEnabled(fields: TemplateExtraField[]): TemplateExtraField[] {
  return (fields ?? [])
    .filter((f) => (f as { enabled?: boolean }).enabled ?? true)
    .map((f) => {
      if (f.type === "multiconditional") {
        const mf = f as MultiConditionalField;
        return {
          ...mf,
          options: mf.options.map((o) => ({
            ...o,
            fields: filterEnabled(o.fields),
          })),
        };
      }
      if (f.type !== "conditional") return f;
      const cf = f as ConditionalField;
      return {
        ...cf,
        trueBranch: filterEnabled(cf.trueBranch),
        falseBranch: filterEnabled(cf.falseBranch),
      };
    });
}
function fillConditionalDefaults(
  fields: TemplateExtraField[],
  values: Record<string, string>,
): Record<string, string> {
  // Primero construir todos los defaults del schema en orden
  const defaults: Record<string, string> = {};
  function collectDefaults(fs: TemplateExtraField[]) {
    for (const field of fs) {
      if (isConditionalField(field)) {
        const cf = field as ConditionalField;
        if (!(cf.key in values)) defaults[cf.key] = "false";
        collectDefaults(cf.trueBranch);
        collectDefaults(cf.falseBranch);
      } else if (isMultiConditionalField(field)) {
        // Sin default para el disparador (queda vacío hasta que el usuario elija).
        // Solo recorremos la rama ACTIVA para defaults de condicionales anidados.
        const mf = field as MultiConditionalField;
        const chosen = values[mf.key];
        const active = mf.options.find((o) => o.optionKey === chosen);
        if (active) collectDefaults(active.fields);
      }
    }
  }
  collectDefaults(fields);
  // Mergear: defaults primero (orden del schema), luego valores del usuario
  return { ...defaults, ...values };
}
/* ============================================================
   Validación recursiva de campos extra
   ============================================================ */
function validateExtraFields(
  fields: TemplateExtraField[],
  values: Record<string, string>,
): { valid: boolean; errorLabel: string | null } {
  // DESPUÉS
  for (const field of fields) {
    if (isConditionalField(field)) {
      const cf = field as ConditionalField;
      const triggerValue = values[cf.key] ?? "";
      if (cf.required && triggerValue !== "true" && triggerValue !== "false") {
        return { valid: false, errorLabel: cf.label };
      }
      const activeBranch =
        triggerValue === "true" ? cf.trueBranch : cf.falseBranch;
      const res = validateExtraFields(activeBranch, values);
      if (!res.valid) return res;
    } else if (isMultiConditionalField(field)) {
      const mf = field as MultiConditionalField;
      const chosen = values[mf.key] ?? "";
      const active = mf.options.find((o) => o.optionKey === chosen);
      if (mf.required && !active) {
        return { valid: false, errorLabel: mf.label };
      }
      if (active) {
        const res = validateExtraFields(active.fields, values);
        if (!res.valid) return res;
      }
    } else {
      if (field.required) {
        if (field.type === "checkbox") {
          if (values[field.key] !== "true")
            return { valid: false, errorLabel: field.label };
        } else {
          if (!values[field.key]?.trim())
            return { valid: false, errorLabel: field.label };
        }
      }
    }
  }
  return { valid: true, errorLabel: null };
}

/* ============================================================
   Recolección de TODAS las keys requeridas faltantes
   (para señalarlas en el form, no solo la primera)
   Mismo criterio que validateExtraFields.
   ============================================================ */
function collectMissingExtraKeys(
  fields: TemplateExtraField[],
  values: Record<string, string>,
): string[] {
  const missing: string[] = [];
  for (const field of fields) {
    if (isConditionalField(field)) {
      const cf = field as ConditionalField;
      const triggerValue = values[cf.key] ?? "";
      if (cf.required && triggerValue !== "true" && triggerValue !== "false")
        missing.push(cf.key);
      const activeBranch =
        triggerValue === "true" ? cf.trueBranch : cf.falseBranch;
      missing.push(...collectMissingExtraKeys(activeBranch, values));
    } else if (isMultiConditionalField(field)) {
      const mf = field as MultiConditionalField;
      const chosen = values[mf.key] ?? "";
      const active = mf.options.find((o) => o.optionKey === chosen);
      if (mf.required && !active) missing.push(mf.key);
      if (active)
        missing.push(...collectMissingExtraKeys(active.fields, values));
    } else {
      if (field.required) {
        if (field.type === "checkbox") {
          if (values[field.key] !== "true") missing.push(field.key);
        } else if (!values[field.key]?.trim()) {
          missing.push(field.key);
        }
      }
    }
  }
  return missing;
}
/* ============================================================
   ExtraFieldRenderer
   ============================================================ */
function ExtraFieldRenderer({
  field,
  values,
  onChange,
  accent,
  focused,
  onFocus,
  onBlur,
  invalidKeys,
}: {
  field: TemplateExtraField;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  accent: string;
  focused: boolean;
  onFocus: (key: string) => void;
  onBlur: () => void;
  invalidKeys: Set<string>;
}) {
  if (isConditionalField(field)) {
    const cf = field as ConditionalField;
    const triggerValue = values[cf.key] ?? "";
    const isTrue = triggerValue === "true";
    const activeBranch: TemplateExtraField[] = isTrue
      ? cf.trueBranch
      : cf.falseBranch;
    const invalid = invalidKeys.has(cf.key);

    return (
      <div style={{ marginBottom: 4 }} data-vfield={cf.key}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 13, color: "var(--txt)", fontWeight: 500 }}>
            {cf.label}
            {cf.required && (
              <span
                style={{
                  color: invalid ? "var(--danger)" : accent,
                  marginLeft: 3,
                }}
              >
                *
              </span>
            )}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {(["true", "false"] as const).map((val) => {
              const isSelected = triggerValue === val;
              const label = val === "true" ? "Sí" : "No";
              const selectedColor =
                val === "true" ? accent : "var(--txt-muted)";
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => onChange(cf.key, val)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    padding: "8px 20px",
                    borderRadius: 7,
                    cursor: "pointer",
                    border: `1px solid ${isSelected ? (val === "true" ? accent + "60" : "rgba(178,190,195,0.5)") : invalid ? "rgba(255,71,87,0.4)" : "var(--border-subtle)"}`,
                    background: isSelected
                      ? val === "true"
                        ? `${accent}12`
                        : "rgba(178,190,195,0.08)"
                      : "transparent",
                    color: isSelected ? selectedColor : "var(--txt-muted)",
                    fontFamily: "var(--font-display)",
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: 1,
                    textTransform: "uppercase" as const,
                    transition: "all 0.15s",
                  }}
                >
                  <div
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: "50%",
                      flexShrink: 0,
                      border: `2px solid ${isSelected ? selectedColor : "var(--border)"}`,
                      background: isSelected ? selectedColor : "transparent",
                      transition: "all 0.15s",
                    }}
                  />
                  {label}
                </button>
              );
            })}
          </div>
          <FieldError show={invalid} text="Seleccioná una opción." />
        </div>

        {activeBranch && activeBranch.some((f) => f.label.trim() !== "") && (
          <div
            style={{
              marginTop: 8,
              padding: "12px 14px",
              borderRadius: 8,
              border: `1px solid ${isTrue ? "#00e5a025" : `${accent}25`}`,
              background: isTrue ? "#00e5a006" : `${accent}06`,
              position: "relative",
            }}
          >
            <div
              style={{
                position: "absolute",
                left: 0,
                top: 8,
                bottom: 8,
                width: 3,
                borderRadius: "0 3px 3px 0",
                background: isTrue ? "#00e5a0" : accent,
              }}
            />
            <div style={{ paddingLeft: 8 }}>
              <div
                style={{ display: "flex", flexDirection: "column", gap: 14 }}
              >
                {activeBranch.map((branchField) => (
                  <ExtraFieldRenderer
                    key={branchField.key}
                    field={branchField}
                    values={values}
                    onChange={onChange}
                    accent={isTrue ? "#00e5a0" : accent}
                    focused={focused}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    invalidKeys={invalidKeys}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (isMultiConditionalField(field)) {
    const mf = field as MultiConditionalField;
    const chosen = values[mf.key] ?? "";
    const active = mf.options.find((o) => o.optionKey === chosen) ?? null;
    const activeIndex = mf.options.findIndex((o) => o.optionKey === chosen);
    const activeColor = activeIndex >= 0 ? getOptionColor(activeIndex) : accent;
    const invalid = invalidKeys.has(mf.key);
    return (
      <div style={{ marginBottom: 4 }} data-vfield={mf.key}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 13, color: "var(--txt)", fontWeight: 500 }}>
            {mf.label}
            {mf.required && (
              <span
                style={{
                  color: invalid ? "var(--danger)" : accent,
                  marginLeft: 3,
                }}
              >
                *
              </span>
            )}
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {mf.options.map((opt, optIdx) => {
              const isSelected = chosen === opt.optionKey;
              const optColor = getOptionColor(optIdx);
              return (
                <button
                  key={opt.optionKey}
                  type="button"
                  onClick={() => onChange(mf.key, opt.optionKey)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    padding: "8px 18px",
                    borderRadius: 7,
                    cursor: "pointer",
                    border: `1px solid ${isSelected ? optColor + "60" : invalid ? "rgba(255,71,87,0.4)" : optColor + "25"}`,
                    background: isSelected ? `${optColor}12` : "transparent",
                    color: isSelected ? optColor : "var(--txt-muted)",
                    fontFamily: "var(--font-display)",
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: 0.5,
                    transition: "all 0.15s",
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected) {
                      e.currentTarget.style.borderColor = `${optColor}55`;
                      e.currentTarget.style.color = optColor;
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) {
                      e.currentTarget.style.borderColor = invalid
                        ? "rgba(255,71,87,0.4)"
                        : `${optColor}25`;
                      e.currentTarget.style.color = "var(--txt-muted)";
                    }
                  }}
                >
                  <div
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: "50%",
                      flexShrink: 0,
                      border: `2px solid ${isSelected ? optColor : optColor + "50"}`,
                      background: isSelected ? optColor : "transparent",
                      transition: "all 0.15s",
                    }}
                  />
                  {opt.label || "Opción"}
                </button>
              );
            })}
          </div>
          <FieldError show={invalid} text="Seleccioná una opción." />
        </div>

        {active && active.fields.some((f) => f.label.trim() !== "") && (
          <div
            style={{
              marginTop: 8,
              padding: "12px 14px",
              borderRadius: 8,
              border: `1px solid ${activeColor}25`,
              background: `${activeColor}06`,
              position: "relative",
            }}
          >
            <div
              style={{
                position: "absolute",
                left: 0,
                top: 8,
                bottom: 8,
                width: 3,
                borderRadius: "0 3px 3px 0",
                background: activeColor,
              }}
            />
            <div style={{ paddingLeft: 8 }}>
              <div
                style={{ display: "flex", flexDirection: "column", gap: 14 }}
              >
                {active.fields.map((branchField) => (
                  <ExtraFieldRenderer
                    key={branchField.key}
                    field={branchField}
                    values={values}
                    onChange={onChange}
                    accent={activeColor}
                    focused={focused}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    invalidKeys={invalidKeys}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const value = values[field.key] ?? "";
  const isFocused = focused;
  const invalid = invalidKeys.has(field.key);
  const [collapsed, setCollapsed] = useState(field.collapsible ?? false);

  return (
    <div data-vfield={field.key}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          marginBottom: collapsed ? 0 : 7,
        }}
      >
        <FieldLabel>
          {field.label}
          {field.required && " *"}
        </FieldLabel>
        {field.collapsible && (
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            style={{
              marginLeft: 8,
              marginBottom: 7,
              fontSize: 9,
              color: accent,
              background: "none",
              border: "none",
              cursor: "pointer",
              opacity: 0.7,
              letterSpacing: 1,
              textTransform: "uppercase",
            }}
          >
            {collapsed ? "▼ mostrar" : "▲ ocultar"}
          </button>
        )}
      </div>
      {!collapsed && (
        <>
          {field.type === "textarea" && (
            <textarea
              style={{
                ...inputStyle(isFocused, invalid),
                minHeight: 80,
                resize: "vertical",
              }}
              value={value}
              onChange={(e) => onChange(field.key, e.target.value)}
              onFocus={() => onFocus(field.key)}
              onBlur={onBlur}
              placeholder={field.placeholder}
              rows={3}
            />
          )}
          {field.type === "text" && (
            <input
              style={inputStyle(isFocused, invalid)}
              value={value}
              onChange={(e) => onChange(field.key, e.target.value)}
              onFocus={() => onFocus(field.key)}
              onBlur={onBlur}
              placeholder={field.placeholder}
            />
          )}
          {field.type === "select" && (
            <select
              style={{
                ...inputStyle(isFocused, invalid),
                color: value ? "var(--txt)" : "var(--txt-muted)",
                cursor: "pointer",
              }}
              value={value}
              onChange={(e) => onChange(field.key, e.target.value)}
              onFocus={() => onFocus(field.key)}
              onBlur={onBlur}
            >
              <option value="">Seleccioná una opción…</option>
              {(field.options ?? []).map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          )}
          {field.type === "radio" && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
              {(field.options ?? []).map((opt) => {
                const active = value === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => onChange(field.key, opt)}
                    style={{
                      padding: "6px 14px",
                      borderRadius: 5,
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: 0.5,
                      textTransform: "uppercase",
                      cursor: "pointer",
                      border: `1px solid ${active ? accent + "50" : invalid ? "rgba(255,71,87,0.4)" : "var(--border-subtle)"}`,
                      background: active ? `${accent}15` : "transparent",
                      color: active ? accent : "var(--txt-muted)",
                      transition: "all 0.12s",
                    }}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          )}
          {field.type === "checkbox" && (
            <button
              type="button"
              onClick={() =>
                onChange(field.key, value === "true" ? "false" : "true")
              }
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 14px",
                borderRadius: 8,
                width: "100%",
                border: `1px solid ${value === "true" ? accent + "50" : invalid ? "rgba(255,71,87,0.4)" : "var(--border-subtle)"}`,
                background: value === "true" ? `${accent}0d` : "transparent",
                cursor: "pointer",
                transition: "all 0.15s",
                textAlign: "left",
              }}
            >
              <div
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 5,
                  flexShrink: 0,
                  border: `2px solid ${value === "true" ? accent : invalid ? "rgba(255,71,87,0.5)" : "var(--border)"}`,
                  background: value === "true" ? accent : "transparent",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  transition: "all 0.15s",
                }}
              >
                {value === "true" && (
                  <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
                    <path
                      d="M1.5 5.5l3 3 5-5"
                      stroke="white"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </div>
              <span
                style={{
                  fontSize: 13,
                  color: value === "true" ? "var(--txt)" : "var(--txt-muted)",
                  fontWeight: value === "true" ? 600 : 400,
                  transition: "color 0.15s",
                }}
              >
                {field.label}
                {field.required && (
                  <span
                    style={{
                      color: invalid ? "var(--danger)" : accent,
                      marginLeft: 3,
                    }}
                  >
                    *
                  </span>
                )}
              </span>
            </button>
          )}
          <FieldError
            show={invalid}
            text={
              field.type === "checkbox"
                ? "Debés marcar esta casilla."
                : field.type === "select" || field.type === "radio"
                  ? "Seleccioná una opción."
                  : "Este campo es obligatorio."
            }
          />
        </>
      )}
    </div>
  );
}
/* ── AcceptanceCriteriaEditor ── */
function AutoTextarea({
  value,
  onChange,
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "1px";
    el.style.height = el.scrollHeight + "px";
  });
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={1}
      style={{ resize: "none", overflow: "hidden", ...style }}
    />
  );
}
/* ── AcceptanceCriteriaEditor ── */
function AcceptanceCriteriaEditor({
  criteria,
  onChange,
  accent,
  showError = false,
}: {
  criteria: string[];
  onChange: (v: string[]) => void;
  accent: string;
  showError?: boolean;
}) {
  const [newText, setNewText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function add() {
    const t = newText.trim();
    if (!t) return;
    onChange([...criteria, t]);
    setNewText("");
    inputRef.current?.focus();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {criteria.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {criteria.map((c, idx) => (
            <div
              key={idx}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "6px 10px",
                borderRadius: 6,
                background: `${accent}08`,
                border: `1px solid ${accent}20`,
              }}
            >
              <div
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  background: `${accent}15`,
                  border: `1px solid ${accent}30`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  marginTop: 2,
                }}
              >
                <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
                  <polyline
                    points="1.5 5 4 7.5 8.5 2"
                    stroke={accent}
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <AutoTextarea
                value={c}
                onChange={(v) => {
                  const n = [...criteria];
                  n[idx] = v;
                  onChange(n);
                }}
                style={{
                  flex: 1,
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  fontSize: 12,
                  color: "var(--txt)",
                  fontFamily: "var(--font-body)",
                  lineHeight: 1.5,
                  padding: 0,
                }}
              />
              <button
                type="button"
                onClick={() => onChange(criteria.filter((_, i) => i !== idx))}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  color: "var(--txt-muted)",
                  padding: 2,
                  display: "flex",
                  alignItems: "center",
                  opacity: 0.5,
                  flexShrink: 0,
                  marginTop: 2,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.opacity = "1";
                  e.currentTarget.style.color = "var(--danger)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.opacity = "0.5";
                  e.currentTarget.style.color = "var(--txt-muted)";
                }}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "flex", gap: 6 }}>
        <textarea
          ref={inputRef}
          value={newText}
          rows={1}
          onChange={(e) => setNewText(e.target.value)}
          onInput={(e) => {
            const t = e.currentTarget;
            t.style.height = "1px";
            t.style.height = t.scrollHeight + "px";
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              add();
            }
          }}
          placeholder="Ej: El sistema valida el acceso con Azure AD…"
          style={{
            flex: 1,
            padding: "7px 11px",
            borderRadius: 6,
            border: `1px solid ${showError && criteria.length === 0 ? "rgba(255,71,87,0.35)" : "var(--border-subtle)"}`,
            background: "var(--bg-surface)",
            color: "var(--txt)",
            fontSize: 12,
            outline: "none",
            fontFamily: "var(--font-body)",
            boxSizing: "border-box",
            resize: "none",
            overflow: "hidden",
            lineHeight: 1.5,
          }}
          onFocus={(e) => {
            e.currentTarget.style.borderColor = `${accent}50`;
          }}
          onBlur={(e) => {
            e.currentTarget.style.borderColor =
              showError && criteria.length === 0
                ? "rgba(255,71,87,0.35)"
                : "var(--border-subtle)";
          }}
        />
        <button
          type="button"
          onClick={add}
          disabled={!newText.trim()}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            padding: "7px 12px",
            borderRadius: 6,
            border: `1px solid ${newText.trim() ? accent + "50" : "var(--border-subtle)"}`,
            background: newText.trim() ? `${accent}15` : "transparent",
            color: newText.trim() ? accent : "var(--txt-muted)",
            fontSize: 11,
            fontWeight: 700,
            cursor: newText.trim() ? "pointer" : "not-allowed",
            transition: "all 0.15s",
          }}
        >
          <Plus size={12} />
          Añadir
        </button>
      </div>
      {showError && criteria.length === 0 && (
        <span
          style={{
            fontSize: 10,
            color: "var(--danger)",
            display: "flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <circle
              cx="5"
              cy="5"
              r="4.5"
              stroke="currentColor"
              strokeWidth="1.2"
            />
            <line
              x1="5"
              y1="2.5"
              x2="5"
              y2="5.5"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <circle cx="5" cy="7" r="0.5" fill="currentColor" />
          </svg>
          Se requiere al menos un criterio de aceptación.
        </span>
      )}
    </div>
  );
}

function StepIndicator({ step }: { step: Step }) {
  const steps: { key: Step; label: string }[] = [
    { key: "equipo", label: "Equipo" },
    { key: "template", label: "Tipo" },
    { key: "form", label: "Detalles" },
  ];
  const currentIndex = steps.findIndex((s) => s.key === step);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 0,
        marginBottom: 32,
      }}
    >
      {steps.map((s, i) => {
        const done = i < currentIndex;
        const active = i === currentIndex;
        return (
          <div
            key={s.key}
            style={{
              display: "flex",
              alignItems: "center",
              flex: i < steps.length - 1 ? 1 : 0,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: done
                    ? "var(--success)"
                    : active
                      ? "var(--accent)"
                      : "var(--bg-surface)",
                  border: `1.5px solid ${done ? "var(--success)" : active ? "var(--accent)" : "var(--border-subtle)"}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 10,
                  fontWeight: 700,
                  color: done || active ? "white" : "var(--txt-muted)",
                  transition: "all 0.2s",
                }}
              >
                {done ? "✓" : i + 1}
              </div>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: active ? 700 : 500,
                  letterSpacing: 0.5,
                  color: active ? "var(--txt)" : "var(--txt-muted)",
                  fontFamily: active
                    ? "var(--font-display)"
                    : "var(--font-body)",
                }}
              >
                {s.label}
              </span>
            </div>
            {i < steps.length - 1 && (
              <div
                style={{
                  flex: 1,
                  height: 1,
                  marginLeft: 10,
                  background: done ? "var(--success)" : "var(--border-subtle)",
                  transition: "background 0.2s",
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function StepEquipo({
  teams,
  selectedTeamId,
  onSelect,
}: {
  teams: BoardTeam[];
  selectedTeamId: number | null;
  onSelect: (id: number) => void;
}) {
  const isMobile = useIsMobile();

  // Agrupar por departamento (respetando el orden global ya aplicado en teams).
  // "Sin departamento" (kanbans solo-admin) va al final. Los labels de grupo
  // solo se muestran si hay 2+ departamentos, igual que el sidebar.
  const grupos = (() => {
    const byDept = new Map<
      number | null,
      { deptName: string; teams: BoardTeam[] }
    >();
    for (const t of teams) {
      const id = t.department?.Department_ID ?? null;
      const name = t.department?.Department_Name ?? "Sin departamento";
      if (!byDept.has(id)) byDept.set(id, { deptName: name, teams: [] });
      byDept.get(id)!.teams.push(t);
    }
    return [...byDept.entries()].sort((a, b) => {
      if (a[0] === null) return 1;
      if (b[0] === null) return -1;
      return (
        a[1].teams[0].Board_Team_Sort_Order -
        b[1].teams[0].Board_Team_Sort_Order
      );
    });
  })();
  const showGroupLabels = grupos.length > 1;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ marginBottom: 32 }}>
        <h2
          style={{
            fontFamily: "var(--font-display)",
            fontSize: isMobile ? 18 : 22,
            fontWeight: 700,
            letterSpacing: 2,
            textTransform: "uppercase",
            color: "var(--txt)",
            marginBottom: 8,
          }}
        >
          ¿A qué equipo va dirigida?
        </h2>
        <p style={{ fontSize: 13, color: "var(--txt-muted)", lineHeight: 1.6 }}>
          Seleccioná el equipo que va a atender esta solicitud.
        </p>
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 18,
          flex: 1,
          alignContent: "start",
        }}
      >
        {grupos.map(([deptId, grupo]) => (
          <div key={deptId ?? "no-dept"}>
            {showGroupLabels && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <span
                  style={{
                    fontSize: 9,
                    fontWeight: 700,
                    letterSpacing: 2,
                    textTransform: "uppercase",
                    color:
                      deptId === null ? "var(--txt-muted)" : "var(--accent)",
                    flexShrink: 0,
                    fontFamily: "var(--font-display)",
                  }}
                >
                  {deptId === null ? "Sin departamento" : grupo.deptName}
                </span>
                <div
                  style={{
                    flex: 1,
                    height: 1,
                    background: "var(--border-subtle)",
                  }}
                />
              </div>
            )}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)",
                gap: 14,
              }}
            >
              {grupo.teams.map((team) => {
                const isAlone = grupo.teams.length === 1;
                const isExternal =
                  !!team.Board_Team_Is_External &&
                  !!team.Board_Team_External_URL;
                const selected =
                  !isExternal && selectedTeamId === team.Board_Team_ID;
                const { dot, glow, border } = teamColors(team.Board_Team_Color);
                const Icon = getTeamIcon(team.Board_Team_Icon);

                return (
                  <button
                    key={team.Board_Team_ID}
                    type="button"
                    onClick={() => {
                      if (isExternal) {
                        window.open(
                          team.Board_Team_External_URL!,
                          "_blank",
                          "noopener,noreferrer",
                        );
                        return;
                      }
                      onSelect(team.Board_Team_ID);
                    }}
                    style={{
                      padding: "15px 18px",
                      borderRadius: 10,
                      border: `1.5px solid ${selected ? border : "var(--border)"}`,
                      background: selected ? glow : "var(--bg-panel)",
                      cursor: "pointer",
                      textAlign: "left",
                      transition: "all 0.15s",
                      position: "relative",
                      overflow: "hidden",
                      display: "flex",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 13,
                      ...(isAlone && !isMobile
                        ? {
                            gridColumn: "1 / -1",
                            maxWidth: "calc(33.333% - 10px)",
                            justifySelf: "center",
                            width: "100%",
                          }
                        : {}),
                    }}
                    onMouseEnter={(e) => {
                      if (!selected) {
                        e.currentTarget.style.borderColor = border;
                        e.currentTarget.style.background = glow;
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!selected) {
                        e.currentTarget.style.borderColor = "var(--border)";
                        e.currentTarget.style.background = "var(--bg-panel)";
                      }
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        height: 2,
                        background: selected
                          ? `linear-gradient(90deg, transparent, ${dot}, transparent)`
                          : "transparent",
                        transition: "background 0.2s",
                      }}
                    />
                    {selected && (
                      <div
                        style={{
                          position: "absolute",
                          top: "50%",
                          right: 14,
                          transform: "translateY(-50%)",
                          width: 20,
                          height: 20,
                          borderRadius: "50%",
                          background: dot,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          boxShadow: `0 0 8px ${dot}60`,
                        }}
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 10 10"
                          fill="none"
                        >
                          <path
                            d="M1.5 5l2.5 2.5 4.5-4.5"
                            stroke="white"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                    )}
                    {isExternal && (
                      <div
                        style={{
                          position: "absolute",
                          top: "50%",
                          right: 14,
                          transform: "translateY(-50%)",
                          width: 22,
                          height: 22,
                          borderRadius: 6,
                          background: `${dot}18`,
                          border: `1px solid ${dot}35`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                        title="Abre en herramienta externa"
                      >
                        <ExternalLink size={12} style={{ color: dot }} />
                      </div>
                    )}
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: 9,
                        background: `${dot}${selected ? "22" : "10"}`,
                        border: `1px solid ${selected ? border : dot + "35"}`,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Icon
                        size={18}
                        style={{ color: dot, opacity: selected ? 1 : 0.5 }}
                      />
                    </div>
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        paddingRight: selected || isExternal ? 26 : 0,
                      }}
                    >
                      <div
                        style={{
                          fontFamily: "var(--font-display)",
                          fontSize: 14,
                          fontWeight: 700,
                          color: selected ? dot : "var(--txt)",
                          marginBottom: 3,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {team.Board_Team_Name}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                        }}
                      >
                        <div
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: "50%",
                            background: dot,
                            flexShrink: 0,
                            opacity: selected ? 1 : 0.55,
                          }}
                        />
                        <div
                          style={{
                            fontSize: 11,
                            color: "var(--txt-muted)",
                            lineHeight: 1.4,
                            opacity: selected ? 0.9 : 0.65,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {team.Board_Team_Description ??
                            (isExternal
                              ? "Herramienta externa del equipo"
                              : team.Board_Team_Code)}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StepTemplate({
  templates,
  selectedBoardTeamId,
  selectedTemplateId,
  onSelect,
  onNext,
  onBack,
}: {
  templates: BoardTemplate[];
  selectedBoardTeamId: number | null;
  selectedTemplateId: number | null;
  onSelect: (id: number) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const isMobile = useIsMobile();
  const filtered = templates.filter(
    (t) =>
      t.Request_Template_Is_Active &&
      (t.Request_Template_Teams?.length === 0 ||
        (selectedBoardTeamId !== null &&
          t.Request_Template_Teams?.includes(selectedBoardTeamId))),
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ marginBottom: 32 }}>
        <h2
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 22,
            fontWeight: 700,
            letterSpacing: 2,
            textTransform: "uppercase",
            color: "var(--txt)",
            marginBottom: 8,
          }}
        >
          ¿Qué tipo de solicitud es?
        </h2>
        <p style={{ fontSize: 13, color: "var(--txt-muted)", lineHeight: 1.6 }}>
          El tipo determina qué información adicional se necesita.
        </p>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile
            ? "1fr"
            : filtered.length <= 2
              ? `repeat(${filtered.length}, 1fr)`
              : "repeat(3, 1fr)",
          gap: 16,
          flex: 1,
        }}
      >
        {filtered.map((t) => {
          const selected = selectedTemplateId === t.Request_Template_ID;
          const accent = t.Request_Template_Color ?? "#00c8ff";
          const icon = t.Request_Template_Icon ?? "📋";
          const fieldCount = t.Request_Template_Form_Schema?.length ?? 0;
          return (
            <button
              key={t.Request_Template_ID}
              type="button"
              onClick={() => onSelect(t.Request_Template_ID)}
              style={{
                padding: "28px 24px",
                borderRadius: 10,
                border: `1.5px solid ${selected ? accent + "70" : "var(--border)"}`,
                background: selected
                  ? `linear-gradient(135deg, ${accent}12, ${accent}06)`
                  : "var(--bg-panel)",
                cursor: "pointer",
                textAlign: "left",
                transition: "all 0.15s",
                position: "relative",
                overflow: "hidden",
              }}
              onMouseEnter={(e) => {
                if (!selected) {
                  e.currentTarget.style.borderColor = accent + "40";
                  e.currentTarget.style.background = `${accent}06`;
                }
              }}
              onMouseLeave={(e) => {
                if (!selected) {
                  e.currentTarget.style.borderColor = "var(--border)";
                  e.currentTarget.style.background = "var(--bg-panel)";
                }
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  height: 2,
                  background: selected
                    ? `linear-gradient(90deg, transparent, ${accent}, transparent)`
                    : "transparent",
                }}
              />
              {selected && (
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 14,
                    width: 20,
                    height: 20,
                    borderRadius: "50%",
                    background: accent,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: `0 0 8px ${accent}60`,
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <path
                      d="M1.5 5l2.5 2.5 4.5-4.5"
                      stroke="white"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              )}
              <div style={{ fontSize: 28, marginBottom: 10 }}>{icon}</div>
              <div
                style={{
                  fontFamily: "var(--font-display)",
                  fontSize: 16,
                  fontWeight: 700,
                  letterSpacing: 1,
                  color: selected ? accent : "var(--txt)",
                  marginBottom: 8,
                }}
              >
                {t.Request_Template_Name}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: "var(--txt-muted)",
                  lineHeight: 1.5,
                }}
              >
                {t.Request_Template_Description}
              </div>
              {fieldCount > 0 && (
                <div
                  style={{
                    marginTop: 12,
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 5,
                  }}
                >
                  {t.Request_Template_Form_Schema.map((f) => (
                    <span
                      key={f.key}
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        letterSpacing: 1,
                        textTransform: "uppercase",
                        padding: "2px 7px",
                        borderRadius: 3,
                        background: `${accent}15`,
                        color: accent,
                        border: `1px solid ${accent}30`,
                      }}
                    >
                      + {f.label}
                    </span>
                  ))}
                </div>
              )}
            </button>
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginTop: 24,
        }}
      >
        <button
          type="button"
          onClick={onBack}
          style={{
            padding: "10px 20px",
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            color: "var(--txt-muted)",
            fontSize: 12,
            background: "transparent",
            cursor: "pointer",
          }}
        >
          ← Volver
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={selectedTemplateId === null}
          style={{
            padding: "10px 28px",
            borderRadius: 6,
            border: "none",
            background:
              selectedTemplateId !== null
                ? "linear-gradient(135deg, var(--accent-2), var(--accent))"
                : "var(--bg-surface)",
            color: selectedTemplateId !== null ? "white" : "var(--txt-muted)",
            fontFamily: "var(--font-display)",
            fontSize: 13,
            fontWeight: 700,
            letterSpacing: 1.5,
            textTransform: "uppercase",
            cursor: selectedTemplateId !== null ? "pointer" : "not-allowed",
          }}
        >
          Continuar →
        </button>
      </div>
    </div>
  );
}

/* ── ConfidentialToggle ── */
function ConfidentialToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <button
        type="button"
        onClick={() => onChange(!value)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "14px 16px",
          borderRadius: 8,
          width: "100%",
          textAlign: "left",
          border: `1px solid ${value ? "rgba(253,203,110,0.45)" : "var(--border-subtle)"}`,
          background: value ? "rgba(253,203,110,0.07)" : "var(--bg-surface)",
          cursor: "pointer",
          transition: "all 0.18s",
        }}
        onMouseEnter={(e) => {
          if (!value) {
            e.currentTarget.style.borderColor = "rgba(253,203,110,0.3)";
            e.currentTarget.style.background = "rgba(253,203,110,0.04)";
          }
        }}
        onMouseLeave={(e) => {
          if (!value) {
            e.currentTarget.style.borderColor = "var(--border-subtle)";
            e.currentTarget.style.background = "var(--bg-surface)";
          }
        }}
      >
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 8,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: value ? "rgba(253,203,110,0.15)" : "var(--bg-panel)",
            border: `1px solid ${value ? "rgba(253,203,110,0.35)" : "var(--border-subtle)"}`,
            transition: "all 0.18s",
          }}
        >
          {value ? (
            <Lock size={15} style={{ color: "#fdcb6e" }} />
          ) : (
            <ShieldAlert
              size={15}
              style={{ color: "var(--txt-muted)", opacity: 0.5 }}
            />
          )}
        </div>
        <div style={{ flex: 1 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: value ? "#fdcb6e" : "var(--txt)",
              marginBottom: 2,
              transition: "color 0.15s",
            }}
          >
            Esta solicitud contiene información confidencial
          </div>
          <div
            style={{
              fontSize: 11,
              color: "var(--txt-muted)",
              lineHeight: 1.45,
            }}
          >
            Activa esta opción si el contenido involucra datos sensibles o de
            acceso restringido.
          </div>
        </div>
        <div
          style={{
            width: 38,
            height: 22,
            borderRadius: 11,
            flexShrink: 0,
            background: value ? "#fdcb6e" : "var(--bg-surface)",
            border: `1.5px solid ${value ? "#fdcb6e" : "var(--border)"}`,
            position: "relative",
            transition: "all 0.2s",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 2,
              left: value ? 18 : 2,
              width: 14,
              height: 14,
              borderRadius: "50%",
              background: value ? "white" : "var(--txt-muted)",
              transition: "left 0.2s",
              boxShadow: value ? "0 1px 4px rgba(0,0,0,0.25)" : "none",
            }}
          />
        </div>
      </button>
      {value && (
        <div
          style={{
            display: "flex",
            gap: 12,
            padding: "13px 16px",
            borderRadius: 8,
            background: "rgba(253,203,110,0.07)",
            border: "1px solid rgba(253,203,110,0.35)",
          }}
        >
          <ShieldAlert
            size={16}
            style={{ color: "#fdcb6e", flexShrink: 0, marginTop: 1 }}
          />
          <p
            style={{
              margin: 0,
              fontSize: 12,
              color: "#fdcb6e",
              lineHeight: 1.6,
            }}
          >
            Recuerda que para subir este ticket que contiene información
            confidencial, debes validar primero el manejo de estos datos con el
            área de jurídica.
          </p>
        </div>
      )}
    </div>
  );
}

function StepForm({
  allTemplates,
  templateId,
  currentUserName,
  userTeamName,
  prioridad,
  setPrioridad,
  titulo,
  setTitulo,
  descripcion,
  setDescripcion,
  extraValues,
  setExtraValue,
  pendingFiles,
  setPendingFiles,
  acceptanceCriteria,
  setAcceptanceCriteria,
  showValidationErrors,
  isConfidential,
  setIsConfidential,
  snipeAssetIds,
  setSnipeAssetIds,
  error,
  isPending,
  dataLoading,
  onBack,
}: {
  allTemplates: BoardTemplate[];
  templateId: number;
  currentUserName: string;
  userTeamName: string | null;
  labels: {
    Label_ID: number;
    Label_Name: string;
    Label_Color: string;
    Label_Icon: string;
  }[];
  prioridad: Prioridad;
  setPrioridad: (p: Prioridad) => void;
  selectedLabelIds: number[];
  toggleLabel: (id: number) => void;
  titulo: string;
  setTitulo: (v: string) => void;
  descripcion: string;
  setDescripcion: (v: string) => void;
  extraValues: Record<string, string>;
  setExtraValue: (key: string, value: string) => void;
  pendingFiles: File[];
  setPendingFiles: (files: File[]) => void;
  acceptanceCriteria: string[];
  setAcceptanceCriteria: (v: string[]) => void;
  showValidationErrors: boolean;
  isConfidential: boolean;
  setIsConfidential: (v: boolean) => void;
  snipeAssetIds: number[];
  setSnipeAssetIds: (ids: number[]) => void;
  error: string | null;
  isPending: boolean;
  dataLoading: boolean;
  onBack: () => void;
}) {
  const isMobile = useIsMobile();
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [priorityInfoPos, setPriorityInfoPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const priorityBtnRef = useRef<HTMLButtonElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const def = getTemplateDefinition(templateId, allTemplates);
  const accent = def.visual.accentColor;
  const extraFields = filterEnabled(normalizeSchema(def.extraFields));
  // Errores de validación en vivo (solo tras el primer intento de envío).
  // Se recalculan en cada render → se limpian solos al corregir el campo.
  const titleError = showValidationErrors && !titulo.trim();
  const showCriteriaError =
    showValidationErrors && acceptanceCriteria.length === 0;
  const invalidExtraKeys = showValidationErrors
    ? new Set(collectMissingExtraKeys(extraFields, extraValues))
    : new Set<string>();
  function addFiles(incoming: File[]) {
    const slots = MAX_ATTACHMENTS - pendingFiles.length;
    const toAdd = incoming.slice(0, slots);
    if (toAdd.length > 0) setPendingFiles([...pendingFiles, ...toAdd]);
  }

  function removeFile(idx: number) {
    setPendingFiles(pendingFiles.filter((_, i) => i !== idx));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          marginBottom: 4,
        }}
      >
        <span style={{ fontSize: 20 }}>{def.visual.icon}</span>
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: 2,
            textTransform: "uppercase",
            color: accent,
            background: `${accent}10`,
            border: `1px solid ${accent}30`,
            padding: "3px 10px",
            borderRadius: 3,
          }}
        >
          {def.visual.badgeLabel}
        </span>
      </div>

      <div style={cardStyle(accent)}>
        <SectionLabel>Solicitud</SectionLabel>
        <div style={{ marginBottom: 16 }} data-vfield="titulo">
          <FieldLabel>Asunto *</FieldLabel>
          <input
            style={{
              ...inputStyle(focusedField === "titulo", titleError),
              fontSize: 15,
              fontWeight: 500,
              padding: "12px 14px",
            }}
            value={titulo}
            onChange={(e) => setTitulo(e.target.value)}
            onFocus={() => setFocusedField("titulo")}
            onBlur={() => setFocusedField(null)}
            placeholder="Describe brevemente el problema..."
          />
          <FieldError show={titleError} text="El asunto es obligatorio." />
        </div>
        <div>
          <FieldLabel>Solicitante</FieldLabel>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 14px",
              borderRadius: 8,
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-surface)",
            }}
          >
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                background:
                  "linear-gradient(135deg, var(--accent-2), var(--accent))",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 10,
                fontWeight: 700,
                color: "white",
                flexShrink: 0,
              }}
            >
              {currentUserName
                .split(" ")
                .slice(0, 2)
                .map((n) => n[0])
                .join("")
                .toUpperCase()}
            </div>
            <div>
              <div
                style={{ fontSize: 12, fontWeight: 600, color: "var(--txt)" }}
              >
                {currentUserName}
              </div>
              {userTeamName && (
                <div
                  style={{
                    fontSize: 9,
                    color: "var(--txt-muted)",
                    letterSpacing: 1,
                    textTransform: "uppercase",
                    marginTop: 1,
                  }}
                >
                  {userTeamName}
                </div>
              )}
            </div>
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          <SnipeEquipos
            selectedIds={snipeAssetIds}
            onChange={setSnipeAssetIds}
            accent={accent}
          />
        </div>
      </div>

      <div style={cardStyle(accent)}>
        <SectionLabel>Descripción</SectionLabel>
        <textarea
          style={{
            ...inputStyle(focusedField === "desc"),
            minHeight: 110,
            resize: "none",
            overflow: "hidden",
            lineHeight: 1.65,
          }}
          value={descripcion}
          onChange={(e) => setDescripcion(e.target.value)}
          onInput={(e) => {
            const t = e.currentTarget;
            t.style.height = "1px";
            t.style.height = t.scrollHeight + "px";
          }}
          onFocus={() => setFocusedField("desc")}
          onBlur={() => setFocusedField(null)}
          placeholder="Describe el problema con detalle..."
          rows={4}
        />
      </div>

      {/* Criterios de aceptación */}
      <div
        data-vfield="criteria"
        style={{
          ...cardStyle(accent),
          border: `1px solid ${acceptanceCriteria.length > 0 ? accent + "30" : showCriteriaError ? "rgba(255,71,87,0.25)" : "var(--border-subtle)"}`,
          background:
            acceptanceCriteria.length > 0 ? `${accent}05` : "transparent",
          transition: "border-color 0.2s, background 0.2s",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 16,
          }}
        >
          <span
            style={{
              fontFamily: "var(--font-display)",
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: 3,
              textTransform: "uppercase",
              color:
                acceptanceCriteria.length > 0
                  ? accent
                  : showCriteriaError
                    ? "var(--danger)"
                    : "var(--accent)",
              background:
                acceptanceCriteria.length > 0
                  ? `${accent}12`
                  : showCriteriaError
                    ? "rgba(255,71,87,0.08)"
                    : "rgba(0,200,255,0.07)",
              border: `1px solid ${acceptanceCriteria.length > 0 ? accent + "30" : showCriteriaError ? "rgba(255,71,87,0.25)" : "rgba(0,200,255,0.18)"}`,
              padding: "3px 10px",
              borderRadius: 3,
              flexShrink: 0,
            }}
          >
            Criterios de aceptación *
          </span>
          {acceptanceCriteria.length > 0 && (
            <span
              style={{
                fontSize: 9,
                fontWeight: 700,
                padding: "1px 6px",
                borderRadius: 10,
                background: `${accent}15`,
                color: accent,
                border: `1px solid ${accent}30`,
              }}
            >
              {acceptanceCriteria.length}
            </span>
          )}
          <div
            style={{ flex: 1, height: 1, background: "var(--border-subtle)" }}
          />
          <span
            style={{ fontSize: 9, color: "var(--txt-muted)", flexShrink: 0 }}
          >
            Mínimo 1 requerido
          </span>
        </div>
        <AcceptanceCriteriaEditor
          criteria={acceptanceCriteria}
          onChange={setAcceptanceCriteria}
          accent={accent}
          showError={showCriteriaError}
        />
      </div>

      {/* Campos extra del template */}
      {extraFields.length > 0 && (
        <div style={cardStyle(accent)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {extraFields.map((field) => (
              <ExtraFieldRenderer
                key={field.key}
                field={field}
                values={extraValues}
                onChange={setExtraValue}
                accent={accent}
                focused={focusedField === field.key}
                onFocus={(key) => setFocusedField(key)}
                onBlur={() => setFocusedField(null)}
                invalidKeys={invalidExtraKeys}
              />
            ))}
          </div>
        </div>
      )}

      <div style={cardStyle(accent)}>
        <SectionLabel>Clasificación</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div>
            {/* Label + ícono de ayuda */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                marginBottom: 7,
                position: "relative",
              }}
            >
              <label
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  letterSpacing: 2,
                  textTransform: "uppercase",
                  color: "var(--txt-muted)",
                }}
              >
                Prioridad
              </label>

              <button
                ref={priorityBtnRef}
                type="button"
                onMouseEnter={() => {
                  const r = priorityBtnRef.current?.getBoundingClientRect();
                  if (r) {
                    const estHeight = 460;
                    const top = Math.max(
                      8,
                      Math.min(r.top, window.innerHeight - estHeight - 8),
                    );
                    // Móvil: anclado al borde izquierdo; desktop: al lado del botón
                    setPriorityInfoPos({
                      top,
                      left: window.innerWidth <= 639 ? 8 : r.right + 8,
                    });
                  }
                }}
                onMouseLeave={() => setPriorityInfoPos(null)}
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: "50%",
                  border: "1px solid var(--border)",
                  background: "var(--bg-surface)",
                  color: "var(--txt-muted)",
                  fontSize: 8,
                  fontWeight: 700,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  lineHeight: 1,
                }}
              >
                ?
              </button>

              {/* Tooltip */}
              {priorityInfoPos && (
                <div
                  style={{
                    position: "fixed",
                    top: priorityInfoPos.top,
                    left: priorityInfoPos.left,
                    zIndex: 9999,
                    width: isMobile ? "calc(100vw - 16px)" : 340,
                    maxWidth: 340,
                    borderRadius: 10,
                    background: "var(--bg-panel)",
                    border: "1px solid var(--border-subtle)",
                    boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
                    padding: "14px 16px",
                    pointerEvents: "none",
                  }}
                >
                  <div
                    style={{
                      fontSize: 8,
                      fontWeight: 700,
                      letterSpacing: 2,
                      textTransform: "uppercase",
                      color: "var(--accent)",
                      marginBottom: 12,
                      fontFamily: "var(--font-display)",
                    }}
                  >
                    ¿Cómo elegir la prioridad?
                  </div>

                  {[
                    {
                      emoji: "🔴",
                      label: "Crítica",
                      color: "#ff4757",
                      desc: "Actividades críticas que permiten cumplir indicadores o procesos comerciales de la compañía (PAC de última hora, etc.).",
                    },
                    {
                      emoji: "🟠",
                      label: "Alta",
                      color: "#fdcb6e",
                      desc: "Requieren programación y flujo detallado, pero no bloquean la activación comercial (proyectos incubadora, fidelización, retos, etc.).",
                    },
                    {
                      emoji: "🟡",
                      label: "Media",
                      color: "#74b9ff",
                      desc: "Necesario para el funcionamiento regular sin impacto crítico. Puede programarse en tiempo estimado (bases de datos, reportes, documentaciones, etc.).",
                    },
                    {
                      emoji: "🟢",
                      label: "Baja",
                      color: "#b2bec3",
                      desc: "No afectan el trabajo diario pero ayudan a entender y crear estrategias (mejoras a reportes o aplicativos que ya funcionan, etc.).",
                    },
                  ].map(({ emoji, label, color, desc }) => (
                    <div
                      key={label}
                      style={{
                        display: "flex",
                        gap: 10,
                        padding: "8px 10px",
                        borderRadius: 7,
                        marginBottom: 6,
                        background: `${color}08`,
                        border: `1px solid ${color}20`,
                      }}
                    >
                      <span
                        style={{ fontSize: 14, flexShrink: 0, marginTop: 1 }}
                      >
                        {emoji}
                      </span>
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color,
                            fontFamily: "var(--font-display)",
                            letterSpacing: 0.5,
                            marginBottom: 2,
                          }}
                        >
                          {label}
                        </div>
                        <div
                          style={{
                            fontSize: 10,
                            color: "var(--txt-muted)",
                            lineHeight: 1.55,
                          }}
                        >
                          {desc}
                        </div>
                      </div>
                    </div>
                  ))}

                  <div
                    style={{
                      marginTop: 4,
                      fontSize: 9,
                      color: "var(--txt-muted)",
                      fontStyle: "italic",
                      textAlign: "center",
                    }}
                  >
                    Por favor sé honesto en este campo.
                  </div>
                </div>
              )}
            </div>

            {/* Botones de prioridad (sin cambios) */}
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
              {(Object.keys(PRIORIDADES) as Prioridad[]).map((key) => {
                const active = prioridad === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPrioridad(key)}
                    style={{
                      padding: "6px 14px",
                      borderRadius: 5,
                      border: `1px solid ${active ? PRI_COLOR[key] + "50" : "var(--border-subtle)"}`,
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: "0.5px",
                      textTransform: "uppercase",
                      cursor: "pointer",
                      background: active
                        ? `${PRI_COLOR[key]}15`
                        : "transparent",
                      color: active ? PRI_COLOR[key] : "var(--txt-muted)",
                      transition: "all 0.12s",
                      fontFamily: "var(--font-display)",
                    }}
                  >
                    {PRIORIDADES[key]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div style={cardStyle(accent)}>
        <SectionLabel>Privacidad</SectionLabel>
        <ConfidentialToggle
          value={isConfidential}
          onChange={setIsConfidential}
        />
      </div>

      {/* Adjuntos */}
      <div style={cardStyle(accent)}>
        <SectionLabel>
          Adjuntos{" "}
          <span
            style={{
              fontWeight: 400,
              letterSpacing: 0,
              textTransform: "none",
              fontSize: 9,
            }}
          >
            (opcional · máx. {MAX_ATTACHMENTS})
          </span>
        </SectionLabel>
        {pendingFiles.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              marginBottom: 12,
            }}
          >
            {pendingFiles.map((file, idx) => (
              <div
                key={idx}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 12px",
                  borderRadius: 8,
                  background: `${accent}08`,
                  border: `1px solid ${accent}25`,
                }}
              >
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 6,
                    background: `${accent}12`,
                    border: `1px solid ${accent}20`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: accent,
                    flexShrink: 0,
                  }}
                >
                  <AttachmentIcon mime={file.type} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--txt)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {file.name}
                  </div>
                  <div
                    style={{
                      fontSize: 9,
                      color: "var(--txt-muted)",
                      marginTop: 1,
                    }}
                  >
                    {fmtBytes(file.size)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(idx)}
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: "var(--txt-muted)",
                    padding: 4,
                    display: "flex",
                    alignItems: "center",
                    opacity: 0.5,
                    flexShrink: 0,
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.opacity = "1";
                    e.currentTarget.style.color = "var(--danger)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.opacity = "0.5";
                    e.currentTarget.style.color = "var(--txt-muted)";
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {pendingFiles.length < MAX_ATTACHMENTS && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              addFiles(Array.from(e.dataTransfer.files));
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: pendingFiles.length > 0 ? "12px 16px" : "18px 16px",
              borderRadius: 8,
              border: `1.5px dashed ${dragOver ? accent : "var(--border-subtle)"}`,
              background: dragOver ? `${accent}06` : "transparent",
              cursor: "pointer",
              transition: "all 0.15s",
            }}
          >
            <Upload
              size={pendingFiles.length > 0 ? 14 : 18}
              style={{ color: dragOver ? accent : "var(--txt-muted)" }}
            />
            <span
              style={{
                fontSize: 11,
                color: dragOver ? accent : "var(--txt-muted)",
                textAlign: "center",
                lineHeight: 1.5,
              }}
            >
              {pendingFiles.length > 0 ? (
                <>
                  Agregar más ·{" "}
                  <span style={{ color: accent, fontWeight: 600 }}>
                    quedan {MAX_ATTACHMENTS - pendingFiles.length} slots
                  </span>
                </>
              ) : (
                <>
                  Arrastra archivos o{" "}
                  <span style={{ color: accent, fontWeight: 600 }}>
                    haz clic
                  </span>{" "}
                  para adjuntar
                </>
              )}
            </span>
          </div>
        )}
        {pendingFiles.length >= MAX_ATTACHMENTS && (
          <div
            style={{
              fontSize: 10,
              color: "var(--txt-muted)",
              textAlign: "center",
              opacity: 0.7,
            }}
          >
            Límite de {MAX_ATTACHMENTS} archivos alcanzado
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>

      {error && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: 6,
            background: "rgba(255,71,87,0.08)",
            border: "1px solid rgba(255,71,87,0.25)",
            color: "var(--danger)",
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      <div
        style={{
          position: "sticky",
          bottom: 0,
          zIndex: 20,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          marginTop: 8,
          marginLeft: isMobile ? -14 : -50,
          marginRight: isMobile ? -14 : -50,
          marginBottom: isMobile ? -24 : -32,
          padding: isMobile ? "12px 14px" : "14px 50px",
          background: "var(--bg-panel)",
          borderTop: `1px solid ${accent}25`,
          flexWrap: isMobile ? "wrap" : "nowrap",
        }}
      >
        <button
          type="button"
          onClick={onBack}
          style={{
            padding: "9px 20px",
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            color: "var(--txt-muted)",
            fontSize: 12,
            background: "transparent",
            cursor: "pointer",
          }}
        >
          ← Volver
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <button
            type="submit"
            disabled={isPending || dataLoading}
            style={{
              padding: "10px 26px",
              borderRadius: 6,
              border: "none",
              background:
                isPending || dataLoading
                  ? "var(--bg-surface)"
                  : `linear-gradient(135deg, ${accent === "#00c8ff" ? "var(--accent-2)" : accent + "cc"}, ${accent})`,
              color: isPending || dataLoading ? "var(--txt-muted)" : "white",
              fontFamily: "var(--font-display)",
              fontSize: 13,
              fontWeight: 700,
              letterSpacing: 1.5,
              textTransform: "uppercase",
              opacity: isPending || dataLoading ? 0.55 : 1,
              cursor: isPending || dataLoading ? "not-allowed" : "pointer",
              display: "flex",
              alignItems: "center",
              gap: 8,
              transition: "opacity 0.15s",
            }}
          >
            {isPending ? "Creando..." : "→ Crear Solicitud"}
          </button>
        </div>
      </div>
    </div>
  );
}

function SuccessScreen({
  onHome,
  onCreateAnother,
  currentTeamName,
  assignedSprint,
}: {
  onHome: () => void;
  onCreateAnother: (scope: "same" | "other") => void;
  currentTeamName?: string | null;
  assignedSprint: {
    Sprint_Text: string;
    Sprint_Start_Date: string;
    Sprint_End_Date: string;
  } | null;
}) {
  const [choosing, setChoosing] = useState(false);

  const fmt = (iso: string) => {
    const clean = iso.includes("T") ? iso : `${iso}T00:00:00`;
    const d = new Date(clean);
    return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
  };

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 28,
        padding: "0 28px",
        textAlign: "center",
      }}
    >
      <div
        style={{
          width: 80,
          height: 80,
          borderRadius: "50%",
          background: "rgba(0,229,160,0.08)",
          border: "1.5px solid rgba(0,229,160,0.3)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 0 40px rgba(0,229,160,0.12)",
        }}
      >
        <svg width="34" height="34" viewBox="0 0 34 34" fill="none">
          <path
            d="M6 17l8 8 14-14"
            stroke="#00e5a0"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <div style={{ maxWidth: 440 }}>
        <h2
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 24,
            fontWeight: 700,
            letterSpacing: 2,
            textTransform: "uppercase",
            color: "var(--txt)",
            marginBottom: 12,
          }}
        >
          Solicitud enviada
        </h2>
        <p
          style={{
            fontSize: 14,
            color: "var(--txt-muted)",
            lineHeight: 1.75,
            marginBottom: assignedSprint ? 20 : 0,
          }}
        >
          Recibimos tu solicitud. El equipo correspondiente lo revisará y estará
          trabajando en él a la brevedad.
        </p>

        {assignedSprint ? (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 12,
              padding: "12px 20px",
              borderRadius: 10,
              background: "rgba(0,229,160,0.06)",
              border: "1px solid rgba(0,229,160,0.22)",
            }}
          >
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
              <rect
                x="1"
                y="3"
                width="14"
                height="11"
                rx="2"
                stroke="#00e5a0"
                strokeWidth="1.4"
              />
              <path
                d="M5 1v3M11 1v3M1 7h14"
                stroke="#00e5a0"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            <div style={{ textAlign: "left" }}>
              <div
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  letterSpacing: 1.5,
                  textTransform: "uppercase",
                  color: "#00e5a0",
                  marginBottom: 3,
                }}
              >
                Programada para
              </div>
              <div
                style={{ fontSize: 13, fontWeight: 600, color: "var(--txt)" }}
              >
                {assignedSprint.Sprint_Text}
              </div>
              {assignedSprint.Sprint_Start_Date &&
                assignedSprint.Sprint_End_Date && (
                  <>
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--txt-muted)",
                        marginTop: 2,
                      }}
                    >
                      {fmt(assignedSprint.Sprint_Start_Date)} →{" "}
                      {fmt(assignedSprint.Sprint_End_Date)}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        color: "var(--txt-muted)",
                        marginTop: 6,
                        lineHeight: 1.5,
                        opacity: 0.8,
                      }}
                    >
                      El equipo puede entregarte cualquier dia entre la fecha
                      del sprint.
                    </div>
                  </>
                )}
            </div>
          </div>
        ) : (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 12,
              padding: "12px 20px",
              borderRadius: 10,
              background: "rgba(253,203,110,0.06)",
              border: "1px solid rgba(253,203,110,0.22)",
            }}
          >
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="7" stroke="#fdcb6e" strokeWidth="1.4" />
              <path
                d="M8 5v4M8 11v.5"
                stroke="#fdcb6e"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            <div style={{ textAlign: "left" }}>
              <div
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  letterSpacing: 1.5,
                  textTransform: "uppercase",
                  color: "#fdcb6e",
                  marginBottom: 3,
                }}
              >
                Asignación pendiente
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: "var(--txt-muted)",
                  lineHeight: 1.5,
                }}
              >
                El equipo te notificará cuando quede programada en un sprint.
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Acciones */}
      <div
        style={{
          width: "100%",
          maxWidth: 440,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {!choosing ? (
          <>
            <button
              type="button"
              onClick={() => setChoosing(true)}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 9,
                padding: "13px 28px",
                borderRadius: 8,
                border: "none",
                background:
                  "linear-gradient(135deg, var(--accent-2), var(--accent))",
                color: "white",
                fontFamily: "var(--font-display)",
                fontSize: 13,
                fontWeight: 700,
                letterSpacing: 1.5,
                textTransform: "uppercase",
                cursor: "pointer",
              }}
            >
              <Plus size={15} /> Crear otra solicitud
            </button>
            <button
              type="button"
              onClick={onHome}
              style={{
                padding: "12px 28px",
                borderRadius: 8,
                border: "1px solid var(--border-subtle)",
                background: "transparent",
                color: "var(--txt-muted)",
                fontFamily: "var(--font-display)",
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: 1.2,
                textTransform: "uppercase",
                cursor: "pointer",
                transition: "all 0.15s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = "var(--border)";
                e.currentTarget.style.color = "var(--txt)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = "var(--border-subtle)";
                e.currentTarget.style.color = "var(--txt-muted)";
              }}
            >
              ← Volver al inicio
            </button>
          </>
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              padding: "18px 18px 14px",
              borderRadius: 12,
              background: "var(--bg-panel)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 2,
                textTransform: "uppercase",
                color: "var(--txt-muted)",
              }}
            >
              ¿A qué equipo va la nueva solicitud?
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                onClick={() => onCreateAnother("same")}
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 5,
                  padding: "15px 12px",
                  borderRadius: 9,
                  cursor: "pointer",
                  border: "1px solid var(--border)",
                  background: "var(--bg-surface)",
                  transition: "all 0.15s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = "var(--accent)";
                  e.currentTarget.style.background = "rgba(0,200,255,0.06)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = "var(--border)";
                  e.currentTarget.style.background = "var(--bg-surface)";
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-display)",
                    fontSize: 13,
                    fontWeight: 700,
                    letterSpacing: 0.5,
                    color: "var(--txt)",
                  }}
                >
                  Mismo equipo
                </span>
                <span
                  style={{
                    fontSize: 10,
                    color: "var(--txt-muted)",
                    textAlign: "center",
                    lineHeight: 1.3,
                  }}
                >
                  {currentTeamName ?? "Continuar aquí"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onCreateAnother("other")}
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 5,
                  padding: "15px 12px",
                  borderRadius: 9,
                  cursor: "pointer",
                  border: "1px solid var(--border)",
                  background: "var(--bg-surface)",
                  transition: "all 0.15s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = "var(--txt-muted)";
                  e.currentTarget.style.background = "rgba(255,255,255,0.03)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = "var(--border)";
                  e.currentTarget.style.background = "var(--bg-surface)";
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-display)",
                    fontSize: 13,
                    fontWeight: 700,
                    letterSpacing: 0.5,
                    color: "var(--txt)",
                  }}
                >
                  Otro equipo
                </span>
                <span
                  style={{
                    fontSize: 10,
                    color: "var(--txt-muted)",
                    textAlign: "center",
                    lineHeight: 1.3,
                  }}
                >
                  Elegir desde el inicio
                </span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => setChoosing(false)}
              style={{
                alignSelf: "center",
                background: "none",
                border: "none",
                color: "var(--txt-muted)",
                fontSize: 11,
                letterSpacing: 0.5,
                cursor: "pointer",
                opacity: 0.7,
                padding: "2px 6px",
              }}
            >
              Cancelar
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function NuevaSolicitudPage() {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { Requests } = useGraphServices();
  const boardId = config.DEFAULT_BOARD_ID;

  const {
    data: currentUser,
    isError: userError,
    error: userErrorObj,
    refetch: refetchUser,
  } = useCurrentUser();
  const columnMap = useColumnMap(boardId);
  const { data: teams = [] } = useBoardTeams(boardId);
  const { data: templates = [] } = useBoardTemplates(boardId);
  const role = useRole();
  const visibleTeams = teams
    .filter(
      (t) =>
        t.Board_Team_Is_Active &&
        (role.role === "admin" || !t.Board_Team_Is_Admin_Only),
    )
    .sort((a, b) => a.Board_Team_Sort_Order - b.Board_Team_Sort_Order);

  const [step, setStep] = useState<Step>("equipo");
  const [selectedTeamId, setSelectedTeamId] = useState<number | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(
    null,
  );

  const { data: labels = [] } = useLabelsByTeamId(boardId, selectedTeamId);

  const [titulo, setTitulo] = useState("");
  const [descripcion, setDescripcion] = useState("");
  const [prioridad, setPrioridad] = useState<Prioridad>("media");
  const [selectedLabelIds, setSelectedLabelIds] = useState<number[]>([]);
  const [extraValues, setExtraValues] = useState<Record<string, string>>({});
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [acceptanceCriteria, setAcceptanceCriteria] = useState<string[]>([]);
  const [isConfidential, setIsConfidential] = useState(false);
  const [snipeAssetIds, setSnipeAssetIds] = useState<number[]>([]);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [assignedSprint, setAssignedSprint] = useState<{
    Sprint_Text: string;
    Sprint_Start_Date: string;
    Sprint_End_Date: string;
  } | null>(null);
  const [userTeamName, setUserTeamName] = useState<string | null>(null);
  const [userTeamId, setUserTeamId] = useState<number | null>(null);
  const userSnapshotted = useRef(false);

  useEffect(() => {
    if (!userSnapshotted.current && currentUser) {
      userSnapshotted.current = true;
      setUserTeamName(
        currentUser.team?.Team_Name ??
          (currentUser as any)?.department?.Department_Name ??
          null,
      );
      setUserTeamId(currentUser.Team_ID ?? null);
    }
  }, [currentUser]);
  function selectTeam(id: number) {
    setSelectedTeamId(id);
    setSelectedTemplateId(null);
    setExtraValues({});
  }
  function selectTeamAndAdvance(id: number) {
    selectTeam(id);
    goToTemplate(id);
  }

  function goToTemplate(teamIdArg?: number) {
    const tid = teamIdArg ?? selectedTeamId;
    if (tid === null) return;
    // Equipo de integración (SOLVI, etc.): no usa el flujo de PRISMA. Se opera en
    // su propia app y tiene su propia página de creación. Redirigimos allí.
    const team = teams.find((t) => t.Board_Team_ID === tid);
    if (team?.Board_Team_Is_Integration && team.Board_Team_Integration_Key) {
      navigate(`/integracion/${team.Board_Team_Integration_Key}`, {
        state: { teamId: team.Board_Team_ID },
      });
      return;
    }
    const filtered = templates.filter(
      (t) =>
        t.Request_Template_Is_Active &&
        (t.Request_Template_Teams?.length === 0 ||
          t.Request_Template_Teams?.includes(tid)),
    );
    if (filtered.length === 1) {
      setSelectedTemplateId(filtered[0].Request_Template_ID);
      setStep("form");
    } else {
      setStep("template");
    }
  }
  function toggleLabel(id: number) {
    setSelectedLabelIds((prev) =>
      prev.includes(id) ? prev.filter((l) => l !== id) : [...prev, id],
    );
  }
  function setExtraValue(key: string, value: string) {
    setExtraValues((prev) => ({ ...prev, [key]: value }));
  }
  // Auto-selección de template único
  useEffect(() => {
    if (step !== "template" || selectedTeamId === null) return;
    const team = teams.find((t) => t.Board_Team_ID === selectedTeamId);
    if (team?.Board_Team_Is_Integration && team.Board_Team_Integration_Key) {
      navigate(`/integracion/${team.Board_Team_Integration_Key}`, {
        state: { teamId: team.Board_Team_ID },
      });
      return;
    }
    const filtered = templates.filter(
      (t) =>
        t.Request_Template_Is_Active &&
        (t.Request_Template_Teams?.length === 0 ||
          t.Request_Template_Teams?.includes(selectedTeamId)),
    );
    if (filtered.length === 1) {
      setSelectedTemplateId(filtered[0].Request_Template_ID);
      setStep("form");
    }
  }, [step, selectedTeamId, templates, teams, navigate]);
  const { mutate: crear, isPending } = useMutation({
    mutationFn: async () => {
      if (!currentUser || !columnMap || !selectedTemplateId)
        throw new Error("Datos incompletos");
      const sinCategorizarColumnId = columnMap["sin_categorizar"];
      if (!sinCategorizarColumnId)
        throw new Error("Columna sin_categorizar no encontrada");
      if (acceptanceCriteria.length === 0)
        throw new Error("Debes definir al menos un criterio de aceptación.");

      const def = getTemplateDefinition(selectedTemplateId, templates);
      const extraFields = filterEnabled(normalizeSchema(def.extraFields));

      const validation = validateExtraFields(extraFields, extraValues);
      if (!validation.valid) {
        throw new Error(`El campo "${validation.errorLabel}" es obligatorio.`);
      }

      const newRequest = await Requests.createRequest({
        boardId,
        columnId: sinCategorizarColumnId,
        requestedBy: currentUser.User_ID,
        templateId: selectedTemplateId,
        titulo: titulo.trim(),
        descripcion: descripcion.trim(),
        prioridad,
        equipoIds: selectedTeamId ? [selectedTeamId] : [],
        labelIds: selectedLabelIds,
        subTeamIds: [],
        sprintId: null,
        estimatedHours: null,
        parentId: null,
        requesterTeamId: userTeamId,
        requesterDepartmentId: currentUser.Department_ID ?? null,
        isConfidential,
        formData: fillConditionalDefaults(extraFields, extraValues),
        acceptanceCriteria: [],
        snipeAssetIds,
      });

      await Promise.all(
        acceptanceCriteria.map((title) =>
          apiClient.call("createAcceptanceCriteria", {
            requestId: newRequest.id,
            title,
          }),
        ),
      );

      if (pendingFiles.length > 0) {
        await Promise.all(
          pendingFiles.map(async (file) => {
            const processedFile = await compressImage(file);
            const base64 = await fileToBase64(processedFile);
            await apiClient.call("uploadAttachment", {
              requestId: newRequest.id,
              userId: currentUser.User_ID,
              fileName: processedFile.name,
              mimeType: processedFile.type,
              sizeBytes: processedFile.size,
              base64,
            });
          }),
        );
      }

      // Leer sprint asignado desde BASE_SELECT — bypass del mapping de GraphServicesProvider
      try {
        const fresh = await apiClient.call<any>("fetchById", {
          id: newRequest.id,
        });
        const s = fresh?.sprints?.[0]?.sprint;
        if (s?.Sprint_Text) {
          setAssignedSprint({
            Sprint_Text: s.Sprint_Text,
            Sprint_Start_Date: s.Sprint_Start_Date ?? "",
            Sprint_End_Date: s.Sprint_End_Date ?? "",
          });
        }
      } catch {
        /* no bloquear el flujo */
      }

      return newRequest;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: requestKeys.all });
      setSubmitted(true);
    },
    onError: (err: Error) =>
      setError(err.message ?? "Error al crear la solicitud."),
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitAttempted(true); // a partir de acá los campos muestran su error en vivo

    if (!currentUser) return setError("Cargando datos del usuario...");
    if (!columnMap) return setError("Cargando columnas del board...");
    if (!selectedTemplateId)
      return setError("Seleccioná un tipo de solicitud.");

    // Validación completa: recolectamos TODO lo que falta para señalarlo de una.
    const def = getTemplateDefinition(selectedTemplateId, templates);
    const extraFields = filterEnabled(normalizeSchema(def.extraFields));
    const missingExtra = collectMissingExtraKeys(extraFields, extraValues);

    const titleMissing = !titulo.trim();
    const criteriaMissing = acceptanceCriteria.length === 0;

    if (titleMissing || criteriaMissing || missingExtra.length > 0) {
      const firstKey = titleMissing
        ? "titulo"
        : criteriaMissing
          ? "criteria"
          : missingExtra[0];
      const total =
        (titleMissing ? 1 : 0) +
        (criteriaMissing ? 1 : 0) +
        missingExtra.length;
      setError(
        total === 1
          ? "Falta 1 campo obligatorio. Revisá lo señalado en rojo."
          : `Faltan ${total} campos obligatorios. Revisá lo señalado en rojo.`,
      );
      requestAnimationFrame(() => {
        document
          .querySelector(`[data-vfield="${firstKey}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }

    setError(null);
    crear();
  }

  const dataLoading = !currentUser || !columnMap;

  function resetForCreateAnother(keepTeam: boolean) {
    setTitulo("");
    setDescripcion("");
    setPrioridad("media");
    setSelectedLabelIds([]);
    setExtraValues({});
    setPendingFiles([]);
    setAcceptanceCriteria([]);
    setIsConfidential(false);
    setSnipeAssetIds([]);
    setSubmitAttempted(false);
    setError(null);
    setAssignedSprint(null);
    setSubmitted(false);
    if (keepTeam && selectedTeamId !== null) {
      setSelectedTemplateId(null);
      goToTemplate();
    } else {
      setSelectedTeamId(null);
      setSelectedTemplateId(null);
      setStep("equipo");
    }
  }

  if (userError) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 20,
          padding: "0 28px",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: "50%",
            background: "rgba(255,71,87,0.08)",
            border: "1.5px solid rgba(255,71,87,0.3)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ShieldAlert size={28} style={{ color: "#ff4757" }} />
        </div>
        <div style={{ maxWidth: 420 }}>
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontSize: 20,
              fontWeight: 700,
              letterSpacing: 1.5,
              textTransform: "uppercase",
              color: "var(--txt)",
              marginBottom: 10,
            }}
          >
            No pudimos cargar tu usuario
          </h2>
          <p
            style={{ fontSize: 13, color: "var(--txt-muted)", lineHeight: 1.7 }}
          >
            {userErrorObj instanceof Error
              ? userErrorObj.message
              : "Error desconocido."}
          </p>
          <p
            style={{
              fontSize: 11,
              color: "var(--txt-muted)",
              lineHeight: 1.6,
              marginTop: 12,
              opacity: 0.75,
            }}
          >
            Si el problema persiste, contactá al equipo de TI con este mensaje.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={() => void refetchUser()}
            style={{
              padding: "10px 24px",
              borderRadius: 7,
              border: "none",
              background:
                "linear-gradient(135deg, var(--accent-2), var(--accent))",
              color: "white",
              fontFamily: "var(--font-display)",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 1.2,
              textTransform: "uppercase",
              cursor: "pointer",
            }}
          >
            Reintentar
          </button>
          <button
            type="button"
            onClick={() => navigate("/home")}
            style={{
              padding: "10px 24px",
              borderRadius: 7,
              border: "1px solid var(--border-subtle)",
              background: "transparent",
              color: "var(--txt-muted)",
              fontFamily: "var(--font-display)",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 1.2,
              textTransform: "uppercase",
              cursor: "pointer",
            }}
          >
            Volver al inicio
          </button>
        </div>
      </div>
    );
  }

  if (submitted) {
    const currentTeamName =
      selectedTeamId !== null
        ? (visibleTeams.find((t) => t.Board_Team_ID === selectedTeamId)
            ?.Board_Team_Name ?? null)
        : null;
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          maxWidth: 900,
          width: "100%",
          margin: "0 auto",
          padding: isMobile ? "0 14px 24px" : "0 28px 32px",
        }}
      >
        <SuccessScreen
          onHome={() => navigate("/home")}
          onCreateAnother={(scope) => resetForCreateAnother(scope === "same")}
          currentTeamName={currentTeamName}
          assignedSprint={assignedSprint}
        />
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: isMobile ? "0 14px 24px" : "0 50px 32px",
        width: "100%",
        margin: "0 auto",
      }}
    >
      <StepIndicator step={step} />
      {step === "equipo" && (
        <StepEquipo
          teams={visibleTeams}
          selectedTeamId={selectedTeamId}
          onSelect={selectTeamAndAdvance}
        />
      )}{" "}
      {step === "template" && (
        <StepTemplate
          templates={templates}
          selectedBoardTeamId={selectedTeamId}
          selectedTemplateId={selectedTemplateId}
          onSelect={setSelectedTemplateId}
          onNext={() => setStep("form")}
          onBack={() => setStep("equipo")}
        />
      )}
      {step === "form" && selectedTemplateId !== null && (
        <StepForm
          allTemplates={templates}
          templateId={selectedTemplateId}
          currentUserName={currentUser?.User_Name ?? "Cargando..."}
          userTeamName={userTeamName}
          labels={labels}
          prioridad={prioridad}
          setPrioridad={setPrioridad}
          selectedLabelIds={selectedLabelIds}
          toggleLabel={toggleLabel}
          titulo={titulo}
          setTitulo={(v) => {
            setTitulo(v);
            setError(null);
          }}
          descripcion={descripcion}
          setDescripcion={setDescripcion}
          extraValues={extraValues}
          setExtraValue={setExtraValue}
          pendingFiles={pendingFiles}
          setPendingFiles={setPendingFiles}
          acceptanceCriteria={acceptanceCriteria}
          setAcceptanceCriteria={setAcceptanceCriteria}
          showValidationErrors={submitAttempted}
          isConfidential={isConfidential}
          setIsConfidential={setIsConfidential}
          snipeAssetIds={snipeAssetIds}
          setSnipeAssetIds={setSnipeAssetIds}
          error={error}
          isPending={isPending}
          dataLoading={dataLoading}
          onBack={() => {
            if (selectedTeamId === null) {
              setStep("equipo");
              return;
            }
            const filtered = templates.filter(
              (t) =>
                t.Request_Template_Is_Active &&
                (t.Request_Template_Teams?.length === 0 ||
                  t.Request_Template_Teams?.includes(selectedTeamId)),
            );
            setStep(filtered.length === 1 ? "equipo" : "template");
          }}
        />
      )}
    </form>
  );
}
