# SafeExam Design System (`DESIGN.md`)

**Design Read:** Institutional academic examination and integrity platform for university students, faculty instructors, and platform administrators, in a calm, authoritative academic-editorial style.
**Dials:** `ENERGY: 1 / RHYTHM: 2 / MOTION: 1`

---

## 1. Visual Identity & Core Principles

SafeExam is a high-trust university assessment environment. Every visual choice serves legibility, calm concentration during timed examinations, and clear operational hierarchy for grading, integrity investigation, and platform governance.

- **One focal point per screen:** Each view foregrounds the primary decision (active exam question, grading queue, or audit integrity status) rather than equal-weight stat grids.
- **No decorative clutter:** Zero decorative gradients, glassmorphism stacks, glow effects, or emoji icons. Borders and elevation mark functional structure only.
- **Role-appropriate workspaces:** All three roles share one unified design language while adapting layout density to their task (calm distraction-free exam taking for Students; structured authoring/grading/evidence review for Instructors; high-clarity governance and audit logs for Administrators).

---

## 2. Color Palette & WCAG AA Contrast Tokens

All foreground/background pairs meet or exceed WCAG 2.2 AA (`4.5:1` for normal text, `3.0:1` for large text and non-text UI boundaries/focus indicators).

| Token                                           | Hex                                           | Purpose & Contrast Guarantee                                                                                       |
| ----------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--color-primary`                               | `#1e40af`                                     | Deep Academic Navy: primary CTAs, active nav marker, brand shield (`8.59:1` on `#ffffff`)                          |
| `--color-primary-hover`                         | `#1d4ed8`                                     | Hover state for primary interactive controls                                                                       |
| `--color-primary-focus`                         | `#1e40af`                                     | High-contrast `:focus-visible` outline (`8.59:1` on `#ffffff`, `> 3:1` non-text)                                   |
| `--color-primary-light`                         | `#eff6ff`                                     | Active sidebar tint, selected option card background                                                               |
| `--color-bg`                                    | `#f8fafc`                                     | Application page canvas                                                                                            |
| `--color-surface`                               | `#ffffff`                                     | Cards, forms, tables, and exam workspace surface                                                                   |
| `--color-surface-hover`                         | `#f1f5f9`                                     | Subtle hover surface, table headers, recovery code pills                                                           |
| `--color-text-primary`                          | `#0f172a`                                     | Primary headings and body ink (`17.85:1` on `#ffffff`)                                                             |
| `--color-text-secondary`                        | `#334155`                                     | Supporting body text and table headers (`10.35:1` on `#ffffff`)                                                    |
| `--color-text-muted`                            | `#475569`                                     | Secondary labels, captions, and muted text on `#f1f5f9` (`6.32:1` on `#f1f5f9`, `7.58:1` on `#ffffff`)             |
| `--color-text-inverse`                          | `#ffffff`                                     | Text on primary/danger/warning filled buttons                                                                      |
| `--color-border`                                | `#cbd5e1`                                     | Structural card/table dividers                                                                                     |
| `--color-border-control`                        | `#64748b`                                     | Interactive input, select, checkbox, and button borders (`>= 4.76:1` on `#ffffff`, exceeds `3:1` WCAG 1.4.11)      |
| `--color-border-hover`                          | `#475569`                                     | Hover border on interactive inputs and cards                                                                       |
| `--color-success` / `-bg` / `-border` / `-text` | `#065f46` / `#ecfdf5` / `#6ee7b7` / `#065f46` | Passed/saved states (`7.47:1` text on `#ecfdf5`)                                                                   |
| `--color-warning` / `-bg` / `-border` / `-text` | `#92400e` / `#fffbeb` / `#fcd34d` / `#92400e` | Pending/warning states (`6.78:1` text on `#fffbeb`)                                                                |
| `--color-danger` / `-bg` / `-border` / `-text`  | `#991b1b` / `#fef2f2` / `#fca5a5` / `#991b1b` | Error/critical states (`7.67:1` text on `#fef2f2`); filled danger button uses `#b91c1c` (`6.47:1` with white text) |
| `--color-info` / `-bg` / `-border` / `-text`    | `#075985` / `#f0f9ff` / `#7dd3fc` / `#075985` | Informational notices (`7.16:1` text on `#f0f9ff`)                                                                 |

---

## 3. Typography System

- **Primary UI & Reading Sans (`--font-family`):** `"Source Sans 3", "Plus Jakarta Sans", "Segoe UI", system-ui, -apple-system, sans-serif` — chosen for open counters and long-form exam question legibility.
- **Technical Monospace (`--font-mono`):** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` — used strictly with `font-variant-numeric: tabular-nums` for exam countdown timers, TOTP/recovery codes, scores, and cryptographic audit hashes.
- **Scale:** `--font-size-xs` (`0.75rem`), `--font-size-sm` (`0.875rem`), `--font-size-base` (`1rem`), `--font-size-lg` (`1.125rem`), `--font-size-xl` (`1.25rem`), `--font-size-2xl` (`1.5rem`), `--font-size-3xl` (`1.875rem`), fluid display `clamp(1.75rem, 3vw, 2.375rem)`.
- **Line Heights:** `1.5` body, `1.25` headings, `1.6` long-form exam stems.

---

## 4. Spacing, Radii & Elevation

- **Spacing Scale (`4px` base):** `--space-1` (`4px`) through `--space-12` (`48px`). Mobile layouts reduce container padding (`--space-4`) and section gaps to preserve content density.
- **Border-Radius Hierarchy:**
  - `--radius-sm` (`4px`): status badges, inline code tags, small pills.
  - `--radius-md` (`6px`): buttons, form inputs, table action controls, sidebar links.
  - `--radius-lg` (`8px`): cards, tables, alert banners, option cards.
  - `--radius-xl` (`12px`): modal dialogs and primary exam workspace panels.
  - `--radius-full` (`9999px`): reserved strictly for circular user avatars and progress tracks (never for rectangular badges or buttons).
- **Elevation:** Flat surfaces by default (`--shadow-none` / `--shadow-xs` `0 1px 2px rgba(15, 23, 42, 0.05)` on cards); `--shadow-lg` reserved exclusively for modal dialogs and mobile drawers.

---

## 5. Components & Iconography

- **Iconography:** Single cohesive inline SVG `<Icon>` component (`1.5px`–`1.75px` stroke, `aria-hidden="true"`), replacing all raw Unicode emojis (`✓`, `⚠`, `⏱`, `👁`).
- **Buttons (`Button`):** `primary`, `secondary`, `outline`, `danger`, `warning`, `ghost`; `cursor: pointer`; minimum `44px` height on mobile/coarse pointers (`min-height: 44px` for icon-only toggles and dismiss buttons across all viewports).
- **Inputs & Forms:** Unified `.form-group`, `.form-label`, `.form-input`, `.form-select`, `.form-textarea` tokens with `>= 3:1` control borders and `2px solid var(--color-primary-focus)` `:focus-visible` outline.
- **Cards & Tables:** `.card` with structural `1px solid var(--color-border)` border; `.data-table` inside `.table-container` (`overflow-x: auto`) with sticky-scannable headers and `tabular-nums` for numeric columns.
- **Badges & Alerts:** Sentence/title-case `.badge` (`--radius-sm`), non-color-only semantic feedback, `.alert` with `44x44px` accessible dismiss button.
- **Modals (`Modal`):** Shared accessible `<Modal>` primitive with `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `Escape` key dismissal, backdrop click dismissal, focus trap, and focus restoration to the triggering element.

---

## 6. Navigation, Responsive Breakpoints & Motion

- **Breakpoints:**
  - Desktop wide: `>= 1280px` (tested at `1440px` and `1280px`)
  - Tablet / Compact Desktop: `769px`–`1024px` (tested at `768px` drawer collapse)
  - Mobile: `<= 768px` (tested at `390px` and `360px`, zero horizontal overflow)
- **Navigation:**
  - `AppLayout`: Left sidebar with grouped destinations and `3px` left accent bar on `.sidebar-link.active`; mobile `"Menu"` button (`44x44px`) opening an `Escape`-closable drawer with backdrop scrim and compact topbar hiding `.user-details` below `640px`.
  - `PublicLayout`: Sticky header with visible `"Menu"` toggle below `768px` revealing `Overview` and `System Status`.
- **Motion (`MOTION: 1`):** `150ms` hover/focus transitions only; zero infinite pulse loops; `@media (prefers-reduced-motion: reduce)` disables non-essential transitions and animations.
- **Accessibility:** Dynamic `document.title` per route, single `<h1>` per page, semantic landmarks (`header`, `nav`, `main`, `footer`), `skip-link`, and full keyboard operability (`Tab`, `Enter`, `Space`, `Escape`).
