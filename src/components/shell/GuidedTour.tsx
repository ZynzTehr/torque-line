"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { markTourSeenAction } from "@/app/(app)/actions";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/components/icons";
import { BRAND } from "@/lib/brand";

interface TourStep {
  badge: string;
  title: string;
  icon: IconName;
  headline: string;
  intro: string;
  points?: { mark: string; strong: string; body: string }[];
  pmGrid?: boolean;
  footnote?: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    badge: "Overview",
    title: `Welcome to ${BRAND.name}`,
    icon: "dashboard",
    headline: "Commercial fleet maintenance built for owner-operators",
    intro: `${BRAND.name} helps owner-operators and small fleets stay ahead of costly repairs, DOT violations, and unscheduled downtime.`,
    points: [
      { mark: "✓", strong: "Synced to your account:", body: "Access your units, service history, permits, insurance, and receipt photos from your phone in the cab or desktop at the office." },
      { mark: "✓", strong: "Dual-trigger PM tracking:", body: "Schedules track readiness on whichever comes first — mileage traveled or calendar days elapsed." },
    ],
  },
  {
    badge: "Fleet logic",
    title: "Unit numbers and chassis",
    icon: "truck",
    headline: "Track equipment by door unit numbers",
    intro: "Class 8 diesel trucks frequently run over one million miles and go through in-frame rebuilds or engine swaps.",
    points: [
      { mark: "✓", strong: "Unit-centric records:", body: "Track tractors, trailers, and reefers by the unit numbers painted on their doors, with optional photos for quick scanning." },
      { mark: "!", strong: "VIN decoding included:", body: "Decode 17-character VINs via NHTSA vPIC when adding a unit, then adjust engine or model details whenever powertrains change." },
    ],
  },
  {
    badge: "PM schedules",
    title: "Preventive maintenance",
    icon: "clock",
    headline: "Industry-standard PM intervals and alerts",
    intro: "Every unit starts with a starter maintenance schedule you can customize or replace with AI-suggested intervals:",
    pmGrid: true,
    footnote: "Items flag as Due Soon at 15% remaining and Overdue once exceeded across your Dashboard and Maintenance schedule.",
  },
  {
    badge: "Operations",
    title: "Fuel, permits, and insurance",
    icon: "fuel",
    headline: "Operating expenses and compliance in one place",
    intro: "Track real operating costs alongside state, federal, and broker compliance requirements:",
    points: [
      { mark: "✓", strong: "Multi-product fuel stops:", body: "Log diesel, DEF, and reefer fuel on one receipt with 4-decimal cost per mile and cost per hour over tracked distance." },
      { mark: "✓", strong: "Permits & insurance:", body: "Monitor IRP, IFTA, Form 2290, CARB TRU, and commercial policies with 30-day alerts, missing-credential warnings, and FMCSA checks." },
    ],
  },
  {
    badge: "AI on Claude",
    title: "Photo readers and diagnostics",
    icon: "camera",
    headline: "Photo extraction with human-in-the-loop review",
    intro: "Snap photos from your phone or drop files from your desktop to cut manual data entry:",
    points: [
      { mark: "✓", strong: "Meters, receipts, permits & COIs:", body: "Extract odometer and reefer hour readings, fuel and service receipts, permits, and ACORD 25 certificates — plus step-by-step fault diagnostics." },
      { mark: "✓", strong: "Zero auto-save:", body: "AI fills the form and shows a confidence level, but nothing is saved until you verify every field." },
    ],
  },
  {
    badge: "Your data",
    title: "Portability and sample fleet",
    icon: "lock",
    headline: "Your fleet records stay portable under your control",
    intro: "Start fast or bring your existing records with you at any time:",
    points: [
      { mark: "✓", strong: "One-click ZIP export:", body: "Download CSV spreadsheets, full JSON, and every attached photo from Settings whenever you want a copy." },
      { mark: "✓", strong: "FleetPulse import & sample fleet:", body: "Import plain or password-encrypted FleetPulse backups (decrypted in your browser), or load the 15-unit sample fleet to explore." },
    ],
  },
];

interface TourContextValue {
  openTour: (startStep?: number, options?: { markSeenOnClose?: boolean }) => void;
}

const TourContext = createContext<TourContextValue>({ openTour: () => undefined });

export function useTour() {
  return useContext(TourContext);
}

export function TourProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const markOnCloseRef = useRef(false);

  const openTour = useCallback((startStep = 0, options?: { markSeenOnClose?: boolean }) => {
    setStepIndex(Math.max(0, Math.min(startStep, TOUR_STEPS.length - 1)));
    markOnCloseRef.current = Boolean(options?.markSeenOnClose);
    setOpen(true);
  }, []);

  const closeTour = useCallback(() => {
    setOpen(false);
    if (markOnCloseRef.current) {
      markOnCloseRef.current = false;
      void markTourSeenAction();
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeTour();
      if (e.key === "ArrowRight") setStepIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1));
      if (e.key === "ArrowLeft") setStepIndex((i) => Math.max(i - 1, 0));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closeTour]);

  const step = TOUR_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  return (
    <TourContext.Provider value={{ openTour }}>
      {children}
      {open && (
        <div
          className="modal-overlay tutorial-backdrop"
          onClick={(e) => { if (e.target === e.currentTarget) closeTour(); }}
        >
          <div
            className="modal tutorial-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tutorial-title"
          >
            <div className="tutorial-header">
              <div className="tutorial-badge-row">
                <span className="badge badge-neutral">{step.badge}</span>
                <span className="text-secondary text-xs">
                  Step {stepIndex + 1} of {TOUR_STEPS.length}
                </span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" aria-label="Close tour" onClick={closeTour}>
                <Icon name="x" />
              </button>
            </div>

            <div className="tutorial-body">
              <div className="tutorial-icon-box mx-auto">
                <Icon name={step.icon} className="text-2xl" />
              </div>
              <h2 id="tutorial-title" className="tutorial-headline">{step.headline}</h2>
              <div className="tutorial-text">
                <p>{step.intro}</p>
                {step.points && (
                  <div className="tutorial-highlights">
                    {step.points.map((pt) => (
                      <div key={pt.strong} className="tutorial-point">
                        <span className="point-badge" aria-hidden="true">{pt.mark}</span>
                        <span><strong>{pt.strong}</strong> {pt.body}</span>
                      </div>
                    ))}
                  </div>
                )}
                {step.pmGrid && (
                  <div className="tutorial-pm-grid">
                    <div className="pm-mini-card">
                      <span className="badge badge-neutral w-fit text-[11px]">PM-A</span>
                      <strong>Routine Lube &amp; Oil</strong>
                      <small>15k–25k mi / 60–90 days</small>
                    </div>
                    <div className="pm-mini-card">
                      <span className="badge badge-neutral w-fit text-[11px]">PM-B</span>
                      <strong>Brakes &amp; Filters</strong>
                      <small>30k–60k mi / 180 days</small>
                    </div>
                    <div className="pm-mini-card">
                      <span className="badge badge-neutral w-fit text-[11px]">PM-C</span>
                      <strong>Drivetrain &amp; Coolant</strong>
                      <small>100k–150k mi / 1 year</small>
                    </div>
                    <div className="pm-mini-card">
                      <span className="badge badge-neutral w-fit text-[11px]">Annual</span>
                      <strong>DOT Safety Check</strong>
                      <small>Mandatory every 365 days</small>
                    </div>
                  </div>
                )}
                {step.footnote && <p className="text-secondary mt-3 text-xs">{step.footnote}</p>}
              </div>
            </div>

            <div className="tutorial-footer">
              <div className="tutorial-dots" role="tablist" aria-label="Tour steps">
                {TOUR_STEPS.map((s, idx) => (
                  <button
                    key={s.title}
                    type="button"
                    role="tab"
                    aria-selected={idx === stepIndex}
                    aria-label={`Step ${idx + 1}: ${s.title}`}
                    className={`tutorial-dot border-0 p-0${idx === stepIndex ? " active" : ""}`}
                    onClick={() => setStepIndex(idx)}
                  />
                ))}
              </div>
              <div className="tutorial-actions">
                {!isFirst && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStepIndex((i) => i - 1)}>
                    Back
                  </button>
                )}
                {isLast ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={closeTour}>
                    Get Started
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setStepIndex((i) => i + 1)}>
                    Next →
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </TourContext.Provider>
  );
}

/** Auto-opens the guided tour once per browser session when the user hasn't seen it yet on their account. */
export function TourAutoOpen({ shouldOpen }: { shouldOpen: boolean }) {
  const { openTour } = useTour();
  const fired = useRef(false);

  useEffect(() => {
    if (!shouldOpen || fired.current) return;
    fired.current = true;
    const timer = setTimeout(() => {
      openTour(0, { markSeenOnClose: true });
    }, 400);
    return () => clearTimeout(timer);
  }, [shouldOpen, openTour]);

  return null;
}

export function TourReplayButton({ label = "Open Quick Tour" }: { label?: string }) {
  const { openTour } = useTour();
  return (
    <button type="button" className="btn btn-secondary" onClick={() => openTour(0)}>
      {label}
    </button>
  );
}
