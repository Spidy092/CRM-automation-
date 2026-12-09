import type { Lead } from '@/types';

export function getLeadContactChannels(lead: Lead): { email?: string; phone?: string } {
  const email = [lead.email, ...(lead.additional_emails ?? [])]
    .map((value) => value?.trim())
    .find((value) => value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && !/\.local$/i.test(value));
  const phone = [lead.phone, ...(lead.additional_phones ?? [])]
    .map((value) => value?.trim())
    .find((value) => value && /^\+?[0-9]{6,15}$/.test(value) && !/^\+0[0-9]{9,}$/.test(value));
  return { email, phone };
}
