import { prepareTrackedEmailLinks } from './email-link-tracking';

it('assigns separate tracking IDs to the button and footer even when they share a destination', () => {
  const result = prepareTrackedEmailLinks(
    '<a href="https://example.com">Explore our work <span>↗</span></a>' +
      '<a href="https://example.com">Website</a>' +
      '<a href="https://example.com/outreach/unsubscribe?token=example">Unsubscribe</a>' +
      '<a href="mailto:hello@example.com">Email</a>',
    'https://crm.example.com',
  );

  expect(
    result.links.map(({ position, label, destination }) => ({ position, label, destination })),
  ).toEqual([
    { position: 0, label: 'Explore our work ↗', destination: 'https://example.com/' },
    { position: 1, label: 'Website', destination: 'https://example.com/' },
  ]);
  expect(new Set(result.links.map(({ id }) => id)).size).toBe(2);
  for (const link of result.links) {
    expect(result.html).toContain(`href="https://crm.example.com/track/link/${link.id}"`);
  }
  expect(result.html).toContain('href="https://example.com/outreach/unsubscribe?token=example"');
  expect(result.html).toContain('href="mailto:hello@example.com"');
});

it('preserves destination UTM attribution and fragments', () => {
  const result = prepareTrackedEmailLinks(
    '<a href="https://example.com/work?utm_source=crm&amp;utm_medium=email&amp;utm_campaign=schools#examples">Explore</a>',
    'https://crm.example.com',
  );

  expect(result.links[0].destination).toBe(
    'https://example.com/work?utm_source=crm&utm_medium=email&utm_campaign=schools#examples',
  );
});

it('adds missing UTM tags to campaign links and preserves supplied values', () => {
  const result = prepareTrackedEmailLinks(
    '<a href="https://example.com/work?ref=a%20b&amp;utm_source=schools#samples">Explore</a>' +
      '<a href="https://example.com/files?sig=signed">Download</a>',
    'https://crm.example.com',
    'campaign-123',
  );
  expect(result.links[0].destination).toBe(
    'https://example.com/work?ref=a%20b&utm_source=schools&utm_medium=email&utm_campaign=campaign-123#samples',
  );
  expect(result.links[1].destination).toBe('https://example.com/files?sig=signed');
});
