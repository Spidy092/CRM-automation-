export const META_LEAD_VARIABLES = [
  'business_name',
  'email',
  'first_name',
  'contact_name',
  'location',
] as const;
export type MetaLeadVariable = (typeof META_LEAD_VARIABLES)[number];
export type MetaLeadParameter = { name: MetaLeadVariable; text: string };

export function metaBodyVariables(body: string): MetaLeadVariable[] | null {
  const variables: MetaLeadVariable[] = [];
  let unsupported = false;
  const rest = body.replace(/\{\{([a-z_]+)\}\}/g, (_, name: string) => {
    const variable = META_LEAD_VARIABLES.find((candidate) => candidate === name);
    if (!variable || variables.includes(variable)) unsupported = true;
    else variables.push(variable);
    return '';
  });
  return unsupported || rest.includes('{{') ? null : variables;
}
