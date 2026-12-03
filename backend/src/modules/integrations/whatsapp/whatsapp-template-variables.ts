export const META_BUSINESS_NAME = 'business_name';
export const META_BUSINESS_NAME_TOKEN = '{{business_name}}';

export function supportsMetaTemplateBody(body: string): boolean {
  return !body.replace(META_BUSINESS_NAME_TOKEN, '').includes('{{');
}
