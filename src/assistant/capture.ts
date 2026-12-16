// Screenshots of what the user sees, taken in the browser (no image renderer
// service needed): the open dashboard, one of its panels, or the current page.
// Grafana renders dashboard panels lazily, so the whole-dashboard capture first
// scrolls through the dashboard to render every panel.

import { toJpeg } from 'html-to-image';

export interface Capture {
  /** JPEG data URL. */
  dataUrl: string;
  width: number;
  height: number;
  /** What was captured, e.g. `panel "Water pH" on dashboard "Kit4"`. */
  description: string;
}

const BODY = '[data-testid="data-testid DashboardSidebarSplitter body container"]';
const PANEL = '[data-viz-panel-key]';
const HEADER_PREFIX = 'data-testid Panel header ';
const LOADING = '[aria-label="Panel loading bar"]';
const MAX_WIDTH = 1400;
const MAX_HEIGHT = 3000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

async function waitFor(cond: () => boolean, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) {
      return true;
    }
    await sleep(150, signal);
  }
  return cond();
}

export interface PanelInfo {
  id: string;
  title: string;
  el: HTMLElement;
}

export function listPanels(root: ParentNode = document): PanelInfo[] {
  return [...root.querySelectorAll<HTMLElement>(PANEL)].map((el) => {
    const header = el.querySelector<HTMLElement>(`[data-testid^="${HEADER_PREFIX}"]`);
    const title = header?.getAttribute('data-testid')?.slice(HEADER_PREFIX.length) ?? '';
    // Grafana sets data-viz-panel-id/-key to "panel-<id>"; the dashboard JSON uses <id>.
    const id = (el.getAttribute('data-viz-panel-id') ?? el.getAttribute('data-viz-panel-key') ?? '').replace(
      /^panel-/,
      ''
    );
    return { id, title, el };
  });
}

/** Finds a panel by id ("3", "panel-3") or title (exact, then partial; case-insensitive). */
export function findPanel(panels: PanelInfo[], query: string): PanelInfo | undefined {
  const q = query.trim().toLowerCase();
  const id = q.replace(/^panel-/, '');
  return (
    panels.find((p) => p.id === id) ??
    panels.find((p) => p.title.toLowerCase() === q) ??
    panels.find((p) => p.title.toLowerCase().includes(q))
  );
}

function dashboardTitle(): string {
  return document.title.replace(/ - Dashboards - Grafana$| - Grafana$/, '');
}

async function settle(signal?: AbortSignal) {
  await waitFor(() => document.querySelectorAll(LOADING).length === 0, 10000, signal);
  await sleep(400, signal);
}

/** Scrolls through the dashboard so lazily rendered panels draw, then back. */
async function renderAllPanels(body: HTMLElement, signal?: AbortSignal) {
  const start = body.scrollTop;
  const step = Math.max(200, body.clientHeight - 100);
  for (let y = 0; y < body.scrollHeight && y < 20000; y += step) {
    body.scrollTop = y;
    await sleep(350, signal);
  }
  body.scrollTop = start;
}

async function render(target: HTMLElement, description: string): Promise<Capture> {
  const width = Math.max(1, target.scrollWidth);
  const height = Math.max(1, target.scrollHeight);
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  const backgroundColor = getComputedStyle(document.body).backgroundColor || '#111217';
  const dataUrl = await toJpeg(target, {
    quality: 0.82,
    pixelRatio: scale,
    width,
    height,
    backgroundColor,
    skipFonts: true,
    filter: (node) => !(node instanceof HTMLElement && node.hasAttribute('data-extension-sidebar')),
  });
  return { dataUrl, width: Math.round(width * scale), height: Math.round(height * scale), description };
}

/** Takes a screenshot of the open dashboard (or one panel), or of the current page. */
export async function capturePage(opts: { panel?: string }, signal?: AbortSignal): Promise<Capture> {
  const onDashboard = /^\/d\/|^\/dashboard\//.test(window.location.pathname);
  if (onDashboard) {
    await waitFor(() => document.querySelectorAll(PANEL).length > 0, 8000, signal);
  }
  const panels = listPanels();
  if (onDashboard && panels.length > 0) {
    const title = dashboardTitle();
    if (opts.panel) {
      const panel = findPanel(panels, opts.panel);
      if (!panel) {
        throw new Error(
          `No panel matches "${opts.panel}". Panels: ${panels.map((p) => `${p.id}: ${p.title || '(untitled)'}`).join('; ')}`
        );
      }
      const body = document.querySelector<HTMLElement>(BODY);
      const scrollTop = body?.scrollTop ?? 0;
      panel.el.scrollIntoView({ block: 'center' });
      try {
        await settle(signal);
        return await render(panel.el, `panel "${panel.title || panel.id}" (id ${panel.id}) on dashboard "${title}"`);
      } finally {
        if (body) {
          body.scrollTop = scrollTop;
        }
      }
    }
    const body = document.querySelector<HTMLElement>(BODY);
    if (body) {
      await renderAllPanels(body, signal);
    }
    await settle(signal);
    const grid =
      body?.querySelector<HTMLElement>('.react-grid-layout') ?? body ?? document.querySelector<HTMLElement>('main');
    if (!grid) {
      throw new Error('Could not find the dashboard on the page.');
    }
    return render(grid, `dashboard "${title}" (${panels.length} panels)`);
  }
  if (opts.panel) {
    throw new Error('No dashboard is open. Open the dashboard first (open_dashboard), then look at the panel.');
  }
  const main = document.querySelector<HTMLElement>('main') ?? document.body;
  await sleep(300, signal);
  return render(main, `page "${document.title}" (${window.location.pathname})`);
}
