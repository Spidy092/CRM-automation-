import { z } from 'zod';

const label = z
  .string()
  .trim()
  .min(1)
  .max(25)
  .refine((text) => !text.includes('{{'));
const website = z
  .string()
  .trim()
  .max(2000)
  .url()
  .refine((value) => /^https?:\/\//i.test(value) && !value.includes('{{'));

const button = z.discriminatedUnion('type', [
  z.object({ type: z.literal('URL'), text: label, url: website }).strict(),
  z
    .object({
      type: z.literal('PHONE_NUMBER'),
      text: label,
      phone_number: z
        .string()
        .trim()
        .regex(/^\+?[1-9]\d{6,14}$/),
    })
    .strict(),
  z.object({ type: z.literal('QUICK_REPLY'), text: label }).strict(),
]);

export const whatsAppTemplateButtons = z
  .array(button)
  .max(10)
  .refine(
    (buttons) =>
      buttons.filter(({ type }) => type === 'URL').length <= 2 &&
      buttons.filter(({ type }) => type === 'PHONE_NUMBER').length <= 1,
    'Use at most two website buttons and one phone button.',
  )
  .refine(
    (buttons) =>
      buttons.filter(
        ({ type }, index) =>
          index > 0 && (type === 'QUICK_REPLY') !== (buttons[index - 1]?.type === 'QUICK_REPLY'),
      ).length <= 1,
    'Keep quick replies together, before or after the website and phone buttons.',
  );
