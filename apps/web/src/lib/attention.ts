export const DEFAULT_DOCUMENT_TITLE = "Unharness";
export const DEFAULT_FAVICON_HREF = "/icons/icon.svg";

export interface AttentionCounts {
  needsYou: number;
  unread: number;
}

export interface AttentionDisplayInput extends AttentionCounts {
  hidden: boolean;
  desktop: boolean;
}

export function isDesktopViewport(
  win: Pick<Window, "innerWidth" | "matchMedia"> | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): boolean {
  if (!win) return false;
  const coarse =
    typeof win.matchMedia === "function" && win.matchMedia("(pointer: coarse)").matches;
  return !coarse && win.innerWidth > 768;
}

export function formatAttentionTitle(
  input: AttentionDisplayInput,
  baseTitle: string = DEFAULT_DOCUMENT_TITLE,
): string {
  if (!input.desktop || !input.hidden) {
    return baseTitle;
  }
  const needsYou = Math.max(0, Math.floor(input.needsYou));
  const unread = Math.max(0, Math.floor(input.unread));

  if (needsYou > 0 && unread > 0) {
    return `(${needsYou} Needs You · ${unread}) ${baseTitle}`;
  }
  if (needsYou > 0) {
    return `(${needsYou} Needs You) ${baseTitle}`;
  }
  if (unread > 0) {
    return `(${unread}) ${baseTitle}`;
  }
  return baseTitle;
}

export function buildAttentionFaviconSvg(counts: AttentionCounts): string | null {
  const needsYou = Math.max(0, Math.floor(counts.needsYou));
  const unread = Math.max(0, Math.floor(counts.unread));
  const total = needsYou > 0 ? needsYou : unread;
  if (total <= 0) return null;

  const badgeText = total > 99 ? "99+" : String(total);
  const badgeColor = needsYou > 0 ? "#d97706" : "#2255e0";
  const fontSize = badgeText.length >= 3 ? 13 : badgeText.length === 2 ? 16 : 19;

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">',
    '<rect width="64" height="64" rx="14" fill="#eef2f8"/>',
    '<g transform="translate(30 40) rotate(45)"><rect x="-10" y="-10" width="20" height="20" rx="5" fill="#2255e0"/></g>',
    '<g transform="translate(30 30) rotate(45)"><rect x="-11" y="-11" width="22" height="22" rx="5.5" fill="#ffffff" stroke="#c8d8f0" stroke-width="1.5"/></g>',
    `<circle cx="46" cy="18" r="16" fill="${badgeColor}" stroke="#ffffff" stroke-width="2.5"/>`,
    `<text x="46" y="19" text-anchor="middle" dominant-baseline="central" font-family="system-ui,-apple-system,sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${badgeText}</text>`,
    "</svg>",
  ].join("");
}

export interface AttentionDomAdapter {
  getTitle: () => string;
  setTitle: (title: string) => void;
  getFaviconLink: () => HTMLLinkElement | null;
  createBlobUrl: (svg: string) => string | null;
  revokeBlobUrl: (url: string) => void;
}

function createBrowserAttentionAdapter(doc: Document): AttentionDomAdapter {
  return {
    getTitle: () => doc.title,
    setTitle: (title) => {
      doc.title = title;
    },
    getFaviconLink: () => {
      let link = doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link && doc.head) {
        link = doc.createElement("link");
        link.rel = "icon";
        link.type = "image/svg+xml";
        link.href = DEFAULT_FAVICON_HREF;
        doc.head.appendChild(link);
      }
      return link;
    },
    createBlobUrl: (svg) => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        return null;
      }
      try {
        return URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      } catch {
        return null;
      }
    },
    revokeBlobUrl: (url) => {
      if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
        return;
      }
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URLs.
      }
    },
  };
}

export class DesktopAttentionBadgeManager {
  private readonly adapter: AttentionDomAdapter;
  private readonly baseTitle: string;
  private readonly defaultFaviconHref: string;
  private activeBlobUrl: string | null = null;
  private lastSignature: string | null = null;

  constructor(
    options: {
      doc?: Document;
      adapter?: AttentionDomAdapter;
      baseTitle?: string;
      defaultFaviconHref?: string;
    } = {},
  ) {
    this.adapter = options.adapter ?? createBrowserAttentionAdapter(options.doc ?? document);
    this.baseTitle = options.baseTitle ?? DEFAULT_DOCUMENT_TITLE;
    this.defaultFaviconHref = options.defaultFaviconHref ?? DEFAULT_FAVICON_HREF;
  }

  update(input: AttentionDisplayInput): void {
    const needsYou = Math.max(0, Math.floor(input.needsYou));
    const unread = Math.max(0, Math.floor(input.unread));
    const active = input.desktop && input.hidden && (needsYou > 0 || unread > 0);
    const signature = active ? `active:${needsYou}:${unread}` : "idle";
    if (signature === this.lastSignature) {
      return;
    }
    this.lastSignature = signature;

    this.adapter.setTitle(
      formatAttentionTitle(
        { needsYou, unread, hidden: input.hidden, desktop: input.desktop },
        this.baseTitle,
      ),
    );

    const link = this.adapter.getFaviconLink();
    if (!active) {
      if (link) {
        link.href = this.defaultFaviconHref;
        delete link.dataset.attentionState;
        delete link.dataset.attentionCount;
      }
      if (this.activeBlobUrl !== null) {
        this.adapter.revokeBlobUrl(this.activeBlobUrl);
        this.activeBlobUrl = null;
      }
      return;
    }

    const svg = buildAttentionFaviconSvg({ needsYou, unread });
    if (!svg || !link) return;
    const nextBlobUrl = this.adapter.createBlobUrl(svg);
    if (!nextBlobUrl) return;

    const prevBlobUrl = this.activeBlobUrl;
    this.activeBlobUrl = nextBlobUrl;
    link.href = nextBlobUrl;
    link.dataset.attentionState = needsYou > 0 ? "needs_you" : "unread";
    link.dataset.attentionCount = String(needsYou > 0 ? needsYou : unread);
    if (prevBlobUrl !== null) {
      this.adapter.revokeBlobUrl(prevBlobUrl);
    }
  }

  reset(): void {
    this.update({ needsYou: 0, unread: 0, hidden: false, desktop: false });
  }
}
