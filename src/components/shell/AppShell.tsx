"use client";

import { Suspense, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Icon } from "@/components/Icon";
import { GearsStage } from "@/components/fx/GearsStage";
import { ToastProvider } from "@/components/ui/Toast";
import { BRAND } from "@/lib/brand";
import { classifySwipe, isSectionActive, NAV_GROUPS, navDirection, PRIMARY_TABS, sectionIndex } from "./sections";
import { TourProvider, useTour } from "./GuidedTour";
import { SignOutButton } from "./SignOutButton";
import { ThemeSwitcher } from "./ThemeSwitcher";

/** Elements where a horizontal drag means something else, so section swiping stays out of the way. */
const NO_SWIPE = "[data-no-swipe], input, textarea, select, [role='slider'], .swipe-row";

/**
 * touch-pan-y on <main>: without it, mobile browsers claim horizontal drags as panning and send
 * pointercancel, so section swipes never complete. Sideways-scrolling regions inside (the register
 * table, photo strips) are their own scroll containers and keep native horizontal panning.
 *
 * The shell is static so it lands in the prerendered page; only the active-link highlight
 * reads the path (behind Suspense), and swipes read it from the browser at gesture time.
 */
export function AppShell({ children, banner }: { children: ReactNode; banner?: ReactNode }) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const closeMenu = () => setMenuOpen(false);
  const toggleMenu = () => setMenuOpen((v) => !v);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" || (e.target as Element).closest(NO_SWIPE)) { start.current = null; return; }
    start.current = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  const onPointerUp = (e: PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const swipe = classifySwipe({ dx: e.clientX - s.x, dy: e.clientY - s.y, ms: performance.now() - s.t });
    const path = window.location.pathname;
    const active = sectionIndex(path);
    // Only swipe among the four primary tabs; detail pages and More sections use links/back.
    if (swipe === 0 || active < 0 || path !== PRIMARY_TABS[active].href) return;
    const target = PRIMARY_TABS[active - swipe];
    if (!target) return;
    navDirection.current = -swipe;
    router.push(target.href);
  };

  return (
    <ToastProvider>
      <TourProvider>
        <div id="app" className="dashboard-app">
          <button className="mobile-toggle" aria-label="Open navigation" aria-expanded={menuOpen} aria-controls="sidebar"
            onClick={toggleMenu}>
            <Icon name="menu" />
          </button>

          <aside id="sidebar" className={`sidebar${menuOpen ? " open" : ""}`}>
            <Link href="/" className="sidebar-brand" onClick={closeMenu}>
              <svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6" fill="#0a0e17" /><polyline points="4,18 10,18 13,10 16,24 19,14 22,18 28,18" fill="none" stroke="#22d3ee" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span className="sidebar-brand-name text-lg font-bold">{BRAND.name}</span>
            </Link>
            <nav className="sidebar-nav" aria-label="Main">
              <Suspense fallback={<SidebarLinks pathname="" onNavigate={closeMenu} />}>
                <ActiveSidebarLinks onNavigate={closeMenu} />
              </Suspense>
            </nav>
            <div className="sidebar-footer">
              <span className="text-secondary mb-1.5 block text-xs font-semibold">Theme</span>
              <ThemeSwitcher />
              <SignOutButton className="nav-item mt-2" />
              <span className="text-secondary mt-2 block text-[11px] opacity-75">v{BRAND.version}</span>
            </div>
          </aside>
          {menuOpen && <button className="fixed inset-0 z-[90] bg-black/40 lg:hidden" aria-label="Close navigation" onClick={closeMenu} />}

          <GearsStage />
          <main id="main-content" className="main-content touch-pan-y pb-24 md:pb-0" onPointerDown={onPointerDown} onPointerUp={onPointerUp}
            onPointerCancel={() => { start.current = null; }}>
            {banner}
            {children}
          </main>

          <nav className="bg-surface/95 border-line fixed inset-x-0 bottom-0 z-[80] grid grid-cols-5 border-t pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
            aria-label="Sections">
            <Suspense fallback={<TabLinks pathname="" menuOpen={menuOpen} onToggleMore={toggleMenu} />}>
              <ActiveTabLinks menuOpen={menuOpen} onToggleMore={toggleMenu} />
            </Suspense>
          </nav>
        </div>
      </TourProvider>
    </ToastProvider>
  );
}

function ActiveSidebarLinks({ onNavigate }: { onNavigate: () => void }) {
  return <SidebarLinks pathname={usePathname()} onNavigate={onNavigate} />;
}
function ActiveTabLinks({ menuOpen, onToggleMore }: { menuOpen: boolean; onToggleMore: () => void }) {
  return <TabLinks pathname={usePathname()} menuOpen={menuOpen} onToggleMore={onToggleMore} />;
}

function SidebarLinks({ pathname, onNavigate }: { pathname: string; onNavigate: () => void }) {
  const activeTab = sectionIndex(pathname);
  const { openTour } = useTour();
  return (
    <>
      {NAV_GROUPS.filter((g) => g.items.length > 0).map((group) => (
        <div key={group.id}>
          <div className="nav-section-label">{group.label}</div>
          {group.id === "help" && (
            <button
              type="button"
              className="nav-item w-full text-left"
              onClick={() => {
                onNavigate();
                openTour(0);
              }}
            >
              <Icon name="helpCircle" /><span>Quick Tour</span>
            </button>
          )}
          {group.items.map((item) => {
            const active = isSectionActive(pathname, item.href);
            const targetTab = PRIMARY_TABS.findIndex((t) => t.href === item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`nav-item${active ? " active" : ""}`}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  navDirection.current = activeTab >= 0 && targetTab >= 0 ? Math.sign(targetTab - activeTab) : 0;
                  onNavigate();
                }}
              >
                <Icon name={item.icon} /><span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </>
  );
}

function TabLinks({ pathname, menuOpen, onToggleMore }: { pathname: string; menuOpen: boolean; onToggleMore: () => void }) {
  const active = sectionIndex(pathname);
  const moreActive = menuOpen || (pathname !== "" && active < 0);
  return (
    <>
      {PRIMARY_TABS.map((s, i) => (
        <Link key={s.href} href={s.href} aria-current={i === active ? "page" : undefined}
          onClick={() => { navDirection.current = active < 0 ? 0 : Math.sign(i - active); }}
          className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium ${i === active ? "text-accent" : "text-muted"}`}>
          <Icon name={s.icon} className="text-lg" />
          {s.label}
        </Link>
      ))}
      <button
        type="button"
        aria-expanded={menuOpen}
        aria-controls="sidebar"
        onClick={onToggleMore}
        className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium ${moreActive ? "text-accent" : "text-muted"}`}
      >
        <Icon name="menu" className="text-lg" />
        More
      </button>
    </>
  );
}
