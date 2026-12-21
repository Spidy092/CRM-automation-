import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';

export interface TrackedEmailLink {
  id: string;
  position: number;
  destination: string;
  label: string;
}

/** Keep the email markup intact and replace only the link destinations. */
export function prepareTrackedEmailLinks(
  html: string,
  trackingOrigin: string,
  campaignId?: string,
): { html: string; links: TrackedEmailLink[] } {
  const links: TrackedEmailLink[] = [];
  const document = load(html, { sourceCodeLocationInfo: true });
  const anchors = document('a[href]').toArray();

  // Walk backwards so replacing an href cannot shift any remaining offsets.
  for (let position = anchors.length - 1; position >= 0; position--) {
    const anchor = anchors[position];
    const href = document(anchor).attr('href');
    const source = anchor.sourceCodeLocation as
      | {
          attrs?: Record<string, { startOffset: number; endOffset: number }>;
        }
      | null
      | undefined;
    const location = source?.attrs?.href;
    if (!href || !location) continue;

    let destination: URL;
    try {
      destination = new URL(href);
    } catch {
      continue;
    }
    if (destination.protocol !== 'https:' && destination.protocol !== 'http:') continue;
    if (destination.username || destination.password) continue;

    const label =
      document(anchor).text().replace(/\s+/g, ' ').trim() ||
      document(anchor).find('img[alt]').first().attr('alt')?.trim() ||
      destination.hostname;
    if (
      /unsubscribe|opt[-_ ]?out/i.test(destination.pathname) ||
      /unsubscribe|opt[-_ ]?out/i.test(label)
    )
      continue;

    if (campaignId) {
      const tags = new URLSearchParams();
      const defaults = {
        utm_source: 'crm',
        utm_medium: 'email',
        utm_campaign: campaignId,
      };
      // Signed destinations can reject additional query parameters.
      const signed = [...destination.searchParams.keys()].some((key) =>
        /^(signature|sig|hmac|x-amz-signature|x-goog-signature)$/i.test(key),
      );
      if (!signed) {
        for (const [key, value] of Object.entries(defaults)) {
          if (!destination.searchParams.has(key)) tags.set(key, value);
        }
        if (tags.size) {
          destination.search = destination.search
            ? `${destination.search}&${tags.toString()}`
            : tags.toString();
        }
      }
    }

    const id = randomUUID();
    const trackingUrl = new URL(`/track/link/${id}`, trackingOrigin);
    html =
      html.slice(0, location.startOffset) +
      `href="${trackingUrl.href}"` +
      html.slice(location.endOffset);
    links.unshift({ id, position, destination: destination.href, label: label.slice(0, 200) });
  }

  return { html, links };
}
