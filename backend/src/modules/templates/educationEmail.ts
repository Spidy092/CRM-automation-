import { createHash } from 'node:crypto';

const educationTemplateNames = new Set([
  'Swaragh Education — School',
  'Swaragh Education — PU College',
  'Swaragh Education — College',
]);

// Recognize only the previously reviewed full documents and their personalized revisions.
const reviewedGreetings = new Map([
  ['2f4d541211784581b40b80abfd6d5d7bd0e1e1db6d65ba323eaedfb96f2d7b55', 'School Management'],
  ['421eba8233ae33971778f4130f04c51c9016df83a40112287c2df7947c0a77cd', 'School Management'],
  ['dad0deffa25cbefd3efb76a2cc366233518fafd3f4d44cec7cf448e550692bf4', 'PU Management'],
  ['5be59643d7be4f6c07e0b2db6267dc2307382c819167ea48bc0e1bf8bd2f36cc', 'PU Management'],
  ['b11e9692465568ea2e284fe503150a64b059572ca7759224938958cdc73b9c69', 'College Management'],
  ['715b2c1d4099c0ccece8d755f9144f24b87920adb0f4227b59fc46419ecd623c', 'College Management'],
]);

export function reviewedEducationEmail(html: string): { html: string; fallback: string } | null {
  if (!html.includes('intro-greeting')) return null;
  const digest = createHash('sha256').update(html.replace(/\r\n/g, '\n').trim()).digest('hex');
  const fallback = reviewedGreetings.get(digest);
  if (!fallback) return null;
  return {
    html: html.replace(
      `<strong>Dear</strong> ${fallback},</p>`,
      '<strong>Dear</strong> {{first_name}},</p>',
    ),
    fallback,
  };
}

export function educationGreetingValues(
  values: Record<string, string>,
  templateName: string | undefined,
  fallback?: string,
): Record<string, string> {
  if (!fallback && (!templateName || !educationTemplateNames.has(templateName))) return values;

  const firstName = values.first_name?.trim();
  if (!firstName && !fallback) return values;

  return {
    ...values,
    first_name: firstName
      ? firstName.replace(/^./u, (letter) => letter.toUpperCase())
      : values.business_name?.trim() || fallback || '',
  };
}
