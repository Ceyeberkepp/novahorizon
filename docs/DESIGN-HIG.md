# Suite design spec — flat, modern, smooth windows (Apple HIG)

Direction (Gustavo, 2027-01-02): every suite app's windows are flat, modern
and smooth, following Apple Human Interface Guidelines. Approved logos,
layouts, sidebars and panels are preserved exactly. Desktop stays separate
from mobile (mobile = its own dashboard/drawer/bottom-nav, Android/iPhone
reuse the mobile web app plus native functionality). No fake data.

## Rules for every window

1. **Flat content, glass only for function.** Content cards/windows are
   opaque standard materials with a hairline separator
   (`rgba(60,60,67,.16)` light / `rgba(235,235,245,.16)` dark) and at most
   one soft shadow. Translucency/blur (Liquid Glass) belongs only to the
   functional layer: sidebar and toolbar. No gradients on content, no
   neon, no heavy drop shadows, no skeuomorphism.
2. **Radius scale.** Window/dialog 16px, card 12px, control 8px, pill only
   for tags/status. Existing approved radii stay until that window is
   redesigned with Gustavo.
3. **Typography.** System stack first (`-apple-system, "SF Pro Text",
   "SF Pro Display", "Segoe UI", Roboto, sans-serif`) or the app's approved
   bundled font (Inter / Plus Jakarta Sans / DM Sans) with system fallback.
   Antialiased, `-0.01em` tracking, tabular numbers for metrics/tables.
   Hierarchy by size/weight, not colour. Colour sparingly: semantic system
   colours (blue #0a84ff, green #30d158, orange #ff9f0a, red #ff453a) for
   state/action only; brand colour stays in logo/accents.
4. **Smooth, quiet motion.** 180ms, `cubic-bezier(.32,.72,0,1)`; animate
   background/border/colour/opacity/transform only. Press feedback
   `scale(.98)`. No bounce, no layout-shifting animation, polling/rerender
   never closes a modal or steals focus mid-typing.
5. **Accessibility is part of the design.** Visible `:focus-visible` ring
   (2px system blue, 2px offset; Highlight in forced-colours), 44px touch
   targets on mobile, 16px inputs on phones (no iOS zoom),
   `prefers-reduced-motion` and `prefers-reduced-transparency` honoured,
   light/dark/system themes with semantic colours.
6. **Windows behave like windows.** Shell/remote/dialogs open in their own
   window/sheet, type inside the surface, loading state only (error only on
   failure, no wall of text), collapsible sidebar, auto-fit any resolution,
   login card compact and clear of screen edges, version in Settings/About
   (never a dashboard footer), logo once, top of sidebar.
7. **Honest states.** Empty/not-configured states instead of invented rows,
   metrics or success. Real verified data only (e.g. threat map).

## Shared implementation

The shared CSS layer appended to this app's global stylesheet implements
rules 3–5 plus flat primitives for new windows (`.hig-window`, `.hig-card`,
`.hig-toolbar`, `.hig-separator`). It changes no layout, logo, sidebar,
panel, brand colour or mobile rule. New windows use the primitives;
existing approved windows migrate only in a redesign Gustavo approves,
compared against the approved mock at a real viewport before shipping.

## This app — assessment (2027-01-02)

**Nova Horizon** (`Ceyeberkepp/novahorizon`, global CSS `src/horizon/horizon.css`): Strongest HIG base in the suite already: semantic label/separator colours light+dark, Liquid Glass only on sidebar/toolbar, opaque content cards, SF system stack, approved logo A + one-line wordmark, sidebar and right Needs attention/Suite health panels preserved. Gaps vs flat/modern/smooth: no :focus-visible ring, no reduced-motion/reduced-transparency handling, heavy gradient wash + blur/shadow counts (approved look — kept, not flattened away).
